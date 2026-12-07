import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import { deliveryListSchema, deliveryPlanningSchema, views, type DeliveryList } from '../src/lib/contracts';
import { ApiFixture, click, domHarness, listFixture, user, waitFor } from './refresh-fixtures';

const firstVisitId = '60000000-0000-4000-8000-000000000001';
const secondVisitId = '60000000-0000-4000-8000-000000000002';
const crewId = '60000000-0000-4000-8000-000000000003';
const otherCrewId = '60000000-0000-4000-8000-000000000004';

function planning(input: Partial<ReturnType<typeof deliveryPlanningSchema.parse>> = {}) {
  return deliveryPlanningSchema.parse({
    status: 'inbox', activeVisits: [],
    remainingWorkEstimate: { minutes: 30, basis: 'proportional_remaining_operations', sourceMinutes: 120 },
    ...input,
  });
}

function rowFixture(summary: ReturnType<typeof planning> | undefined = planning()): DeliveryList['items'][number] {
  const base = listFixture('DEMO/TABLE/01');
  const delivery = base.items[0];
  assert.ok(delivery);
  const data = deliveryListSchema.parse({ ...base, items: [{
    ...delivery,
    source: { ...delivery.source, estimatedMinutes: 120,
      salesOrders: [{ id: 1, name: 'SO/ONE' }, { id: 2, name: 'SO/TWO' }],
      items: delivery.source.items.map((item) => ({ ...item, saleOrderId: 1 })),
      customer: { ...delivery.source.customer, name: 'Synthetic customer', address: 'Via sintetica 12', city: 'Catania' },
    },
    geography: { city: 'Catania', province: 'CT', postalCode: '00100', source: 'synthetic_fixture' },
    servicePlan: { defaultService: 'installation_only', overrides: [] },
    planning: summary,
  }] });
  const item = data.items[0];
  assert.ok(item);
  return item;
}

function tableRow(document: Document, index = 0) {
  assert.ok(document.defaultView);
  const row = document.querySelectorAll('tbody tr')[index];
  assert.ok(row instanceof document.defaultView.HTMLTableRowElement);
  return row;
}

function cell(document: Document, heading: string, rowIndex = 0) {
  const index = Array.from(document.querySelectorAll('thead th')).findIndex((header) => header.textContent === heading);
  assert.notEqual(index, -1, `Missing table heading: ${heading}`);
  const value = tableRow(document, rowIndex).cells[index];
  assert.ok(value);
  return value;
}

