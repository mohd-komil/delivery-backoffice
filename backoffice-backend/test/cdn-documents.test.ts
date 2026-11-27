import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { CdnDocuments, pinnedCdnOptions, publicCdnAddress, type CdnResponse } from '../src/integration/cdn-documents';
import { instructionFilename, instructionKey } from '../src/integration/odoo-instructions';
import { MAX_DOCUMENT_BYTES } from '../src/evidence/files';

const key = '/uploads/attachments/product/1/2/Synthetic assembly.pdf';
function response(chunks: readonly Buffer[], override: Partial<Omit<CdnResponse, 'body' | 'cancel'>> = {}): CdnResponse {
  return { status: 200, mime: 'application/pdf', length: undefined, encoding: undefined, range: undefined,
    body: (async function* () { for (const chunk of chunks) yield await Promise.resolve(chunk); })(), cancel() {}, ...override };
}
async function pdf(text: string): Promise<Buffer> {
  const document = await PDFDocument.create();
  document.addPage([200, 200]).drawText(text);
  return Buffer.from(await document.save());
}

void test('instruction keys accept only public CDN product paths and safe generated filenames', () => {
  assert.equal(instructionKey(key), key);
  assert.equal(instructionKey('https://cdn.mohd.it/uploads/attachments/product/Synthetic.pdf'), '/uploads/attachments/product/Synthetic.pdf');
  for (const invalid of ['https://evil.example/a.pdf', 'http://cdn.mohd.it/a.pdf', '//localhost/a.pdf',
    'https://user:password@cdn.mohd.it/uploads/attachments/product/a.pdf', `${key}?token=secret`, `${key}#fragment`,
    '/uploads/attachments/product/../a.pdf', '/uploads/attachments/product/%2e%2e/a.pdf', '/uploads/attachments/product/.hidden.pdf',
    '/uploads/attachments/product/a.svg', '/uploads/attachments/product/a.exe', '/uploads/attachments/product/a\\b.pdf']) {
    assert.throws(() => instructionKey(invalid));
  }
  assert.equal(instructionFilename('/uploads/attachments/product/' + 'a'.repeat(150) + '.pdf', 42), 'Assembly instructions 42.pdf');
});

void test('CDN DNS validation rejects private, metadata, reserved and mapped addresses before issuing a request', async () => {
  for (const address of ['0.0.0.0', '10.0.0.1', '127.0.0.1', '169.254.169.254', '172.16.0.1', '192.168.1.1', '100.64.0.1',
    '192.0.2.1', '198.18.1.1', '224.0.0.1', '255.255.255.255']) assert.equal(publicCdnAddress({ address, family: 4 }), false, address);
  for (const address of ['::1', '::ffff:127.0.0.1', 'fc00::1', 'fe80::1', 'ff02::1', '2001:db8::1', '2002:7f00:1::']) {
    assert.equal(publicCdnAddress({ address, family: 6 }), false, address);
  }
  assert.equal(publicCdnAddress({ address: '104.21.1.1', family: 4 }), true);
  assert.equal(publicCdnAddress({ address: '2606:4700::1111', family: 6 }), true);
  let requests = 0;
  const client = new CdnDocuments({ resolve: () => Promise.resolve([{ address: '104.21.1.1', family: 4 }, { address: '127.0.0.1', family: 4 }]),
    request: () => { requests++; return Promise.resolve(response([])); } });
  await assert.rejects(() => client.download(key, 1));
  assert.equal(requests, 0, 'A mixed public/private DNS answer must not trigger a connection');
});

void test('HTTPS options pin the checked address and retain certificate hostname, SNI and Host without redirects or pooled sockets', () => {
  const options = pinnedCdnOptions(key, { address: '104.21.1.1', family: 4 }, new AbortController().signal);
  assert.equal(options.hostname, 'cdn.mohd.it');
  assert.equal(options.servername, 'cdn.mohd.it');
  assert.equal(options.rejectUnauthorized, true);
  assert.equal(options.agent, false);
  assert.equal(options.path, '/uploads/attachments/product/1/2/Synthetic%20assembly.pdf');
  assert.ok(options.lookup);
  options.lookup('cdn.mohd.it', { all: false }, (error, address, family) => {
    assert.equal(error, null); assert.equal(address, '104.21.1.1'); assert.equal(family, 4);
  });
  options.lookup('cdn.mohd.it', { all: true }, (error, addresses) => {
    assert.equal(error, null); assert.deepEqual(addresses, [{ address: '104.21.1.1', family: 4 }]);
  });
});

void test('bounded streamed CDN bodies require complete matching MIME, decodable content, no redirects and no compression', async () => {
  const bytes = await pdf('Synthetic instructions');
  const client = (factory: () => CdnResponse) => new CdnDocuments({ resolve: () => Promise.resolve([{ address: '104.21.1.1', family: 4 }]),
    request: () => Promise.resolve(factory()) });
  const imported = await client(() => response([bytes.subarray(0, 16), bytes.subarray(16)], { length: String(bytes.length), mime: 'application/pdf; charset=binary' })).download(key, 1);
  assert.deepEqual(imported.bytes, bytes);
  assert.equal(imported.mime, 'application/pdf');
  assert.match(imported.digest, /^[a-f0-9]{64}$/);
  for (const override of [{ status: 301 }, { status: 302 }, { status: 206 }, { status: 404 }, { mime: 'text/html' },
    { mime: 'image/png' }, { encoding: 'gzip' }, { range: 'bytes 0-10/100' }, { length: String(bytes.length + 1) },
    { length: '-1' }, { length: 'invalid' }, { length: String(MAX_DOCUMENT_BYTES + 1) }]) {
    await assert.rejects(() => client(() => response([bytes], override)).download(key, 1));
  }
  await assert.rejects(() => client(() => response([Buffer.alloc(MAX_DOCUMENT_BYTES), Buffer.from('x')], { mime: 'text/plain' })).download('/uploads/attachments/product/large.txt', 1));
  await assert.rejects(() => client(() => response([Buffer.from('%PDF-1.7\ninvalid\n%%EOF')])).download(key, 1));
  const malformed = Buffer.from('%PDF-1.7\ninvalid\n%%EOF');
  const budget = { remaining: malformed.length + 1 };
  await assert.rejects(() => client(() => response([malformed])).download(key, 1, undefined, budget));
  assert.equal(budget.remaining, 1, 'Malformed files still consume the aggregate stream budget');
  await assert.rejects(() => client(() => response([bytes], { length: String(bytes.length) })).download(key, 1, undefined, budget));
  assert.equal(budget.remaining, 1, 'An oversized declared body is rejected before streaming');
  await assert.rejects(() => client(() => response([])).download(key, 1));
  const signal = AbortSignal.abort();
  await assert.rejects(() => client(() => response([bytes])).download(key, 1, signal));
});
