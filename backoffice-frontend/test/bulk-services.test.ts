import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import { bulkServiceApplyPayload, bulkServicePreviewSchema, bulkServiceSelectionSchema, type BulkServicePreview } from '../src/lib/bulk-services';
import { ApiFixture, button, click, domHarness, listFixture, waitFor } from './refresh-fixtures';

const first = '71000000-0000-4000-8000-000000000001';
const second = '71000000-0000-4000-8000-000000000002';
const third = '71000000-0000-4000-8000-000000000003';
const previewPath = '/deliveries/bulk-services/preview';
const applyPath = '/deliveries/bulk-services/apply';
const selectionPath = '/deliveries/bulk-services/selection';

function previewFixture(): BulkServicePreview {
  return {
    service: 'installation_only', items: [{
      id: first, version: 3, pickingName: 'MTO/OUT/001', status: 'eligible', reason: null,
      lines: [
        { sourceLineId: 1, productName: 'Table', orderName: 'SO/001', currentService: 'delivery_only', nextService: 'installation_only', change: 'will_change', reason: null },
        { sourceLineId: 2, productName: 'Chair', orderName: null, currentService: 'delivery_only', nextService: 'delivery_only', change: 'kept', reason: 'override' },
        { sourceLineId: 3, productName: 'Lamp', orderName: null, currentService: 'delivery_only', nextService: 'delivery_only', change: 'kept', reason: 'configured_quantities' },
      ],
    }, { id: second, version: 4, pickingName: 'MTO/OUT/002', status: 'unchanged', reason: 'no_changes', lines: [] },
    { id: third, version: 5, pickingName: 'MTO/OUT/003', status: 'blocked', reason: 'source_review', lines: [] }],
  };
}

async function chooseService(document: Document) {
  const select = document.querySelector('select[data-combobox-native]');
  assert.ok(select instanceof HTMLSelectElement);
  await act(async () => { select.value = 'installation_only'; select.dispatchEvent(new Event('change', { bubbles: true })); });
}

void test('bulk preview exposes protected lines and only applies eligible checked Pickings; an uncertain result retries the same command', async () => {
  const api = new ApiFixture();
  const page = await domHarness(api);
  const selected: string[][] = [];
  let refreshed = 0;
  try {
    const { InboxBulkServices } = await import('../src/components/inbox-bulk-services');
    await page.render(createElement(InboxBulkServices, {
      selectedIds: [first, second, third], onSelectionChange: (ids) => { selected.push(ids); }, filterQuery: 'city=Roma', total: 3, disabled: false,
      onApplied: () => { refreshed += 1; },
    }));
    const document = page.dom.window.document;
    assert.equal(api.calls.length, 0);
    await click(button(document, 'Default service'));
    await chooseService(document);
    const response = api.defer(previewPath, 'POST');
    await click(button(document, 'Preview changes'));
    assert.deepEqual(api.calls[0]?.body, { service: 'installation_only', deliveryIds: [first, second, third] });
    await act(async () => { response.reply(previewFixture()); });
    assert.match(document.body.textContent ?? '', /1 eligible · 2 unchanged or skipped/);
    assert.match(document.body.textContent ?? '', /Product override kept/);
    assert.match(document.body.textContent ?? '', /Configured quantities kept/);
    const eligible = document.querySelector('input[aria-label="Apply to MTO/OUT/001"]');
    const blocked = document.querySelector('input[aria-label="Apply to MTO/OUT/003"]');
    assert.ok(eligible instanceof HTMLInputElement && blocked instanceof HTMLInputElement);
    assert.equal(blocked.disabled, true);
    await act(async () => { eligible.click(); });
    assert.equal(button(document, 'Apply to 0 Pickings').disabled, true);
    await act(async () => { eligible.click(); });
    const failure = api.defer(applyPath, 'POST');
    await click(button(document, 'Apply to 1 Pickings'));
    await act(async () => { failure.reply({ message: 'Temporary failure' }, 503); });
    const initial = api.calls.find(({ pathname }) => pathname === applyPath);
    assert.ok(initial && typeof initial.body === 'object' && initial.body !== null && 'requestId' in initial.body);
    assert.equal(typeof initial.body.requestId, 'string');
    assert.deepEqual('deliveries' in initial.body ? initial.body.deliveries : null, [{ id: first, version: 3 }]);
    // Refreshing the list must not erase the retry identity of an uncertain write.
    await page.render(createElement(InboxBulkServices, {
      selectedIds: [first, second, third], onSelectionChange: (ids) => { selected.push(ids); }, filterQuery: 'city=Roma', total: 3, disabled: true,
      onApplied: () => { refreshed += 1; },
    }));
    await page.render(createElement(InboxBulkServices, {
      selectedIds: [first, second, third], onSelectionChange: (ids) => { selected.push(ids); }, filterQuery: 'city=Roma', total: 3, disabled: false,
      onApplied: () => { refreshed += 1; },
    }));
    const success = api.defer(applyPath, 'POST');
    await click(button(document, 'Retry the same update'));
    assert.deepEqual(api.calls.filter(({ pathname }) => pathname === applyPath)[1]?.body, initial.body);
    await act(async () => { success.reply({ updatedIds: [first] }); });
    assert.equal(refreshed, 1);
    assert.deepEqual(selected, [[]]);
    assert.match(document.body.textContent ?? '', /Default service updated for 1 Pickings/);
  } finally { await page.close(); }
});

