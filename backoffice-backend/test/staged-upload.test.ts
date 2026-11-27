import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import { gzipSync } from 'node:zlib';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { getGlobalDispatcher, MockAgent, setGlobalDispatcher } from 'undici';
import { z } from 'zod';
import { prepareStagedUpload, readUploadPayload } from '../src/evidence/staged-upload';

function enableStaging(t: TestContext) {
  const values = {
    BACKOFFICE_RUNTIME: 'vercel',
    BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_stage-test_fake',
    VERCEL_BLOB_API_URL: 'https://blob-control.invalid/api/blob',
  };
  for (const [key, value] of Object.entries(values)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const dispatcher = getGlobalDispatcher();
  const mock = new MockAgent();
  mock.disableNetConnect();
  setGlobalDispatcher(mock);
  t.after(async () => {
    setGlobalDispatcher(dispatcher);
    await mock.close();
  });
  return mock;
}

const delegationSchema = z.strictObject({
  pathname: z.string(),
  operations: z.tuple([z.literal('put')]),
  validUntil: z.number().int(),
  maximumSizeInBytes: z.number().int(),
  allowedContentTypes: z.tuple([z.literal('application/json')]),
});

void test('staged documents allow the complete 20 MiB upload envelope', async (t) => {
  enableStaging(t);
  const scope = { action: 'delivery-file', actorId: randomUUID(), resourceId: randomUUID() } as const;
  const envelope = Math.ceil(20 * 1024 * 1024 / 3) * 4 + 64 * 1024;
  const denied = () => Promise.reject(new NotFoundException());
  await assert.rejects(() => prepareStagedUpload(scope, { size: envelope }, denied), NotFoundException);
  await assert.rejects(() => prepareStagedUpload(scope, { size: envelope + 1 }, denied), BadRequestException);
});

void test('a staged report is signed for exactly one private JSON upload after access is checked', async (t) => {
  const blob = enableStaging(t);
  const scope = { action: 'crew-finish', actorId: randomUUID(), resourceId: randomUUID() } as const;
  let authorized = false;
  let calls = 0;
  blob.get('https://blob-control.invalid').intercept({ method: 'POST', path: '/api/blob/signed-token' }).reply(200, ({ body }) => {
    calls++;
    assert.equal(authorized, true);
    assert(typeof body === 'string', 'Expected a JSON request');
    const data: unknown = JSON.parse(body);
    const delegation = delegationSchema.parse(data);
    assert.match(delegation.pathname, new RegExp(`^staging/crew-finish/${scope.actorId}/${scope.resourceId}/[0-9]+-[0-9a-f-]+\\.json$`));
    assert.equal(delegation.maximumSizeInBytes, 12_000_000);
    const token = Buffer.from(JSON.stringify({ ...delegation, storeId: 'stage-test' })).toString('base64url');
    return { delegationToken: `${token}.fake`, clientSigningToken: 'test-key', validUntil: delegation.validUntil };
  });
  const signed = await prepareStagedUpload(scope, { size: 12_000_000 }, () => {
    authorized = true;
    return Promise.resolve();
  });
  const url = new URL(signed.url);
  assert.equal(url.origin, 'https://blob-control.invalid');
  assert.equal(url.pathname, '/api/blob/');
  assert.equal(url.searchParams.get('pathname'), `staging/crew-finish/${scope.actorId}/${scope.resourceId}/${signed.expiresAt}-${signed.uploadId}.json`);
  assert.equal(url.searchParams.get('vercel-blob-ttl-days'), '1');
  await assert.rejects(() => prepareStagedUpload(scope, { size: 1 }, () => Promise.reject(new NotFoundException())), NotFoundException);
  await assert.rejects(() => prepareStagedUpload(scope, { size: 32 * 1024 * 1024 + 1 }, () => Promise.resolve()), BadRequestException);
  assert.equal(calls, 1);
  blob.assertNoPendingInterceptors();
});

void test('staged references cannot change actor, resource or action, and keep the body intact on retries', async (t) => {
  const blob = enableStaging(t);
  const scope = { action: 'crew-issue', actorId: randomUUID(), resourceId: randomUUID() } as const;
  const reference = { uploadId: randomUUID(), expiresAt: Date.now() + 60_000 };
  const key = `/staging/crew-issue/${scope.actorId}/${scope.resourceId}/${reference.expiresAt}-${reference.uploadId}.json`;
  const payload = { requestId: randomUUID(), photo: { base64: 'A'.repeat(5_000_000) } };
  const json = JSON.stringify(payload);
  let length = Buffer.byteLength(json);
  const origin = 'https://stage-test.private.blob.vercel-storage.com';
  let calls = 0;
  blob.get(origin).intercept({ method: 'GET', path: /^\/staging\// }).reply(({ path }) => {
    calls++;
    const url = new URL(path, origin);
    assert.equal(url.searchParams.get('cache'), '0');
    if (url.pathname !== key) return { statusCode: 404 };
    return {
      statusCode: 200,
      data: json,
      responseOptions: { headers: { 'content-type': 'application/json', 'content-length': String(length) } },
    };
  }).persist();
  const authorize = () => Promise.resolve();
  for (const wrongScope of [
    { ...scope, actorId: randomUUID() },
    { ...scope, resourceId: randomUUID() },
    { ...scope, action: 'crew-finish' as const },
  ]) {
    await assert.rejects(() => readUploadPayload(wrongScope, reference, authorize), BadRequestException);
  }
  await assert.rejects(() => readUploadPayload(scope, { ...reference, expiresAt: Date.now() - 100 }, authorize), BadRequestException);
  await assert.rejects(() => readUploadPayload(scope, reference, () => Promise.reject(new NotFoundException())), NotFoundException);
  assert.equal(calls, 3);
  assert.deepEqual(await readUploadPayload(scope, reference, authorize), payload);
  assert.deepEqual(await readUploadPayload(scope, reference, authorize), payload);
  length = 1;
  await assert.rejects(() => readUploadPayload(scope, reference, authorize), BadRequestException);
  assert.equal(await readUploadPayload(scope, payload, authorize), payload);
  assert.equal(calls, 6);
});

void test('gzip without Content-Length uses stored metadata and validates the exact decoded size', async (t) => {
  const blob = enableStaging(t);
  const scope = { action: 'crew-finish', actorId: randomUUID(), resourceId: randomUUID() } as const;
  const reference = { uploadId: randomUUID(), expiresAt: Date.now() + 60_000 };
  const pathname = `staging/crew-finish/${scope.actorId}/${scope.resourceId}/${reference.expiresAt}-${reference.uploadId}.json`;
  const origin = 'https://stage-test.private.blob.vercel-storage.com';
  const payload = { requestId: randomUUID(), photo: { base64: 'A'.repeat(5_000_000) } };
  const json = JSON.stringify(payload);
  let size = Buffer.byteLength(json);
  let metadataPath = pathname;
  let metadataReads = 0;
  blob.get(origin).intercept({ method: 'GET', path: `/${pathname}?cache=0` }).reply(200, gzipSync(json), {
    headers: { 'content-type': 'application/json', 'content-encoding': 'gzip', etag: 'W/"gzip-representation"' },
  }).persist();
  blob.get('https://blob-control.invalid').intercept({ method: 'GET', path: /^\/api\/blob\?/ }).reply(200, ({ path }) => {
    metadataReads++;
    const url = new URL(path, 'https://blob-control.invalid');
    assert.equal(url.searchParams.get('url'), pathname);
    return { pathname: metadataPath, contentType: 'application/json', size, etag: '"stored-representation"' };
  }).persist();
  const authorize = () => Promise.resolve();
  assert.deepEqual(await readUploadPayload(scope, reference, authorize), payload);
  size--;
  await assert.rejects(() => readUploadPayload(scope, reference, authorize), BadRequestException);
  size++;
  metadataPath = 'another/path.json';
  await assert.rejects(() => readUploadPayload(scope, reference, authorize), BadRequestException);
  assert.equal(metadataReads, 3);
});
