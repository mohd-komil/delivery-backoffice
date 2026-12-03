import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';
import { request, type RequestOptions } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { inspectDocumentBytes, MAX_DOCUMENT_BYTES, validateFileContent } from '../evidence/files';
import { instructionFilename, instructionKey } from './odoo-instructions';

const CDN_HOST = 'cdn.mohd.it';
const TIMEOUT_MS = 10_000;
type Address = { address: string; family: 4 | 6 };
export type CdnResponse = {
  status: number; mime: string | undefined; length: string | undefined;
  encoding: string | undefined; range: string | undefined;
  body: AsyncIterable<unknown>; cancel(): void;
};
type CdnOptions = {
  resolve(hostname: string, signal: AbortSignal): Promise<readonly Address[]>;
  request(key: string, address: Address, signal: AbortSignal): Promise<CdnResponse>;
};
export type ImportedDocumentBytes = { bytes: Buffer; mime: string; name: string; digest: string };
/** Shared across a run; bytes are debited before decoding, including files later rejected as malformed. */
export type DocumentByteBudget = { remaining: number };

const denied = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) denied.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20],
] as const) denied.addSubnet(network, prefix, 'ipv6');
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

export function publicCdnAddress(address: Address): boolean {
  if (isIP(address.address) !== address.family) return false;
  if (address.family === 4) return !denied.check(address.address, 'ipv4');
  return globalV6.check(address.address, 'ipv6') && !denied.check(address.address, 'ipv6');
}

/** Pin the address that was checked, while keeping TLS certificate/SNI and Host bound to the CDN. */
export function pinnedCdnOptions(key: string, address: Address, signal: AbortSignal): RequestOptions {
  if (!publicCdnAddress(address)) throw new Error('Assembly document address is not public');
  const pinnedLookup: LookupFunction = (_hostname, options, callback) => {
    if (options.all) callback(null, [address]);
    else callback(null, address.address, address.family);
  };
  return {
    protocol: 'https:', hostname: CDN_HOST, port: 443, servername: CDN_HOST,
    path: new URL(instructionKey(key), `https://${CDN_HOST}`).pathname,
    method: 'GET', agent: false, lookup: pinnedLookup, family: address.family,
    rejectUnauthorized: true, signal, maxHeaderSize: 16 * 1024,
    headers: { Host: CDN_HOST, Accept: 'application/pdf,image/png,image/jpeg,text/plain', 'Accept-Encoding': 'identity' },
  };
}

function requestPinned(key: string, address: Address, signal: AbortSignal): Promise<CdnResponse> {
  return new Promise((resolve, reject) => {
    const req = request(pinnedCdnOptions(key, address, signal), (response) => {
      resolve({ status: response.statusCode ?? 0, mime: response.headers['content-type'],
        length: response.headers['content-length'], encoding: response.headers['content-encoding'],
        range: response.headers['content-range'], body: response, cancel: () => response.destroy() });
    });
    req.on('error', reject);
    req.end();
  });
}

async function resolveCdn(hostname: string, signal: AbortSignal): Promise<Address[]> {
  // Resolution is bounded by the same deadline as connection/body consumption.
  const found = await new Promise<LookupAddress[]>((resolve, reject) => {
    const abort = () => reject(new Error('Assembly document resolution timed out'));
    signal.addEventListener('abort', abort, { once: true });
    void lookup(hostname, { all: true }).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
  signal.throwIfAborted();
  const result: Address[] = [];
  for (const record of found) {
    if (record.family !== 4 && record.family !== 6) throw new Error('Unsupported CDN address family');
    result.push({ address: record.address, family: record.family });
  }
  return result;
}

const cdnOptions = Symbol('CdnDocumentOptions');
@Injectable()
export class CdnDocuments {
  private readonly options: CdnOptions;
  constructor(@Optional() @Inject(cdnOptions) options?: CdnOptions) {
    this.options = options ?? { resolve: resolveCdn, request: requestPinned };
  }

  async download(inputKey: string, attachmentId: number, deadline?: AbortSignal, byteBudget?: DocumentByteBudget): Promise<ImportedDocumentBytes> {
    const key = instructionKey(inputKey);
    const limit = Math.min(byteBudget?.remaining ?? MAX_DOCUMENT_BYTES, MAX_DOCUMENT_BYTES);
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Assembly document byte budget is exhausted');
    const signal = deadline ? AbortSignal.any([deadline, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS);
    signal.throwIfAborted();
    const addresses = await this.options.resolve(CDN_HOST, signal);
    if (!addresses.length || addresses.some((address) => !publicCdnAddress(address))) {
      throw new Error('Assembly document DNS destination is not public');
    }
    const address = addresses.find((entry) => entry.family === 4) ?? addresses[0];
    if (!address) throw new Error('Assembly document DNS is unavailable');
    signal.throwIfAborted();
    const response = await this.options.request(key, address, signal);
    try {
      // No redirect is followed, including redirects to another allowed-host path.
      if (response.status !== 200 || response.range || response.encoding && response.encoding.toLowerCase() !== 'identity') {
        throw new Error('Assembly document CDN response is not a complete file');
      }
      const mime = response.mime?.split(';')[0]?.trim().toLowerCase();
      if (!mime || !['application/pdf', 'image/png', 'image/jpeg', 'text/plain'].includes(mime)) {
        throw new Error('Assembly document CDN content type is unsupported');
      }
      const length = response.length === undefined ? null : /^\d{1,10}$/.test(response.length) ? Number(response.length) : NaN;
      if (length !== null && (!Number.isSafeInteger(length) || length < 1 || length > limit)) {
        throw new Error('Assembly document exceeds its allowed byte limit');
      }
      const chunks: Buffer[] = [];
      let received = 0;
      for await (const chunk of response.body) {
        signal.throwIfAborted();
        if (!Buffer.isBuffer(chunk)) throw new Error('Assembly document body is invalid');
        received += chunk.length;
        if (byteBudget) byteBudget.remaining = Math.max(0, byteBudget.remaining - chunk.length);
        if (received > limit) throw new Error('Assembly document exceeds its allowed byte limit');
        chunks.push(chunk);
      }
      if (!received || length !== null && received !== length) throw new Error('Assembly document body is incomplete');
      const name = instructionFilename(key, attachmentId);
      const file = inspectDocumentBytes(name, Buffer.concat(chunks, received));
      if (file.mime !== mime) throw new Error('Assembly document MIME and content disagree');
      await validateFileContent(file, signal);
      signal.throwIfAborted();
      return { ...file, name, digest: createHash('sha256').update(file.bytes).digest('hex') };
    } finally {
      response.cancel();
    }
  }
}