void test('selection changes and stale-version conflicts require a new server preview before applying', async () => {
  const api = new ApiFixture();
  const page = await domHarness(api);
  try {
    const { InboxBulkServices } = await import('../src/components/inbox-bulk-services');
    const props = { selectedIds: [first, second, third], onSelectionChange: () => undefined, filterQuery: '', total: 3, disabled: false, onApplied: () => undefined };
    await page.render(createElement(InboxBulkServices, props));
    const document = page.dom.window.document;
    await click(button(document, 'Default service')); await chooseService(document);
    const response = api.defer(previewPath, 'POST');
    await click(button(document, 'Preview changes'));
    await act(async () => { response.reply(previewFixture()); });
    await page.render(createElement(InboxBulkServices, { ...props, selectedIds: [first] }));
    assert.equal(button(document, 'Apply to 1 Pickings').disabled, true);
    assert.match(document.body.textContent ?? '', /selection or saved data changed/);
    const updated = api.defer(previewPath, 'POST');
    await click(button(document, 'Preview changes'));
    await act(async () => { updated.reply({ service: 'installation_only', items: [previewFixture().items[0]] }); });
    const conflict = api.defer(applyPath, 'POST');
    await click(button(document, 'Apply to 1 Pickings'));
    await act(async () => { conflict.reply({ code: 'VERSION_CONFLICT', message: 'Delivery changed' }, 409); });
    assert.equal(button(document, 'Apply to 1 Pickings').disabled, true);
    assert.equal(api.calls.filter(({ pathname }) => pathname === applyPath).length, 1);
    assert.equal(button(document, 'Preview changes').disabled, false);
  } finally { await page.close(); }
});

