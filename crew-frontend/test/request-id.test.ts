import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequestId } from '../src/shared/lib/request-id';

void test('request IDs use the browser secure UUID implementation when available', () => {
  let fallbackUsed = false;
  const id = createRequestId({ randomUUID: () => '199ad632-5bd5-4d94-944e-59a7944567b2', getRandomValues: (bytes) => { fallbackUsed = true; return bytes; } });
  assert.equal(id, '199ad632-5bd5-4d94-944e-59a7944567b2');
  assert.equal(fallbackUsed, false);
});

void test('HTTP LAN uses getRandomValues and writes the RFC UUIDv4 version and variant bits', () => {
  let calls = 0;
  const id = createRequestId({ getRandomValues: (bytes) => { calls++; assert.equal(bytes.length, 16); return bytes.fill(255); } });
  assert.equal(calls, 1);
  assert.equal(id, 'ffffffff-ffff-4fff-bfff-ffffffffffff');
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
});

void test('HTTP LAN fallback retains the entropy outside the six UUID metadata bits', () => {
  const id = createRequestId({ getRandomValues: (bytes) => { for (let index = 0; index < bytes.length; index++) bytes[index] = index; return bytes; } });
  assert.equal(id, '00010203-0405-4607-8809-0a0b0c0d0e0f');
});