void test('delivery list shows required planning fields and remaining estimate without treating historical teams or dates as current', async () => {
  const api = new ApiFixture();
  const page = await domHarness(api);
  try {
    const { DeliveryListTable } = await import('../src/components/delivery-list-table');
    const item = rowFixture(planning({ status: 'partially_completed' }));
    item.appointments = ['completed', 'cancelled', 'failed'].map((status, index) => ({
      id: `70000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      startsAt: '2026-10-01T07:00:00Z', endsAt: '2026-10-01T08:00:00Z',
      status: status === 'completed' ? 'completed' : status === 'cancelled' ? 'cancelled' : 'failed',
      cancellationReason: null, returnRequestId: null, results: [],
      assignments: [{ id: firstVisitId, crewId, crewName: 'Historical crew only', people: [], tasks: [] }],
    }));
    const opened: string[] = [];
    await page.render(createElement(DeliveryListTable, { items: [item], selected: null, onOpen: (id) => { opened.push(id); } }));
    const document = page.dom.window.document;
    assert.match(cell(document, 'Delivery / sales orders').textContent ?? '', /DEMO\/TABLE\/01.*SO\/ONE, SO\/TWO/);
    assert.match(cell(document, 'Customer & destination').textContent ?? '', /Synthetic customer.*Via sintetica 12.*Catania, CT, 00100, IT/);
    assert.match(cell(document, 'Customer & destination').textContent ?? '', /Product services\s*Installation only$/);
    assert.equal(cell(document, 'Delivery status').textContent, 'Delivery statuspartially completedAssigned teamsNot assigned');
    assert.equal(cell(document, 'Scheduled visit').textContent, 'Scheduled visitNot scheduled');
    assert.match(cell(document, 'Remaining work').textContent ?? '', /≈ 30 min.*Provisional proportional estimate.*Original source estimate: 120 min/);
    assert.match(cell(document, 'Source').textContent ?? '', /Imported.*Odoo/);
    assert.doesNotMatch(tableRow(document).textContent ?? '', /Historical crew only|01 Oct|2026-10-01/);
    assert.match(document.body.textContent ?? '', /excludes travel/);
    const reference = document.querySelector('a.reference');
    const openIcon = document.querySelector('a[aria-label="Open DEMO/TABLE/01"]');
    assert.ok(reference instanceof page.dom.window.HTMLAnchorElement && openIcon instanceof page.dom.window.HTMLAnchorElement);
    assert.equal(new URL(reference.href).searchParams.get('delivery'), item.id);
    assert.equal(new URL(reference.href).searchParams.get('detailTab'), 'overview');
    await act(async () => { reference.click(); openIcon.click(); });
    assert.deepEqual(opened, [item.id, item.id]);
    assert.deepEqual(api.calls, []);
  } finally { await page.close(); }
});

void test('the Inbox Plan visit link opens the booking page and back restores the mounted list, focus and scroll', async () => {
  const api = new ApiFixture();
  const item = rowFixture();
  api.list = { ...listFixture(), items: [item] };
  api.detail = { ...api.detail, delivery: item };
  const page = await domHarness(api);
  const win = page.dom.window;
  let scrolledY = 300;
  Object.defineProperty(win, 'scrollY', { get: () => scrolledY });
  win.scrollTo = (left?: number | ScrollToOptions, top?: number) => {
    scrolledY = (typeof left === 'object' ? left.top : top) ?? 0;
  };
  try {
    const { Backoffice } = await import('../src/components/backoffice');
    await page.render(createElement(Backoffice));
    const document = win.document;
    const plan = document.querySelector('a[aria-label="Plan visit for DEMO/TABLE/01"]');
    assert.ok(plan instanceof win.HTMLAnchorElement);
    const table = plan.closest('table');
    const tableScroll = plan.closest('.table-wrap');
    assert.ok(table && tableScroll);
    tableScroll.scrollLeft = 220;
    plan.focus();
    await act(async () => { plan.click(); });
    await waitFor(() => document.querySelector('#delivery-plan-form form') !== null, 'standalone booking form');
    assert.equal(new URL(win.location.href).searchParams.get('plan'), '1');
    assert.equal(new URL(win.location.href).searchParams.get('detailTab'), 'visits');
    assert.equal(scrolledY, 0);
    assert.ok(table.closest('[hidden]'));

    const back = Array.from(document.querySelectorAll('button')).find((entry) => entry.textContent?.includes('Back to Inbox to plan'));
    assert.ok(back instanceof win.HTMLButtonElement);
    await click(back);
    await waitFor(() => win.location.search === '' && table.closest('[hidden]') === null, 'return to the mounted Inbox');
    assert.equal(document.querySelector('table'), table);
    assert.equal(tableScroll.scrollLeft, 220);
    assert.equal(scrolledY, 300);
    assert.equal(document.activeElement, plan);
  } finally { await page.close(); }
});

void test('Inbox explains source review and open issues and links to the action that resolves each blocker', async () => {
  const page = await domHarness(new ApiFixture());
  try {
    const { DeliveryListTable } = await import('../src/components/delivery-list-table');
    const source = rowFixture();
    source.sourceReview = true;
    const issueId = '60000000-0000-4000-8000-000000000005';
    const blocked = rowFixture();
    blocked.id = '60000000-0000-4000-8000-000000000006';
    blocked.source.pickingName = 'DEMO/TABLE/02';
    blocked.issues = [{
      id: issueId, type: 'damage', description: 'Synthetic damage report',
      itemIds: [], photoIds: [], notes: null, status: 'open', createdAt: '2026-11-09T09:00:00Z',
      authorId: user.id, authorName: user.name, source: 'operator', resolution: null, resolvedAt: null, resolvedBy: null,
    }];
    await page.render(createElement(DeliveryListTable, {
      items: [source, blocked], selected: null, onOpen: () => undefined, onPlan: () => undefined,
    }));
    const document = page.dom.window.document;
    const sourceRow = tableRow(document);
    const issueRow = tableRow(document, 1);
    assert.ok(sourceRow.textContent?.includes('Review the source data before planning a visit.'));
    assert.ok(issueRow.textContent?.includes('Review the open issue before planning this delivery.'));
    assert.equal(sourceRow.querySelector('a[aria-label="Plan visit for DEMO/TABLE/01"]'), null);
    assert.equal(issueRow.querySelector('a[aria-label="Plan visit for DEMO/TABLE/02"]'), null);

    const reviewSource = [...sourceRow.querySelectorAll('a')].find((link) => link.textContent === 'Review source');
    const reviewIssue = [...issueRow.querySelectorAll('a')].find((link) => link.textContent === 'Review issue');
    assert.ok(reviewSource && reviewIssue);
    const sourceQuery = new URL(reviewSource.href).searchParams;
    assert.equal(sourceQuery.get('delivery'), source.id);
    assert.equal(sourceQuery.get('detailTab'), 'overview');
    const issueQuery = new URL(reviewIssue.href).searchParams;
    assert.equal(issueQuery.get('delivery'), blocked.id);
    assert.equal(issueQuery.get('detailTab'), 'issues');
    assert.equal(issueQuery.get('issue'), issueId);
  } finally { await page.close(); }
});

void test('Inbox shows product services and a second line only for a differing known default', async () => {
  const page = await domHarness(new ApiFixture());
  try {
    const { DeliveryListTable } = await import('../src/components/delivery-list-table');
    const override = rowFixture();
    const [product] = override.source.items;
    assert.ok(product);
    const overrides = [{ sourceLineId: product.sourceLineId, service: 'delivery_only' as const }];
    override.servicePlan = { defaultService: 'installation_only', overrides };
    const mixed = { ...override, id: firstVisitId, source: {
      ...override.source, items: [product, { ...product, sourceLineId: product.sourceLineId + 1 }],
    } };
    const unknownDefault = { ...override, id: secondVisitId, servicePlan: { defaultService: null, overrides } };
    const props = { items: [override, mixed, unknownDefault], selected: null, onOpen: () => undefined };
    await page.render(createElement(DeliveryListTable, { ...props, view: 'inbox' }));
    const document = page.dom.window.document;
    assert.match(cell(document, 'Customer & destination', 0).textContent ?? '',
      /Product services\s*Delivery only\s*Default service\s*·\s*Installation only$/);
    assert.match(cell(document, 'Customer & destination', 1).textContent ?? '',
      /Product services\s*Mixed services\s*Default service\s*·\s*Installation only$/);
    assert.match(cell(document, 'Customer & destination', 2).textContent ?? '', /Product services\s*Delivery only$/);

    await page.render(createElement(DeliveryListTable, { ...props, view: 'planned' }));
    assert.match(cell(document, 'Customer & destination', 0).textContent ?? '', /Service\s*Delivery only$/);
  } finally { await page.close(); }
});

void test('In progress exposes every visit date and team while refresh preserves the row and disclosure', async () => {
  const page = await domHarness(new ApiFixture());
  try {
    const { DeliveryListTable } = await import('../src/components/delivery-list-table');
    const item = rowFixture(planning({ status: 'in_progress', activeVisits: [
      { id: firstVisitId, status: 'in_progress', startsAt: '2026-11-09T08:00:00Z', endsAt: '2026-11-09T10:00:00Z', crews: [{ id: crewId, name: 'Catania Uno' }] },
      { id: secondVisitId, status: 'booked', startsAt: '2026-11-11T13:00:00Z', endsAt: '2026-11-11T15:00:00Z', crews: [{ id: crewId, name: 'Catania Uno' }, { id: otherCrewId, name: 'Assembly Studio' }] },
    ] }));
    const onOpen = () => undefined;
    await page.render(createElement(DeliveryListTable, { items: [item], selected: item.id, onOpen, view: 'in_progress' }));
    const document = page.dom.window.document;
    const row = tableRow(document);
    assert.equal(row.className, 'row-selected');
    assert.deepEqual(Array.from(cell(document, 'Delivery status').querySelectorAll('li'), (entry) => entry.textContent), ['Catania Uno', 'Assembly Studio']);
    const scheduled = cell(document, 'Scheduled visit');
    assert.match(scheduled.textContent ?? '', /2 active visits/);
    assert.match(scheduled.textContent ?? '', /09 Nov 2026, 09:00 UTC\+01:00/);
    assert.equal(scheduled.querySelector('time')?.dateTime, '2026-11-09T08:00:00Z');
    const details = scheduled.querySelector('details');
    const tableWrap = document.querySelector('.delivery-table-wrap');
    assert.ok(details && tableWrap);
    details.open = true;
    assert.deepEqual(Array.from(details.querySelectorAll('time'), (time) => time.dateTime), ['2026-11-09T08:00:00Z', '2026-11-09T10:00:00Z', '2026-11-11T13:00:00Z', '2026-11-11T15:00:00Z']);
    const updated = rowFixture(planning({ ...item.planning, remainingWorkEstimate: { minutes: 15, basis: 'proportional_remaining_operations', sourceMinutes: 120 } }));
    await page.render(createElement(DeliveryListTable, { items: [updated], selected: item.id, onOpen, view: 'in_progress' }));
    assert.equal(tableRow(document), row);
    assert.equal(cell(document, 'Scheduled visit').querySelector('details'), details);
    assert.equal(details.open, true);
    assert.equal(document.querySelector('.delivery-table-wrap'), tableWrap);
    assert.match(cell(document, 'Remaining work').textContent ?? '', /≈ 15 min/);
  } finally { await page.close(); }
});

void test('every delivery view uses responsive rows with matching labels and selection only in Inbox', async () => {
  const page = await domHarness(new ApiFixture());
  try {
    const { DeliveryListTable } = await import('../src/components/delivery-list-table');
    const item = rowFixture();
    item.completedAt = '2026-11-09T10:00:00Z';
    const bulkSelection = { ids: [], disabled: false, onChange: () => undefined };
    const document = page.dom.window.document;

    for (const { id: view } of views) {
      await page.render(createElement(DeliveryListTable, { items: [item], selected: null, onOpen: () => undefined, view, bulkSelection }));
      const table = document.querySelector('.delivery-table-wrap > table');
      assert.equal(table?.className, 'delivery-table', view);
      assert.equal(table?.querySelectorAll('input[type="checkbox"]').length, view === 'inbox' ? 2 : 0, view);
      const heading = view === 'completed' ? 'Completion date' : 'Scheduled visit';
      assert.equal(cell(document, heading).querySelector('.delivery-table-cell-label')?.textContent, heading, view);
      assert.equal(cell(document, 'Delivery status').querySelector('.delivery-table-cell-label')?.getAttribute('aria-hidden'), 'true', view);
    }
    assert.equal(cell(document, 'Completion date').querySelector('time')?.dateTime, item.completedAt);
  } finally { await page.close(); }
});

void test('zero remaining work, unknown estimates and older responses without planning remain distinct', async () => {
  const page = await domHarness(new ApiFixture());
  try {
    const { DeliveryListTable } = await import('../src/components/delivery-list-table');
    const zero = rowFixture(planning({ status: 'awaiting_closure', remainingWorkEstimate: { minutes: 0, basis: 'no_remaining_work', sourceMinutes: 120 } }));
    const unknown = rowFixture(planning({ remainingWorkEstimate: { minutes: null, basis: 'unknown', sourceMinutes: 120 } }));
    unknown.id = otherCrewId;
    const legacy = rowFixture();
    legacy.id = secondVisitId;
    delete legacy.planning;
    await page.render(createElement(DeliveryListTable, { items: [zero, unknown, legacy], selected: null, onOpen: () => undefined }));
    const document = page.dom.window.document;
    assert.match(cell(document, 'Remaining work', 0).textContent ?? '', /^Remaining work0 minNo remaining quantities/);
    assert.doesNotMatch(cell(document, 'Remaining work', 0).textContent ?? '', /≈|Provisional/);
    assert.match(cell(document, 'Delivery status', 0).textContent ?? '', /Awaiting closure/);
    assert.match(cell(document, 'Remaining work', 1).textContent ?? '', /^Remaining workEstimate unavailable.*Original source estimate: 120 min/);
    assert.equal(cell(document, 'Delivery status', 2).textContent, 'Delivery statusPlanning data unavailableAssigned teamsPlanning data unavailable');
    assert.equal(cell(document, 'Scheduled visit', 2).textContent, 'Scheduled visitPlanning data unavailable');
    assert.equal(cell(document, 'Remaining work', 2).textContent, 'Remaining workEstimate unavailable');
  } finally { await page.close(); }
});

void test('planning columns and empty states are translated without remounting the delivery row', async () => {
  const page = await domHarness(new ApiFixture());
  try {
    const { DeliveryListTable } = await import('../src/components/delivery-list-table');
    const view = createElement(DeliveryListTable, { items: [rowFixture()], selected: null, onOpen: () => undefined });
    await page.render(view);
    const document = page.dom.window.document;
    const row = tableRow(document);
    for (const [locale, status, teams, empty, scheduled] of [
      ['it', 'Stato consegna', 'Squadre assegnate', 'Non assegnata', 'Non pianificata'],
      ['ru', 'Статус доставки', 'Назначенные бригады', 'Не назначены', 'Не запланирован'],
      ['uz', 'Yetkazib berish holati', 'Tayinlangan brigadalar', 'Tayinlanmagan', 'Rejalashtirilmagan'],
      ['en', 'Delivery status', 'Assigned teams', 'Not assigned', 'Not scheduled'],
    ] as const) {
      await page.render(view, locale);
      assert.equal(tableRow(document), row);
      assert.ok(cell(document, status).textContent);
      assert.ok(cell(document, status).textContent?.includes(`${teams}${empty}`));
      assert.ok(row.textContent?.includes(scheduled));
      assert.doesNotMatch(document.body.textContent ?? '', /deliveryList\./);
    }
  } finally { await page.close(); }
});