void test('select all is explicit, uses filter context, replaces IDs and ignores an obsolete response', async () => {
  const api = new ApiFixture();
  const page = await domHarness(api);
  const selections: string[][] = [];
  try {
    const { InboxBulkServices } = await import('../src/components/inbox-bulk-services');
    const props = { selectedIds: [first], onSelectionChange: (ids: string[]) => { selections.push(ids); }, filterQuery: 'city=Roma', total: 12, disabled: false, onApplied: () => undefined };
    await page.render(createElement(InboxBulkServices, props));
    assert.equal(api.calls.length, 0);
    const all = api.defer(selectionPath);
    await click(button(page.dom.window.document, 'Select all 12 matching Pickings'));
    assert.equal(api.calls[0]?.search, '?city=Roma');
    await act(async () => { all.reply({ deliveryIds: [second, third], total: 2, limit: 1000 }); });
    assert.deepEqual(selections, [[second, third]]);
    const old = api.defer(selectionPath);
    await click(button(page.dom.window.document, 'Select all 12 matching Pickings'));
    await page.render(createElement(InboxBulkServices, { ...props, filterQuery: 'city=Milano' }));
    await act(async () => { old.reply({ deliveryIds: [first], total: 1, limit: 1000 }); });
    assert.deepEqual(selections, [[second, third]]);
    const broad = api.defer(selectionPath);
    await click(button(page.dom.window.document, 'Select all 12 matching Pickings'));
    await act(async () => { broad.reply({ deliveryIds: [], total: 1001, limit: 1000 }); });
    assert.match(page.dom.window.document.body.textContent ?? '', /Narrow the filters/);
    assert.deepEqual(selections, [[second, third]]);

    const pending = api.defer(selectionPath);
    await click(button(page.dom.window.document, 'Select all 12 matching Pickings'));
    await page.render(createElement(InboxBulkServices, { ...props, filterQuery: 'city=Milano', selectedIds: [first, third] }));
    await act(async () => { pending.reply({ deliveryIds: [first, second], total: 2, limit: 1000 }); });
    assert.deepEqual(selections, [[second, third]], 'The delayed response must not replace a newer row selection');
  } finally { await page.close(); }
});

void test('all matching and page-only selection are distinct and page-only selection enables a route again', async () => {
  const api = new ApiFixture();
  const page = await domHarness(api);
  const changed: string[][] = [];
  try {
    const { InboxBulkServices } = await import('../src/components/inbox-bulk-services');
    const ids = Array.from({ length: 31 }, (_, index) => `72000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`);
    const pageIds = ids.slice(10, 20);
    const props = { selectedIds: [], filterQuery: '', total: ids.length, pageIds, disabled: false,
      onSelectionChange: (selection: string[]) => { changed.push(selection); }, onApplied: () => undefined, onOpenRoute: () => undefined };
    const document = page.dom.window.document;
    await page.render(createElement(InboxBulkServices, props));
    const matching = api.defer(selectionPath);
    await click(button(document, 'Select all 31 matching Pickings'));
    await act(async () => { matching.reply({ deliveryIds: ids, total: ids.length, limit: 1000 }); });
    const selectedIds = changed.at(-1);
    assert.deepEqual(selectedIds, ids);
    assert.ok(selectedIds);
    await page.render(createElement(InboxBulkServices, { ...props, selectedIds }));
    assert.equal(button(document, 'All 31 matching Pickings selected').disabled, true);
    assert.equal(button(document, 'Add to route').disabled, true);
    assert.equal(button(document, 'Default service').disabled, false);

    await click(button(document, 'Select only this page (10)'));
    const pageSelection = changed.at(-1);
    assert.deepEqual(pageSelection, pageIds);
    assert.ok(pageSelection);
    await page.render(createElement(InboxBulkServices, { ...props, selectedIds: pageSelection }));
    assert.equal(button(document, 'This page selected (10)').disabled, true);
    assert.equal(button(document, 'Add to route').disabled, false);
    assert.equal(api.calls.length, 1, 'Selecting just this page reads the loaded row identities');

    await page.render(createElement(InboxBulkServices, { ...props, total: 1001, selectedIds: pageSelection }));
    assert.equal(button(document, 'Select all 1001 matching Pickings').disabled, true);
    assert.match(document.body.textContent ?? '', /Narrow the filters/);
  } finally { await page.close(); }
});

