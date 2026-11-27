import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import { dispatcherCaseSchema, dispatcherDetailSchema, dispatcherUpdateSchema } from '../src/lib/dispatcher';
import { en } from '../src/i18n/messages/dispatcher';
import { ApiFixture, button, click, deliveryId, domHarness, editInput, settle, waitFor } from './refresh-fixtures';

const caseKey = 'd'.repeat(64);
const endpoint = `/dispatcher/queue/${caseKey}`;
function install(api: ApiFixture) {
  const item = dispatcherCaseSchema.parse({
    key: caseKey, fingerprint: 'e'.repeat(64), kind: 'address_review', title: 'Correct the placeholder address',
    description: 'Ask for a real delivery address in the source workflow. Placeholder addresses must not be geocoded.',
    origin: { deliveryId, routeId: null, appointmentId: null, sourceLineId: null, issueId: null, resultId: null, cargoKind: null },
    pickingName: 'MCT/OUT/DRAFT', customerName: 'Synthetic customer', orderName: null, productName: null, quantityMilli: null, uom: null,
    reasons: ['address_placeholder_address'], facts: [], sourceOwner: null, sourceAction: null,
    target: { section: 'deliveries', deliveryId, routeId: null, tab: 'overview' },
    status: 'open', version: 0, owner: null, ownerSource: 'unassigned', nextAction: null, note: null,
    updatedAt: null, updatedBy: null, coordinationStale: false,
  });
  api.dispatcherDetails.set(endpoint, dispatcherDetailSchema.parse({ item, history: [] }));
  return item;
}
function modal(document: Document) {
  const found = document.querySelector('[role="dialog"]');
  assert.ok(found instanceof HTMLElement);
  return found;
}
function area(document: Document, name: string) {
  const found = document.querySelector(`textarea[name="${name}"]`);
  assert.ok(found instanceof HTMLTextAreaElement);
  return found;
}
function closeButton(document: Document) {
  const found = modal(document).querySelector(`button[aria-label="${en.close}"]`);
  assert.ok(found instanceof HTMLButtonElement);
  return found;
}
async function escape(document: Document) {
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
}

void test('dirty case close, Escape and outside click require explicit discard and keep editing preserves the draft', async () => {
  const api = new ApiFixture(); install(api); const page = await domHarness(api); let closed = 0;
  try {
    const { DispatcherCaseDialog } = await import('../src/components/dispatcher-case-dialog');
    await page.render(createElement(DispatcherCaseDialog, { caseKey, refreshKey: 'one', owners: [], onClose: () => { closed++; }, onSaved: () => undefined, onOpenOriginal: () => undefined }));
    const document = page.dom.window.document;
    await waitFor(() => document.querySelector('textarea') !== null, 'case draft');
    await editInput(area(document, 'nextAction'), 'Ask customer for the actual address');
    await editInput(area(document, 'coordinationNote'), 'Phone follow-up still in progress');
    for (const [reason, dismiss] of [
      ['close', () => click(closeButton(document))],
      ['Escape', () => escape(document)],
      ['outside click', () => act(async () => {
        document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
        document.body.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, cancelable: true, button: 0 }));
        document.body.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
      })],
    ] as const) {
      await settle();
      await dismiss();
      await waitFor(() => document.querySelector('[role="alertdialog"]') !== null, `discard confirmation after ${reason}`);
      assert.equal(closed, 0);
      assert.ok(document.querySelector('[role="alertdialog"]')?.textContent?.includes(en.unsavedHelp));
      await click(button(document, en.keepEditing));
      assert.equal(document.querySelector('[role="alertdialog"]'), null);
      assert.equal(area(document, 'nextAction').value, 'Ask customer for the actual address');
      assert.equal(area(document, 'coordinationNote').value, 'Phone follow-up still in progress');
    }
    await click(closeButton(document));
    await click(button(document, en.discardChanges));
    assert.equal(closed, 1);
    assert.equal(api.calls.some(({ method }) => method === 'PATCH'), false, 'Discard never saves coordination');
  } finally { await page.close(); }
});

void test('a clean case closes directly, while returning edited fields to their original values clears the warning', async () => {
  const api = new ApiFixture(); install(api); const page = await domHarness(api); let closed = 0;
  try {
    const { DispatcherCaseDialog } = await import('../src/components/dispatcher-case-dialog');
    await page.render(createElement(DispatcherCaseDialog, { caseKey, refreshKey: 'one', owners: [], onClose: () => { closed++; }, onSaved: () => undefined, onOpenOriginal: () => undefined }));
    const document = page.dom.window.document;
    await waitFor(() => document.querySelector('textarea') !== null, 'clean case');
    await editInput(area(document, 'coordinationNote'), 'Temporary note');
    await editInput(area(document, 'coordinationNote'), '');
    await click(closeButton(document));
    assert.equal(closed, 1);
    assert.equal(document.querySelector('[role="alertdialog"]'), null);
  } finally { await page.close(); }
});

void test('pending or failed coordination cannot silently discard a draft, and a successful save resets the close warning', async () => {
  const api = new ApiFixture(); const original = install(api); const page = await domHarness(api); let closed = 0;
  try {
    const { DispatcherCaseDialog } = await import('../src/components/dispatcher-case-dialog');
    await page.render(createElement(DispatcherCaseDialog, { caseKey, refreshKey: 'one', owners: [], onClose: () => { closed++; }, onSaved: () => undefined, onOpenOriginal: () => undefined }));
    const document = page.dom.window.document;
    await waitFor(() => document.querySelector('textarea') !== null, 'case form');
    await editInput(area(document, 'nextAction'), 'Verify the address with the customer');
    await editInput(area(document, 'coordinationNote'), 'Customer called');
    const failed = api.defer(endpoint, 'PATCH');
    const form = area(document, 'coordinationNote').closest('form'); assert.ok(form);
    await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    assert.equal(closeButton(document).disabled, true);
    await escape(document); assert.equal(closed, 0);
    await act(async () => { failed.reply({ message: 'Temporary failure' }, 503); });
    await waitFor(() => !button(modal(document), en.save).disabled, 'retry after failure');
    await click(closeButton(document));
    assert.ok(document.querySelector('[role="alertdialog"]'));
    await click(button(document, en.keepEditing));
    const success = api.defer(endpoint, 'PATCH');
    await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    const command = dispatcherUpdateSchema.parse(api.calls.findLast(({ method }) => method === 'PATCH')?.body);
    await act(async () => { success.reply(dispatcherDetailSchema.parse({ item: { ...original, version: 1, nextAction: command.nextAction, note: command.note, ownerSource: 'coordination' }, history: [] })); });
    await waitFor(() => !closeButton(document).disabled, 'saved draft');
    assert.equal(area(document, 'coordinationNote').value, '');
    await click(closeButton(document));
    assert.equal(document.querySelector('[role="alertdialog"]'), null);
    assert.equal(closed, 1);
  } finally { await page.close(); }
});
