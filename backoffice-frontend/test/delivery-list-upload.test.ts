import assert from 'node:assert/strict';
import { act, createElement, useState } from 'react';
import test from 'node:test';
import { z } from 'zod';
import { appointmentSchema, deliverySchema, detailSchema, fileSchema } from '../src/lib/contracts';
import { mutate } from '../src/lib/api';
import { ApiFixture, deliveryId, domHarness, hasToast, settle, waitFor } from './refresh-fixtures';

const resource = `/deliveries/${deliveryId}`;
const uploadResource = `${resource}/files`;
const uploadBody = z.object({
  requestId: z.uuid(), name: z.string(), base64: z.string(), kind: z.literal('document'),
  appointmentId: z.string().nullable(), itemId: z.number().nullable(), issueId: z.string().nullable(),
  documentPurpose: z.enum(['general', 'instruction', 'drawing']),
});

function sameSkuFixture() {
  const api = new ApiFixture();
  const source = api.detail.delivery.source;
  const first = source.items[0]; assert.ok(first);
  source.saleOrderId = 101;
  source.saleOrderName = 'ORDER A';
  source.salesOrders = [{ id: 101, name: 'ORDER A' }, { id: 102, name: 'ORDER B' }];
  source.items = [
    { ...first, sourceLineId: 10, saleOrderId: 101, name: 'Identical wardrobe' },
    { ...first, sourceLineId: 20, saleOrderId: 102, name: 'Identical wardrobe' },
  ];
  return api;
}

function dialog(document: Document): HTMLElement {
  const element = document.querySelector('[role="dialog"]');
  assert.ok(element instanceof HTMLElement, 'The upload dialog must be open');
  return element;
}

function select(scope: ParentNode, name: string): HTMLSelectElement {
  const element = scope.querySelector(`select[name="${name}"]`);
  assert.ok(element instanceof HTMLSelectElement, `Missing ${name} selector`);
  return element;
}

async function choose(scope: ParentNode, name: string, value: string) {
  const field = select(scope, name);
  assert.ok(Array.from(field.options).some((option) => option.value === value), `Missing ${name} option ${value}`);
  await act(async () => { field.value = value; field.dispatchEvent(new Event('change', { bubbles: true })); });
}

async function attach(scope: ParentNode, name = 'DEMO assembly instructions.txt') {
  const input = scope.querySelector('input[name="file"]');
  assert.ok(input instanceof HTMLInputElement);
  const file = new File(['DEMO instructions for ORDER B only.'], name, { type: 'text/plain' });
  const files = {
    0: file, length: 1,
    item(index: number) { return index === 0 ? file : null; },
    [Symbol.iterator]() { return [file][Symbol.iterator](); },
  } satisfies FileList;
  Object.defineProperty(input, 'files', { configurable: true, value: files });
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  return file;
}

async function submit(scope: ParentNode) {
  const form = scope.querySelector('form');
  assert.ok(form instanceof HTMLFormElement);
  await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
}

function completeUpload(api: ApiFixture, id: string, itemId: number | null, purpose: 'general' | 'instruction' | 'drawing') {
  return {
    ...api.detail,
    files: [...api.detail.files, fileSchema.parse({
      id, deliveryId, name: 'DEMO assembly instructions.txt', mime: 'text/plain', size: 35, kind: 'document',
      appointmentId: null, itemId, issueId: null, status: 'ready', createdAt: '2026-11-19T16:00:00Z',
      documentPurpose: purpose, documentVersion: 1, documentSource: 'local_upload', supersedesFileId: null,
      uploadedBy: { id: '50000000-0000-4000-8000-000000000002', name: 'DEMO operator' },
    })],
  };
}

