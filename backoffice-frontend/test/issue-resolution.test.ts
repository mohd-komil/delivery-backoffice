import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import type { DeliveryDetail } from '../src/lib/contracts';
import { ApiFixture, button, click, deliveryId, detailFixture, domHarness, editInput, user, waitFor } from './refresh-fixtures';

const issueId = '50000000-0000-4000-8000-000000000054';
const resolution = 'Site access checked and cleared.';

void test('resolving the last issue updates the open drawer and lets the operator complete the delivery at the saved version', async () => {
  const api = new ApiFixture();
  const issue: DeliveryDetail['delivery']['issues'][number] = {
    id: issueId, type: 'access', description: 'Access to the building was blocked.', itemIds: [], photoIds: [], notes: null,
    status: 'open', createdAt: '2026-11-16T10:00:00Z', authorId: user.id, authorName: user.name, source: 'operator',
    resolution: null, resolvedAt: null, resolvedBy: null,
  };
  api.detail = detailFixture(1);
  api.detail.delivery.issues = [issue];
  api.detail.views = ['issues'];
  api.detail.closureBlockers = ['Open issues remain'];
  const page = await domHarness(api);
  try {
    const { DeliveryPanel } = await import('../src/components/delivery-panel');
    await page.render(createElement(DeliveryPanel, { id: deliveryId, user, initialTab: 'issues', onClose: () => undefined, onChanged: () => undefined }));
    const document = page.dom.window.document;
    await waitFor(() => document.querySelector(`#issue-${issueId}`) !== null, 'open issue');
    const panel = document.querySelector('.delivery-panel');
    assert.ok(panel);
    await click(button(panel, 'Completion review'));
    const issueCard = panel.querySelector(`#issue-${issueId}`);
    const completion = panel.querySelector('.close-section');
    const note = issueCard?.querySelector('textarea[name="resolution"]');
    const notesEditor = issueCard?.querySelector('details');
    const notesDraft = notesEditor?.querySelector('textarea[name="notes"]');
    const registrationEditor = Array.from(panel.querySelectorAll('details'))
      .find((element) => element.querySelector('summary')?.textContent?.trim() === 'Register an issue as operator');
    assert.ok(issueCard && completion);
    const issues = button(panel, 'Issues & returns');
    assert.equal(issues.getAttribute('aria-expanded'), 'true');
    assert.ok(note instanceof HTMLTextAreaElement);
    assert.ok(notesEditor instanceof page.dom.window.HTMLDetailsElement);
    assert.ok(notesDraft instanceof HTMLTextAreaElement);
    assert.ok(registrationEditor);
    assert.match(completion.textContent ?? '', /Open issues remain/u);
    assert.equal(button(completion, 'Verify & complete delivery').disabled, true);

    notesEditor.open = true;
    await editInput(notesDraft, 'Separate unsaved issue note.');
    await editInput(note, resolution);
    const resolvePath = `/deliveries/${deliveryId}/issues/${issueId}/resolve`;
    const pendingResolution = api.defer(resolvePath, 'POST');
    await click(button(issueCard, 'Resolve issue'));
    assert.deepEqual(api.calls.find(({ pathname, method }) => pathname === resolvePath && method === 'POST')?.body, { version: 1, resolution });

    const committed = detailFixture(2);
    committed.delivery.issues = [{ ...issue, status: 'resolved', resolution, resolvedBy: user.id, resolvedAt: '2026-11-16T10:15:00Z' }];
    committed.progress = 'awaiting_closure';
    committed.views = [];
    committed.closureBlockers = [];
    await act(async () => { pendingResolution.reply(committed); });

    await waitFor(() => completion.textContent?.includes('All completion conditions are satisfied.') === true, 'updated completion review');
    assert.equal(document.querySelector('.delivery-panel'), panel);
    assert.equal(button(panel, 'Issues & returns'), issues);
    assert.equal(issues.getAttribute('aria-expanded'), 'true');
    assert.doesNotMatch(completion.textContent ?? '', /Open issues remain|The record has newer data|Use latest data/u);
    assert.doesNotMatch(registrationEditor.textContent ?? '', /The record has newer data|Use latest data/u);
    assert.match(panel.textContent ?? '', /All issues resolved/u);
    assert.equal(issueCard.querySelector('textarea[name="resolution"]'), null);
    assert.match(issueCard.textContent ?? '', /resolved.*Site access checked and cleared\./su);
    assert.equal(notesEditor.open, true);
    assert.equal(notesDraft.value, 'Separate unsaved issue note.');
    assert.doesNotMatch(notesEditor.textContent ?? '', /The record has newer data|Use latest data/u);

    const completePath = `/deliveries/${deliveryId}/complete`;
    const pendingCompletion = api.defer(completePath, 'POST');
    await click(button(completion, 'Verify & complete delivery'));
    assert.deepEqual(api.calls.find(({ pathname, method }) => pathname === completePath && method === 'POST')?.body, { version: 2 });
    committed.delivery.version = 3;
    committed.delivery.completedAt = '2026-11-16T10:20:00Z';
    committed.progress = 'completed';
    await act(async () => { pendingCompletion.reply(committed); });
    await waitFor(() => completion.textContent?.includes('Delivery completed') === true, 'completed delivery');
  } finally { await page.close(); }
});

