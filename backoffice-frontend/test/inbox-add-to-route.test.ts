import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import { inboxRouteSelectionInput, inboxRouteSelectionResponse } from '../src/lib/inbox-route-selection';
import { MAX_ROUTE_STOPS, routeJobSchema, type RouteJob } from '../src/lib/route-drafts';
import { ApiFixture, button, click, domHarness, listFixture, waitFor } from './refresh-fixtures';

const first = '71000000-0000-4000-8000-000000000001';
const blocked = '71000000-0000-4000-8000-000000000002';
const last = '71000000-0000-4000-8000-000000000003';
const selectionPath = '/routes/jobs/selection';

const prepared = routeJobSchema.parse({
  deliveryId: first, pickingName: 'DEMO/FIRST', customerName: 'Demo customer', orderNames: ['SO/1'],
  address: 'Demo street', city: 'Messina', point: { latitude: 38.19, longitude: 15.55 },
  distanceKm: null, suggestedWorkMinutes: 45, planningStatus: 'unplanned',
  remaining: [{ sourceLineId: 1, orderName: 'SO/1', productName: 'Chair', uom: 'unit', deliveryMilli: 1000, installationMilli: 0, collectionMilli: 0 }],
});
const unknownLocation: RouteJob = { ...prepared, deliveryId: last, pickingName: 'DEMO/LAST', point: null, suggestedWorkMinutes: null };

const ready = (job: RouteJob) => ({ deliveryId: job.deliveryId, pickingName: job.pickingName, status: 'ready', job });
const unavailable = { deliveryId: blocked, pickingName: 'DEMO/BLOCKED', status: 'service_required', job: null };

void test('Inbox route review sends the exact selected IDs and hands off only available Pickings in order', async () => {
  const api = new ApiFixture();
  const page = await domHarness(api);
  const opened: string[][] = [];
  try {
    const { InboxAddToRoute } = await import('../src/components/inbox-add-to-route');
    await page.render(createElement(InboxAddToRoute, {
      selectedIds: [first, blocked, last], disabled: false, onOpenRoute: (jobs) => opened.push(jobs.map(({ deliveryId }) => deliveryId)),
    }));
    const doc = page.dom.window.document;
    const lookup = api.defer(selectionPath, 'POST');
    await click(button(doc, 'Add to route'));
    await waitFor(() => api.calls.some(({ pathname }) => pathname === selectionPath), 'the route selection preview request');
    assert.deepEqual(api.calls[0]?.body, { deliveryIds: [first, blocked, last] });
    assert.equal(button(doc, 'Open route draft').disabled, true);
    assert.deepEqual(opened, []);
    await act(async () => lookup.reply({ items: [ready(prepared), unavailable, ready(unknownLocation)] }));
    const review = doc.querySelector('[role=dialog]');
    assert.ok(review);
    assert.match(review.textContent ?? '', /2 ready · 1 skipped/);
    assert.match(review.textContent ?? '', /DEMO\/BLOCKEDSet the product services first/);
    assert.match(review.textContent ?? '', /Map location needed to calculate travel/);
    assert.match(review.textContent ?? '', /Work duration estimate needed/);
    await click(button(doc, 'Open route draft'));
    assert.deepEqual(opened, [[first, last]]);
    assert.equal(api.calls.length, 1, 'Opening the editor sends only the read-only review request');
  } finally { await page.close(); }
});

void test('changing Inbox selection drops late review responses and skips are never handed off', async () => {
  const api = new ApiFixture();
  const page = await domHarness(api);
  const opened: string[][] = [];
  try {
    const { InboxAddToRoute } = await import('../src/components/inbox-add-to-route');
    const onOpenRoute = (jobs: RouteJob[]) => opened.push(jobs.map(({ deliveryId }) => deliveryId));
    await page.render(createElement(InboxAddToRoute, { selectedIds: [first], disabled: false, onOpenRoute }));
    const doc = page.dom.window.document;
    const firstLookup = api.defer(selectionPath, 'POST');
    await click(button(doc, 'Add to route'));
    await waitFor(() => api.calls.length === 1, 'the first selection request');
    const newLookup = api.defer(selectionPath, 'POST');
    await page.render(createElement(InboxAddToRoute, { selectedIds: [blocked], disabled: false, onOpenRoute }));
    await waitFor(() => api.calls.length === 2, 'the updated selection request');
    await act(async () => newLookup.reply({ items: [unavailable] }));
    await act(async () => firstLookup.reply({ items: [ready(prepared)] }));
    assert.equal(button(doc, 'Open route draft').disabled, true);
    assert.doesNotMatch(doc.querySelector('[role=dialog]')?.textContent ?? '', /DEMO\/FIRST/);
    assert.deepEqual(opened, []);
  } finally { await page.close(); }
});

void test('Back to Inbox restores selection and the new route does not load a previously selected saved draft', async () => {
  const api = new ApiFixture();
  const fixture = listFixture(prepared.pickingName);
  const item = fixture.items[0];
  assert.ok(item);
  api.list = { ...fixture, items: [{ ...item, id: first }] };
  const savedId = '79900000-0000-4000-8000-000000000001';
  const page = await domHarness(api);
  try {
    const { Backoffice } = await import('../src/components/backoffice');
    type BackofficeProps = NonNullable<Parameters<typeof Backoffice>[0]>;
    await page.render(createElement<BackofficeProps>(Backoffice, { initialRouteDraftId: savedId }));
    const doc = page.dom.window.document;
    const selection = () => doc.querySelector<HTMLInputElement>(`input[aria-label="Select ${prepared.pickingName}"]`);
    await waitFor(() => selection() !== null, 'the Picking in the Inbox');
    const checkbox = selection();
    assert.ok(checkbox);
    await act(async () => checkbox.click());
    const lookup = api.defer(selectionPath, 'POST');
    await click(button(doc, 'Add to route'));
    await act(async () => lookup.reply({ items: [ready(prepared)] }));
    await click(button(doc, 'Open route draft'));
    await waitFor(() => api.calls.some(({ pathname }) => pathname === '/routes'), 'the new route editor');
    assert.equal(new URLSearchParams(page.dom.window.location.search).get('section'), 'routes');
    assert.equal(new URLSearchParams(page.dom.window.location.search).has('routeDraft'), false);
    assert.equal(api.calls.some(({ pathname }) => pathname === `/routes/${savedId}`), false);
    await click(button(doc, 'Back to Inbox'));
    assert.equal(selection()?.checked, true);
    assert.equal(new URLSearchParams(page.dom.window.location.search).get('section'), 'deliveries');
  } finally {
    page.dom.window.history.replaceState(null, '', '/');
    await page.close();
  }
});

void test('Inbox route review rejects oversized, duplicate, reordered, and substituted selections', () => {
  const tooMany = Array.from({ length: MAX_ROUTE_STOPS + 1 }, (_, index) => `71000000-0000-4000-8000-${String(index).padStart(12, '0')}`);
  assert.equal(inboxRouteSelectionInput.safeParse({ deliveryIds: tooMany }).success, false);
  assert.equal(inboxRouteSelectionInput.safeParse({ deliveryIds: [first, first] }).success, false);
  const response = inboxRouteSelectionResponse([first, blocked]);
  assert.equal(response.safeParse({ items: [unavailable, ready(prepared)] }).success, false);
  assert.equal(response.safeParse({ items: [ready(prepared), ready(prepared)] }).success, false);
  assert.equal(response.safeParse({ items: [ready(prepared), { ...unavailable, job: unknownLocation }] }).success, false);
  assert.equal(response.safeParse({ items: [ready(prepared), unavailable] }).success, true);
});