void test('page selection retains earlier pages without intercepting delivery links and stays translated', async () => {
  const page = await domHarness(new ApiFixture());
  try {
    const { DeliveryListTable } = await import('../src/components/delivery-list-table');
    const source = listFixture().items[0]; assert.ok(source);
    const firstItem = { ...source, id: first, source: { ...source.source, pickingName: 'PICK/ONE' } };
    const secondItem = { ...source, id: second, source: { ...source.source, pickingName: 'PICK/TWO' } };
    let ids: string[] = [];
    const onChange = (next: string[]) => { ids = next; };
    const props = { items: [firstItem], selected: null, onOpen: () => undefined, bulkSelection: { ids, onChange, disabled: false } };
    await page.render(createElement(DeliveryListTable, props));
    const document = page.dom.window.document;
    const selectPage = document.querySelector('input[aria-label="Select all Pickings on this page"]'); assert.ok(selectPage instanceof HTMLInputElement);
    await act(async () => { selectPage.click(); });
    assert.deepEqual(ids, [first]);
    await page.render(createElement(DeliveryListTable, { ...props, items: [secondItem], bulkSelection: { ids, onChange, disabled: false } }));
    const nextPage = document.querySelector('input[aria-label="Select all Pickings on this page"]'); assert.ok(nextPage instanceof HTMLInputElement);
    await act(async () => { nextPage.click(); });
    assert.deepEqual(ids, [first, second]);
    assert.match(document.querySelector('a.reference')?.getAttribute('href') ?? '', /delivery=/);
    for (const locale of ['it', 'ru', 'uz', 'en'] as const) {
      await page.render(createElement(DeliveryListTable, { ...props, bulkSelection: { ids, onChange, disabled: false } }), locale);
      assert.doesNotMatch(document.body.textContent ?? '', /bulkServices\./);
    }
  } finally { await page.close(); }
});

void test('large reviews render only ten Picking groups and broad-preview errors retain selection', async () => {
  const api = new ApiFixture();
  const page = await domHarness(api);
  try {
    const { InboxBulkServices } = await import('../src/components/inbox-bulk-services');
    const row = previewFixture().items[0]; assert.ok(row);
    const items = Array.from({ length: 25 }, (_, index) => ({ ...row, id: `71000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`, pickingName: `PICK/${index + 1}` }));
    const selectedIds = items.map(({ id }) => id);
    let changes = 0;
    await page.render(createElement(InboxBulkServices, { selectedIds, onSelectionChange: () => { changes += 1; }, filterQuery: '', total: 25, disabled: false, onApplied: () => undefined }));
    const document = page.dom.window.document;
    await click(button(document, 'Default service')); await chooseService(document);
    const broad = api.defer(previewPath, 'POST');
    await click(button(document, 'Preview changes'));
    await act(async () => { broad.reply({ code: 'BULK_SERVICE_SELECTION_TOO_LARGE', message: 'Too many lines' }, 400); });
    assert.match(document.body.textContent ?? '', /choose fewer Pickings/);
    assert.equal(changes, 0);
    const preview = api.defer(previewPath, 'POST');
    await click(button(document, 'Preview changes'));
    await act(async () => { preview.reply({ service: 'installation_only', items }); });
    assert.equal(document.querySelectorAll('details').length, 10);
    await click(button(document, 'Next preview page'));
    assert.equal(document.querySelectorAll('details').length, 10);
    assert.match(document.body.textContent ?? '', /Preview page 2 of 3/);
    assert.equal(api.calls.filter(({ method }) => method === 'POST').length, 2);
    await waitFor(() => button(document, 'Apply to 25 Pickings').disabled === false, 'eligible preview');
  } finally { await page.close(); }
});

void test('HTTP schemas reject duplicate or oversized selections and apply payload never includes blocked rows', () => {
  assert.equal(bulkServicePreviewSchema.safeParse({ ...previewFixture(), items: [previewFixture().items[0], previewFixture().items[0]] }).success, false);
  assert.equal(bulkServiceSelectionSchema.safeParse({ deliveryIds: [first], total: 1001, limit: 1000 }).success, false);
  assert.deepEqual(bulkServiceApplyPayload(previewFixture(), [first, second, third]), { service: 'installation_only', deliveries: [{ id: first, version: 3 }] });
});