void test('issue registration keeps selected products and text through refresh until the operator reconciles the draft', async () => {
  const api = new ApiFixture();
  const page = await domHarness(api);
  try {
    const { DeliveryPanel } = await import('../src/components/delivery-panel');
    await page.render(createElement(DeliveryPanel, { id: deliveryId, user, initialTab: 'issues', onClose: () => undefined, onChanged: () => undefined }));
    const document = page.dom.window.document;
    await waitFor(() => document.querySelector('input[name="itemIds"]') !== null, 'issue product choice');
    const product = document.querySelector('input[name="itemIds"]');
    assert.ok(product instanceof page.dom.window.HTMLInputElement);
    const form = product.closest('form');
    const description = form?.querySelector('textarea[name="description"]');
    assert.ok(form && description instanceof HTMLTextAreaElement);
    await act(async () => { product.click(); });
    await editInput(description, 'Check the tabletop finish.');

    const detailPath = `/deliveries/${deliveryId}`;
    const unrelatedRefresh = api.defer(detailPath);
    await click(button(document, '↻ Refresh'));
    const unrelated = detailFixture(2, 'Updated customer display name');
    await act(async () => { unrelatedRefresh.reply(unrelated); });
    await waitFor(() => document.querySelector('.delivery-panel')?.textContent?.includes('Updated customer display name') === true, 'unrelated revision');
    assert.doesNotMatch(form.textContent ?? '', /Use latest data/u);
    assert.equal(product.checked, true);
    assert.equal(description.value, 'Check the tabletop finish.');

    const nextRefresh = api.defer(detailPath);
    await click(button(document, '↻ Refresh'));
    const changed = detailFixture(3);
    changed.delivery.source.items = [];
    changed.lineServices = [];
    await act(async () => { nextRefresh.reply(changed); });
    await waitFor(() => form.textContent?.includes('Use latest data') === true, 'removed source line');
    const unavailable = form.querySelector('input[type="checkbox"]');
    assert.ok(unavailable instanceof page.dom.window.HTMLInputElement && unavailable.checked);
    await click(button(form, 'Use latest data'));
    assert.equal(description.value, 'Check the tabletop finish.');
    assert.equal(unavailable.checked, true);
    assert.equal(button(form, 'Create issue').disabled, true);

    await act(async () => { unavailable.click(); });
    const issuePath = `${detailPath}/issues`;
    const pending = api.defer(issuePath, 'POST');
    await click(button(form, 'Create issue'));
    assert.deepEqual(api.calls.find(({ pathname, method }) => pathname === issuePath && method === 'POST')?.body, {
      version: 3, type: 'damage', description: 'Check the tabletop finish.', notes: null, itemIds: [],
    });
    changed.delivery.version = 4;
    await act(async () => { pending.reply(changed); });
    await waitFor(() => form.querySelector('textarea[name="description"]') !== description, 'registration draft cleared after save');
    const nextDescription = form.querySelector('textarea[name="description"]');
    assert.ok(nextDescription instanceof HTMLTextAreaElement);
    assert.equal(nextDescription.value, '');
  } finally { await page.close(); }
});