void test('list upload requires explicit scope and distinguishes identical products in two sales orders', { concurrency: false }, async () => {
  const api = sameSkuFixture();
  const page = await domHarness(api);
  try {
    const { DeliveryDocumentUploadDialog } = await import('../src/components/delivery-document-upload');
    let uploaded = 0;
    await page.render(createElement(DeliveryDocumentUploadDialog, {
      id: deliveryId, open: true, onClose: () => undefined, onUploaded: () => { uploaded++; },
    }));
    const document = page.dom.window.document;
    await waitFor(() => document.querySelector('select[name="itemId"]') !== null, 'upload scope choices');
    const editor = dialog(document);
    assert.match(editor.textContent ?? '', /Upload document/);
    assert.match(editor.textContent ?? '', /DEMO\/OUT\/REFRESH/);
    assert.match(editor.textContent ?? '', /DEMO original customer/);
    const target = select(editor, 'itemId');
    assert.equal(target.value, '', 'A document must not silently attach to a delivery header or its first line');
    assert.match(target.textContent ?? '', /ORDER A/);
    assert.match(target.textContent ?? '', /ORDER B/);
    await attach(editor);
    await submit(editor);
    await settle();
    assert.equal(api.calls.filter((call) => call.method === 'POST').length, 0, 'Missing scope must not send an upload');

    await choose(editor, 'itemId', '20');
    await choose(editor, 'documentPurpose', 'instruction');
    const pending = api.defer(uploadResource, 'POST');
    await submit(editor);
    await waitFor(() => pending.called, 'exact-line document request');
    const mutation = api.calls.find((call) => call.method === 'POST'); assert.ok(mutation);
    const body = uploadBody.parse(mutation.body);
    assert.deepEqual({ path: mutation.pathname, itemId: body.itemId, purpose: body.documentPurpose, kind: body.kind,
      appointmentId: body.appointmentId, issueId: body.issueId },
    { path: uploadResource, itemId: 20, purpose: 'instruction', kind: 'document', appointmentId: null, issueId: null });
    assert.equal(Buffer.from(body.base64, 'base64').toString('utf8'), 'DEMO instructions for ORDER B only.');
    assert.equal(uploaded, 0, 'The list must only refresh after the backend confirms persistence');
    await act(async () => { pending.reply(completeUpload(api, body.requestId, 20, 'instruction')); });
    await waitFor(() => uploaded === 1, 'saved document callback');
  } finally { await page.close(); }
});

void test('a general delivery document sends a null line identity rather than the first product', { concurrency: false }, async () => {
  const api = sameSkuFixture();
  const page = await domHarness(api);
  try {
    const { DeliveryDocumentUploadDialog } = await import('../src/components/delivery-document-upload');
    let uploaded = false;
    await page.render(createElement(DeliveryDocumentUploadDialog, {
      id: deliveryId, open: true, onClose: () => undefined, onUploaded: () => { uploaded = true; },
    }));
    const document = page.dom.window.document;
    await waitFor(() => document.querySelector('select[name="itemId"]') !== null, 'general document upload');
    const editor = dialog(document);
    await choose(editor, 'itemId', 'delivery');
    await attach(editor);
    const pending = api.defer(uploadResource, 'POST');
    await submit(editor);
    await waitFor(() => pending.called, 'general document request');
    const mutation = api.calls.find((call) => call.method === 'POST'); assert.ok(mutation);
    const body = uploadBody.parse(mutation.body);
    assert.equal(body.itemId, null);
    assert.equal(body.documentPurpose, 'general');
    await act(async () => { pending.reply(completeUpload(api, body.requestId, null, 'general')); });
    await waitFor(() => uploaded, 'general document persistence');
  } finally { await page.close(); }
});

