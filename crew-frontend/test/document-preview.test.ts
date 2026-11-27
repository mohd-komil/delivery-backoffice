import assert from 'node:assert/strict';
import test from 'node:test';
import { loadPrivateDocument, isViewableDocument } from '../src/shared/lib/document-file';

void test('Crew preview uses its authenticated proxy and rejects login/HTML, inaccessible and oversized responses', async (t) => {
  const controller = new AbortController();
  let response = new Response('%PDF-test', { headers: { 'Content-Type': 'application/pdf' } });
  t.mock.method(globalThis, 'fetch', (url: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(url, '/api/crew/visits/private/documents/private');
    assert.equal(init?.credentials, 'same-origin'); assert.equal(init?.cache, 'no-store');
    assert.equal(init?.redirect, 'error'); assert.equal(init?.signal, controller.signal);
    return Promise.resolve(response);
  });
  const load = () => loadPrivateDocument('/api/crew/visits/private/documents/private', controller.signal);
  assert.equal((await load()).type, 'application/pdf');
  response = new Response('Denied', { status: 403 }); await assert.rejects(load(), /unavailable/);
  response = new Response('<html>Sign in</html>', { headers: { 'Content-Type': 'text/html' } }); await assert.rejects(load(), /Unsupported/);
  response = new Response('small', { headers: { 'Content-Type': 'application/pdf', 'Content-Length': String(20 * 1024 * 1024 + 1) } }); await assert.rejects(load(), /too large/);
  response = new Response(new Uint8Array(20 * 1024 * 1024 + 1), { headers: { 'Content-Type': 'application/pdf' } }); await assert.rejects(load(), /too large/);
  assert.equal(isViewableDocument('application/acad'), false); assert.equal(isViewableDocument('image/svg+xml'), false);
});
