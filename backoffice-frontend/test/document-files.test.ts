import assert from 'node:assert/strict';
import { act, createElement } from 'react';
import test from 'node:test';
import { z } from 'zod';
import { isViewableDocument, loadPrivateDocument, maxDocumentBytes, maxPhotoBytes, uploadByteLimit } from '../src/lib/document-file';
import { ApiFixture, button, click, domHarness, waitFor } from './refresh-fixtures';

void test('document and photo limits remain distinct and only passive browser formats are viewable', () => {
  assert.equal(uploadByteLimit('document'), 20 * 1024 * 1024);
  assert.equal(uploadByteLimit('photo'), 5 * 1024 * 1024);
  assert.equal(maxDocumentBytes, 4 * maxPhotoBytes);
  for (const mime of ['application/pdf', 'image/png', 'image/jpeg', 'text/plain']) assert.equal(isViewableDocument(mime), true);
  for (const mime of ['text/html', 'image/svg+xml', 'application/acad', 'application/octet-stream']) assert.equal(isViewableDocument(mime), false);
});

void test('private preview fetch preserves credentials, rejects expired access and bounds streamed bytes', async (t) => {
  const controller = new AbortController();
  let response = new Response('manual', { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  t.mock.method(globalThis, 'fetch', (_url: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(init?.credentials, 'include'); assert.equal(init?.cache, 'no-store'); assert.equal(init?.redirect, 'error');
    assert.equal(init?.signal, controller.signal);
    return Promise.resolve(response);
  });
  assert.equal(await (await loadPrivateDocument('/private', controller.signal)).text(), 'manual');
  response = new Response('Sign in', { status: 401 });
  await assert.rejects(loadPrivateDocument('/private', controller.signal), /unavailable/);
  response = new Response('<script>unsafe</script>', { headers: { 'Content-Type': 'text/html' } });
  await assert.rejects(loadPrivateDocument('/private', controller.signal), /Unsupported/);
  response = new Response('small', { headers: { 'Content-Type': 'application/pdf', 'Content-Length': String(maxDocumentBytes + 1) } });
  await assert.rejects(loadPrivateDocument('/private', controller.signal), /too large/);
  response = new Response(new Uint8Array(maxDocumentBytes + 1), { headers: { 'Content-Type': 'application/pdf' } });
  await assert.rejects(loadPrivateDocument('/private', controller.signal), /too large/);
});

void test('manual readiness starts unset and allows ready with no files, retaining retry identity', { concurrency: false }, async () => {
  const api = new ApiFixture(); api.detail.files = [];
  const page = await domHarness(api);
  const { DeliveryDocumentationReadiness } = await import('../src/components/delivery-documentation-readiness');
  const schema = z.object({ version: z.number(), requestId: z.uuid(), status: z.enum(['to_upload', 'ready']) });
  const requests: z.infer<typeof schema>[] = [];
  const command = async (path: string, body: unknown, method?: string) => {
    assert.equal(path, '/documentation-readiness'); assert.equal(method, 'PATCH');
    requests.push(schema.parse(body));
    if (requests.length === 1) throw new Error('Temporary failure');
    return api.detail.delivery.version + 1;
  };
  try {
    await page.render(createElement(DeliveryDocumentationReadiness, { delivery: api.detail.delivery, command }));
    const document = page.dom.window.document;
    assert.match(document.body.textContent ?? '', /Documentation status not set/);
    assert.equal(requests.length, 0);
    const select = document.querySelector('select[name="documentationReadiness"]'); assert.ok(select instanceof HTMLSelectElement);
    await act(async () => { select.value = 'ready'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    await click(button(document, 'Save documentation status'));
    await waitFor(() => document.querySelector('[role="alert"]') !== null, 'failed readiness response');
    assert.equal(select.value, 'ready');
    await click(button(document, 'Save documentation status'));
    assert.equal(requests.length, 2); assert.deepEqual(requests[0], requests[1]);
    assert.equal(requests[0]?.status, 'ready');
    assert.equal(api.detail.files.length, 0);
    for (const locale of ['en', 'it', 'ru', 'uz'] as const) {
      await page.render(createElement(DeliveryDocumentationReadiness, { delivery: api.detail.delivery, command }), locale);
      assert.doesNotMatch(document.body.textContent ?? '', /MISSING_MESSAGE|undefined/);
    }
  } finally { await page.close(); }
});

void test('in-app text viewer renders text safely, aborts the private request and revokes its URL on close', { concurrency: false }, async () => {
  const api = new ApiFixture();
  const page = await domHarness(api);
  const { DocumentViewerLink } = await import('../src/components/document-viewer');
  const originalFetch = globalThis.fetch;
  const createUrl = URL.createObjectURL; const revokeUrl = URL.revokeObjectURL;
  const revoked: string[] = [];
  let signal: AbortSignal | null | undefined;
  globalThis.fetch = (_url, init) => { signal = init?.signal; return Promise.resolve(new Response('<b>Assembly instructions</b>', { headers: { 'Content-Type': 'text/plain' } })); };
  URL.createObjectURL = () => 'blob:private-test'; URL.revokeObjectURL = (url) => { revoked.push(url); };
  try {
    await page.render(createElement(DocumentViewerLink, { url: '/private-doc', name: 'Manual.txt', mime: 'text/plain' }));
    const document = page.dom.window.document;
    const link = document.querySelector('a'); assert.ok(link);
    await act(async () => { link.click(); });
    await waitFor(() => document.querySelector('pre') !== null, 'safe text preview');
    assert.equal(document.querySelector('pre')?.textContent, '<b>Assembly instructions</b>');
    assert.equal(document.querySelector('pre b'), null);
    assert.equal(document.querySelector('a[download]')?.getAttribute('href'), 'blob:private-test');
    await click(button(document, '×'));
    await waitFor(() => revoked.length === 1, 'private URL cleanup');
    assert.equal(signal?.aborted, true);
    assert.deepEqual(revoked, ['blob:private-test']);
  } finally {
    globalThis.fetch = originalFetch; await page.close(); URL.createObjectURL = createUrl; URL.revokeObjectURL = revokeUrl;
  }
});

void test('readiness follows fresh server data when untouched and preserves an edited choice until explicit stale-draft reset', { concurrency: false }, async () => {
  const api = new ApiFixture();
  const page = await domHarness(api);
  const { DeliveryDocumentationReadiness } = await import('../src/components/delivery-documentation-readiness');
  const command = async () => { throw new Error('A stale draft must not be submitted'); };
  try {
    await page.render(createElement(DeliveryDocumentationReadiness, { delivery: api.detail.delivery, command }));
    const document = page.dom.window.document;
    const selector = () => { const select = document.querySelector('select[name="documentationReadiness"]'); assert.ok(select instanceof HTMLSelectElement); return select; };
    api.detail.delivery = { ...api.detail.delivery, version: 2, documentationReadiness: {
      status: 'ready', revision: 1, updatedAt: '2026-11-20T10:00:00Z', updatedBy: { id: api.detail.delivery.id, name: 'Francesca' },
    } };
    await page.render(createElement(DeliveryDocumentationReadiness, { delivery: api.detail.delivery, command }));
    assert.equal(selector().value, 'ready', 'Untouched selection follows another operator’s saved status');
    await act(async () => { const select = selector(); select.value = 'to_upload'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    api.detail.delivery = { ...api.detail.delivery, version: 3, documentationReadiness: {
      status: 'ready', revision: 2, updatedAt: '2026-11-20T11:00:00Z', updatedBy: { id: api.detail.delivery.id, name: 'Francesca' },
    } };
    await page.render(createElement(DeliveryDocumentationReadiness, { delivery: api.detail.delivery, command }));
    assert.equal(selector().value, 'to_upload', 'An intentional unsaved choice survives a refresh');
    const reset = Array.from(document.querySelectorAll('button')).find((entry) => entry.textContent?.includes('latest'));
    assert.ok(reset, 'The existing version-conflict flow offers an explicit reset');
    await click(reset);
    assert.equal(selector().value, 'ready');
  } finally { await page.close(); }
});