void test('failed upload retains its file, exact line, purpose and retry identity across refresh and reopening', { concurrency: false }, async () => {
  const api = sameSkuFixture();
  const page = await domHarness(api);
  try {
    const { DeliveryDocumentUploadDialog } = await import('../src/components/delivery-document-upload');
    let uploaded = 0;
    let closed = 0;
    const props = { id: deliveryId, onClose: () => { closed++; }, onUploaded: () => { uploaded++; } };
    await page.render(createElement(DeliveryDocumentUploadDialog, { ...props, open: true }));
    const document = page.dom.window.document;
    await waitFor(() => document.querySelector('select[name="itemId"]') !== null, 'retry upload form');
    let editor = dialog(document);
    await choose(editor, 'itemId', '20');
    await choose(editor, 'documentPurpose', 'drawing');
    await attach(editor);
    const failed = api.defer(uploadResource, 'POST');
    await submit(editor);
    await waitFor(() => failed.called, 'initial upload attempt');
    const firstCall = api.calls.find((call) => call.method === 'POST'); assert.ok(firstCall);
    const firstBody = uploadBody.parse(firstCall.body);
    await act(async () => { editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    assert.equal(closed, 0, 'Pending file registration must not be dismissed with Escape');
    assert.equal(uploaded, 0);
    await act(async () => { failed.reply({ message: 'DEMO temporary upload outage' }, 503); });
    await waitFor(() => {
      const button = editor.querySelector('button[type="submit"]');
      return button instanceof HTMLButtonElement && !button.disabled;
    }, 'failed request released form');

    api.detail = { ...api.detail, delivery: { ...api.detail.delivery, version: 2 } };
    await page.render(createElement(DeliveryDocumentUploadDialog, { ...props, open: true, refreshKey: 1 }));
    await settle();
    editor = dialog(document);
    assert.equal(select(editor, 'itemId').value, '20');
    assert.equal(select(editor, 'documentPurpose').value, 'drawing');
    await page.render(createElement(DeliveryDocumentUploadDialog, { ...props, open: false, refreshKey: 1 }));
    await page.render(createElement(DeliveryDocumentUploadDialog, { ...props, open: true, refreshKey: 1 }));
    await waitFor(() => document.querySelector('[role="dialog"] select[name="itemId"]') !== null, 'reopened retained draft');
    editor = dialog(document);
    assert.equal(select(editor, 'itemId').value, '20');
    assert.equal(select(editor, 'documentPurpose').value, 'drawing');
    const retried = api.defer(uploadResource, 'POST');
    await submit(editor);
    await waitFor(() => retried.called, 'retained file retry');
    const mutations = api.calls.filter((call) => call.method === 'POST');
    assert.equal(mutations.length, 2);
    const secondCall = mutations[1]; assert.ok(secondCall);
    assert.deepEqual(uploadBody.parse(secondCall.body), firstBody, 'Uncertain retries must reuse the exact file payload and request identity');
    await act(async () => { retried.reply(completeUpload(api, firstBody.requestId, 20, 'drawing')); });
    await waitFor(() => uploaded === 1, 'retry persistence callback');
  } finally { await page.close(); }
});

void test('a delivery list upload action selects its row without opening delivery details', { concurrency: false }, async () => {
  const api = sameSkuFixture();
  const page = await domHarness(api);
  try {
    const { DeliveryListTable } = await import('../src/components/delivery-list-table');
    const opened: string[] = [];
    const uploads: string[] = [];
    await page.render(createElement(DeliveryListTable, {
      items: [api.detail.delivery], selected: null, onOpen: (id) => { opened.push(id); }, onUpload: (id) => { uploads.push(id); },
    }));
    const document = page.dom.window.document;
    const action = [...document.querySelectorAll('tbody button')].find((entry) => /upload/i.test(entry.getAttribute('aria-label') ?? entry.textContent ?? ''));
    assert.ok(action instanceof HTMLButtonElement, 'Each delivery row needs an accessible upload action');
    await act(async () => { action.click(); });
    assert.deepEqual(uploads, [deliveryId]);
    assert.deepEqual(opened, []);
    assert.deepEqual(api.calls, [], 'The row action itself must not mutate or fetch unrelated data');
  } finally { await page.close(); }
});

void test('instruction upload keeps the clicked same-SKU order line and retries without changing its scope', { concurrency: false }, async () => {
  const api = sameSkuFixture();
  const page = await domHarness(api);
  try {
    const { DeliveryProductLines } = await import('../src/components/delivery-product-lines');
    function ProductLinesFixture() {
      const [detail, setDetail] = useState(api.detail);
      return createElement(DeliveryProductLines, {
        detail, saveService: async () => 1,
        uploadInstruction: async (path, body, method) => {
          const updated = await mutate(resource + path, detailSchema, body, method);
          setDetail(updated);
          return updated.delivery.version;
        },
      });
    }
    await page.render(createElement(ProductLinesFixture));
    const document = page.dom.window.document;
    const firstLine = document.getElementById('product-line-10');
    const secondLine = document.getElementById('product-line-20');
    assert.ok(firstLine && secondLine);
    const action = secondLine.querySelector('button[aria-label^="Upload instruction"]');
    assert.ok(action instanceof HTMLButtonElement);
    assert.match(action.getAttribute('aria-label') ?? '', /ORDER B.*20/);
    assert.match(firstLine.querySelector('button[aria-label^="Upload instruction"]')?.getAttribute('aria-label') ?? '', /ORDER A.*10/);
    await act(async () => { action.focus(); action.click(); });
    const editor = dialog(document);
    const review = editor.querySelector('section[aria-label="Review before upload"]');
    assert.match(review?.textContent ?? '', /ORDER B.*20.*Instruction/s);
    assert.doesNotMatch(review?.textContent ?? '', /ORDER A/);
    assert.equal(editor.querySelector('select'), null, 'The selected line and instruction purpose are fixed');
    await attach(editor);

    const failed = api.defer(uploadResource, 'POST');
    await submit(editor);
    await waitFor(() => failed.called, 'line instruction request');
    const first = api.calls.find((call) => call.method === 'POST');
    assert.ok(first);
    const payload = uploadBody.parse(first.body);
    assert.equal(payload.itemId, 20);
    assert.equal(payload.documentPurpose, 'instruction');
    assert.equal(payload.appointmentId, null);
    assert.equal(payload.issueId, null);
    assert.equal(document.querySelector('[role="dialog"]'), editor);
    await act(async () => { failed.reply({ message: 'DEMO temporary upload outage' }, 503); });
    await waitFor(() => hasToast(document, 'DEMO temporary upload outage', 'error'), 'recoverable document error');
    assert.match(editor.textContent ?? '', /DEMO assembly instructions\.txt/);

    const retried = api.defer(uploadResource, 'POST');
    await submit(editor);
    await waitFor(() => retried.called, 'line instruction retry');
    const last = api.calls.filter((call) => call.method === 'POST').at(-1);
    assert.ok(last);
    assert.deepEqual(uploadBody.parse(last.body), payload);
    await act(async () => { retried.reply(completeUpload(api, payload.requestId, 20, 'instruction')); });
    await waitFor(() => document.querySelector('[role="dialog"]') === null, 'successful upload closes the dialog');
    await waitFor(() => document.activeElement === action, 'focus returns to the originating line');
    assert.ok(secondLine.querySelector(`a[href$="/${payload.requestId}"]`));
    assert.equal(firstLine.querySelector(`a[href$="/${payload.requestId}"]`), null);
  } finally { await page.close(); }
});

void test('a new document version keeps the existing exact product, visit and issue associations', { concurrency: false }, async () => {
  const api = sameSkuFixture();
  const oldId = '51000000-0000-4000-8000-000000000001';
  const visitId = '51000000-0000-4000-8000-000000000002';
  const issueId = '51000000-0000-4000-8000-000000000003';
  const operatorId = '50000000-0000-4000-8000-000000000002';
  api.detail.delivery.appointments = [appointmentSchema.parse({
    id: visitId, startsAt: '2026-11-20T09:00:00Z', endsAt: '2026-11-20T11:00:00Z', status: 'booked',
    cancellationReason: null, returnRequestId: null, assignments: [], results: [],
  })];
  api.detail.delivery.issues = [deliverySchema.shape.issues.element.parse({
    id: issueId, type: 'damage', description: 'DEMO revised installation instructions needed', itemIds: [20], photoIds: [],
    notes: null, status: 'open', createdAt: '2026-11-19T09:00:00Z', authorId: operatorId,
    authorName: 'DEMO operator', source: 'operator', resolution: null, resolvedAt: null, resolvedBy: null, appointmentId: visitId,
  })];
  const original = fileSchema.parse({
    id: oldId, deliveryId, name: 'DEMO ORDER B instructions.txt', mime: 'text/plain', size: 20, kind: 'document',
    appointmentId: visitId, itemId: 20, issueId, status: 'ready', createdAt: '2026-11-18T16:00:00Z',
    documentPurpose: 'instruction', documentVersion: 2, documentSource: 'local_upload', supersedesFileId: null,
    uploadedBy: { id: operatorId, name: 'DEMO operator' },
  });
  api.detail.files = [original];
  const previousFiles = structuredClone(api.detail.files);
  const page = await domHarness(api);
  try {
    const { DeliveryDocumentUploadDialog } = await import('../src/components/delivery-document-upload');
    let uploaded = 0;
    await page.render(createElement(DeliveryDocumentUploadDialog, {
      id: deliveryId, open: true, onClose: () => undefined, onUploaded: () => { uploaded++; },
    }));
    const document = page.dom.window.document;
    await waitFor(() => document.querySelector('select[name="itemId"]') !== null, 'version upload form');
    let editor = dialog(document);
    const versionSelector = [...editor.querySelectorAll('select')].find((field) => [...field.options].some((option) => option.value === oldId));
    assert.ok(versionSelector instanceof HTMLSelectElement, 'A ready document must be selectable for replacement');
    await act(async () => { versionSelector.value = oldId; versionSelector.dispatchEvent(new Event('change', { bubbles: true })); });
    editor = dialog(document);
    assert.equal(select(editor, 'itemId').value, '20');
    for (const name of ['itemId', 'appointmentId', 'issueId']) assert.equal(select(editor, name).disabled, true, `A replacement must retain its ${name} association`);
    assert.equal(select(editor, 'appointmentId').value, visitId);
    assert.equal(select(editor, 'issueId').value, issueId);
    assert.match(editor.querySelector('section[aria-label="Review before upload"]')?.textContent ?? '', /ORDER B.*Version 3/s);
    await attach(editor);
    const pending = api.defer(uploadResource, 'POST');
    await submit(editor);
    await waitFor(() => pending.called, 'replacement version request');
    const mutation = api.calls.find((call) => call.method === 'POST'); assert.ok(mutation);
    const body = uploadBody.extend({ supersedesFileId: z.literal(oldId) }).parse(mutation.body);
    assert.deepEqual({ itemId: body.itemId, appointmentId: body.appointmentId, issueId: body.issueId, supersedesFileId: body.supersedesFileId },
      { itemId: 20, appointmentId: visitId, issueId, supersedesFileId: oldId });
    const replacement = fileSchema.parse({ ...original, id: body.requestId, name: body.name, size: 35,
      documentVersion: 3, supersedesFileId: oldId, createdAt: '2026-11-19T16:00:00Z' });
    await act(async () => { pending.reply({ ...api.detail, files: [...api.detail.files, replacement] }); });
    await waitFor(() => uploaded === 1, 'replacement persistence callback');
    assert.deepEqual(api.detail.files, previousFiles, 'The uploader must not rewrite prior document metadata');
    const options = [...dialog(document).querySelectorAll<HTMLOptionElement>('select option')];
    assert.equal(options.some((option) => option.value === oldId), false, 'A superseded version must not be offered as the current replacement target');
    assert.ok(options.some((option) => option.value === replacement.id && option.textContent?.includes('Version 4')),
      'The next replacement must continue from the newly saved version');
  } finally { await page.close(); }
});
