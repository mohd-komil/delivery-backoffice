import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import type { FitBoundsOptions, LatLngBoundsExpression, Map as LeafletMap } from 'leaflet';
import { nearestRoutePoint, routeDraftInputSchema, routeDraftSchema, routeJobSchema } from '../src/lib/route-drafts';
import { ApiFixture, button, click, domHarness, editInput, waitFor } from './refresh-fixtures';
import { operationsFixture } from './route-operations-fixtures';

const draftId = '50000000-0000-4000-8000-000000000060';
const anchorId = '50000000-0000-4000-8000-000000000061';
const stopId = '50000000-0000-4000-8000-000000000062';
const departure = '2026-11-06T07:00:00.000Z';
const point = { id: 'demo-warehouse', name: 'Synthetic warehouse', latitude: 38, longitude: 15 };

function job(deliveryId: string, name: string) {
  return routeJobSchema.parse({
    deliveryId, pickingName: `DEMO/${name}`, orderNames: [`SO/${name}`], customerName: name, address: `Synthetic Street ${name}`,
    city: 'Messina', point: { latitude: 38, longitude: 15 }, distanceKm: null, suggestedWorkMinutes: 30, planningStatus: 'unplanned',
    remaining: [{ sourceLineId: 23, orderName: `SO/${name}`, productName: 'Synthetic shelf', uom: 'unit', deliveryMilli: 1000, installationMilli: 0, collectionMilli: 0 }],
  });
}

const anchor = job(anchorId, 'Anchor');
const stop = job(stopId, 'Stop');
const saved = routeDraftSchema.parse({
  id: draftId, version: 1, createdAt: departure, updatedAt: departure, name: 'Saved route', departAt: departure, crewId: null, vehicleId: null,
  startPointId: point.id, endPointId: point.id, stops: [{ deliveryId: stopId, workMinutes: 30 }], manualEstimates: [], jobs: [stop],
  planning: { participantIds: [], participantAvailability: [], vehicleAvailability: null, driver: { kind: 'unknown' }, transferBufferMinutes: null },
  pointContexts: [{ pointId: point.id, point, addressKey: null }, { pointId: stopId, point: stop.point, addressKey: null }], warnings: [],
  timeline: {
    departAt: departure, startPointId: point.id, endPointId: point.id, returnDepartAt: departure,
    stops: [{ deliveryId: stopId, fromPointId: point.id, travelStartAt: departure, workMinutes: 30, windowStart: null, windowEnd: null, windowStatus: 'none', eta: departure, workStartAt: departure, workEndAt: departure, waitMinutes: 0, late: false, travelMinutes: 20, travelSource: 'demo' }],
    returnAt: departure, returnTravelMinutes: 10, returnTravelSource: 'demo', travelMinutes: 30, workMinutes: 30, waitingMinutes: 0, totalMinutes: 60,
  },
});

function list(version: number, name: string) {
  return { drafts: [{ id: draftId, version, name, departAt: departure, updatedAt: departure, stopCount: 1 }], points: [point] };
}

function field(scope: ParentNode, label: string): HTMLInputElement | HTMLSelectElement {
  const control = Array.from(scope.querySelectorAll('label')).find((element) => element.firstElementChild?.textContent === label)?.querySelector('input,select');
  assert.ok(control instanceof HTMLInputElement || control instanceof HTMLSelectElement, `Missing field: ${label}`);
  return control;
}

async function openDisclosure(document: Document, title: string) {
  const summary = Array.from(document.querySelectorAll('summary')).find((entry) => entry.textContent?.trim() === title);
  assert.ok(summary, `Missing disclosure: ${title}`);
  if (!summary.closest('details')?.open) await act(async () => { summary.click(); });
  await waitFor(() => summary.closest('details')?.open === true, `open ${title}`);
}

async function openRouteTab(document: Document, title: string) {
  const findTab = () => Array.from(document.querySelectorAll<HTMLButtonElement>('button[role="tab"]'))
    .find((tab) => tab.textContent?.trim() === title);
  await waitFor(() => findTab() !== undefined, `route tab ${title}`);
  const tab = findTab();
  assert.ok(tab);
  if (tab.getAttribute('aria-selected') !== 'true') {
    await act(async () => { tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); });
  }
  assert.equal(tab.getAttribute('aria-selected'), 'true');
}

function stopRow(document: Document, id: string): HTMLElement {
  const row = document.querySelector<HTMLElement>(`[data-route-stop-row="${id}"]`);
  assert.ok(row, `Missing route stop ${id}`);
  return row;
}

async function editStop(document: Document, id: string, customer: string): Promise<HTMLElement> {
  const edit = stopRow(document, id).querySelector<HTMLButtonElement>(`button[aria-label="Edit ${customer}"]`);
  assert.ok(edit, `Missing Edit action for ${customer}`);
  await click(edit);
  const editor = document.querySelector<HTMLElement>(`[data-route-editor-stop="${id}"]`);
  assert.ok(editor && !editor.closest('[hidden]'), 'The chosen stop has a visible details panel');
  return editor;
}

void test('stored public DEMO points retain their label and override old draft pins without becoming confirmed entrances', async () => {
  const api = new ApiFixture();
  const demoLabel = 'DEMO · Public demonstration square';
  const demoJob = { ...stop, addressKey: 'a'.repeat(64), pointSource: 'public_demo', demoLabel, entranceConfirmed: false };
  const draft = { ...saved, stops: [{ deliveryId: stopId, workMinutes: 30, pin: { latitude: 38.25, longitude: 15.25, addressKey: demoJob.addressKey } }], jobs: [demoJob] };
  api.defer('/routes').reply(list(1, saved.name));
  api.defer('/routes/jobs').reply({ jobs: [demoJob], anchorHasCoordinates: null });
  api.defer(`/routes/${draftId}`).reply(draft);
  api.defer('/routes/preview', 'POST').reply(draft);
  const page = await domHarness(api);
  try {
    const { RouteDrafts } = await import('../src/components/route-drafts');
    await page.render(createElement(RouteDrafts, { initialDraftId: draftId }));
    await waitFor(() => api.calls.some(({ pathname }) => pathname === '/routes/preview'), 'DEMO preview');
    const request = api.calls.find(({ pathname }) => pathname === '/routes/preview'); assert.ok(request);
    assert.equal(routeDraftInputSchema.parse(request.body).stops[0]?.pin, undefined, 'A stored DEMO point has the same routing precedence as a stored real entrance');
    const document = page.dom.window.document;
    const editor = await editStop(document, stopId, 'Stop');
    assert.doesNotMatch(editor.textContent ?? '', /Entrance confirmed/);
    assert.equal(Array.from(editor.querySelectorAll('summary')).some((node) => node.textContent === 'Stop location'), false);
    await openRouteTab(document, 'Map and schedule');
    await waitFor(() => page.container.querySelector('[data-route-workspace]')?.textContent?.includes(demoLabel) === true, 'DEMO route disclosure');
  } finally { await page.close(); }
});

async function select(control: HTMLInputElement | HTMLSelectElement, value: string) {
  assert.ok(control instanceof HTMLSelectElement);
  await act(async () => { control.value = value; control.dispatchEvent(new Event('change', { bubbles: true })); });
}

void test('a failed preview preserves edited map pins without promoting earlier point contexts to current', async (context) => {
  const api = new ApiFixture();
  const keyedStop = { ...stop, addressKey: 'a'.repeat(64) };
  const draft = { ...saved, jobs: [keyedStop] };
  api.defer('/routes').reply(list(1, saved.name));
  api.defer('/routes/jobs').reply({ jobs: [keyedStop], anchorHasCoordinates: null });
  api.defer(`/routes/${draftId}`).reply(draft);
  api.defer('/routes/preview', 'POST').reply(draft);
  const page = await domHarness(api);
  const leaflet = await import('leaflet');
  const svg = Object.getOwnPropertyDescriptor(leaflet.Browser, 'svg');
  Object.defineProperty(leaflet.Browser, 'svg', { configurable: true, value: true });
  let activeMap: LeafletMap | undefined;
  const fit = leaflet.Map.prototype.fitBounds;
  context.mock.method(leaflet.Map.prototype, 'fitBounds', function (this: LeafletMap, bounds: LatLngBoundsExpression, options?: FitBoundsOptions) {
    activeMap = this;
    return fit.call(this, bounds, options);
  });
  try {
    const { RouteDrafts } = await import('../src/components/route-drafts');
    await page.render(createElement(RouteDrafts, { initialDraftId: draftId }));
    const document = page.dom.window.document;
    await openRouteTab(document, 'Map and schedule');
    await waitFor(() => !document.body.textContent?.includes('Recalculating') && document.querySelectorAll('.route-canvas-pin').length === 3, 'live route map');
    const editor = await editStop(document, stopId, 'Stop');
    await openDisclosure(document, 'Stop location');
    const failed = api.defer('/routes/preview', 'POST');
    const latitude = field(editor, 'Latitude');
    const longitude = field(editor, 'Longitude');
    assert.ok(latitude instanceof HTMLInputElement && longitude instanceof HTMLInputElement);
    await editInput(latitude, '38.25');
    await editInput(longitude, '15.25');
    await waitFor(() => failed.called, 'edited pin preview');
    await act(async () => { failed.reply({ message: 'Preview temporarily unavailable' }, 503); });
    await openRouteTab(document, 'Map and schedule');
    await waitFor(() => document.body.textContent?.includes('Preview temporarily unavailable') === true
      && document.querySelectorAll('.route-canvas-pin').length === 3, 'preview failure with edited map pins');
    let pin: { lat: number; lng: number } | undefined;
    activeMap?.eachLayer((layer) => { if (layer instanceof leaflet.Marker && layer.options.title?.includes('DEMO/Stop')) pin = layer.getLatLng(); });
    assert.ok(pin);
    assert.equal(pin.lat, 38.25); assert.equal(pin.lng, 15.25);
    assert.equal(api.calls.some(({ method }) => method === 'PATCH'), false);
    const workspace = document.querySelector('[data-route-workspace]');
    assert.ok(workspace);
    assert.doesNotMatch(workspace.textContent ?? '', /Previous calculation shown|ETA|Work ends/);
  } finally {
    await page.close();
    if (svg) Object.defineProperty(leaflet.Browser, 'svg', svg);
  }
});

void test('opening a saved in-progress route waits for its status and keeps a read-only map through Refresh', async () => {
  const api = new ApiFixture();
  const live = operationsFixture('in_progress');
  live.resources.start.point = { latitude: 37.5, longitude: 15.1 };
  live.resources.start.pointSource = 'manual';
  live.resources.end.point = { latitude: 37.6, longitude: 15.2 };
  const first = live.stops[0]; assert.ok(first);
  first.entrance = { latitude: 37.55, longitude: 15.15, addressKey: 'a'.repeat(64) };
  first.pointSource = 'reference';
  const draft = routeDraftSchema.parse({ ...live.draft, id: live.id, version: 1, createdAt: departure, updatedAt: departure,
    timeline: live.review.timeline, jobs: [], pointContexts: [], warnings: [] });
  api.defer('/routes').reply({ drafts: [{ id: live.id, name: live.name, version: 1, departAt: draft.departAt, updatedAt: departure, stopCount: 2 }], points: [] });
  api.defer('/routes/jobs').reply({ jobs: [], anchorHasCoordinates: null });
  api.defer(`/routes/${live.id}`).reply(draft);
  const publication = api.defer(`/routes/${live.id}/publication`);
  api.defer(`/routes/${live.id}/operations`).reply(live);
  const page = await domHarness(api);
  try {
    const { RouteDrafts } = await import('../src/components/route-drafts');
    await page.render(createElement(RouteDrafts, { initialDraftId: live.id }));
    const document = page.dom.window.document;
    await waitFor(() => publication.called && document.body.textContent?.includes('Loading route…') === true, 'publication state pending');
    assert.equal(document.querySelector('input[name="name"]'), null, 'Never mount the editor before the publication state is known');
    assert.doesNotMatch(document.body.textContent ?? '', /Save draft|Publish the route/);
    await act(async () => { publication.reply({ id: live.id, version: live.version, status: live.status, draftVersion: 1,
      publishedAt: draft.departAt, stops: live.stops.map(({ deliveryId, appointmentId, source }) => ({ deliveryId, appointmentId, source })), review: live.review }); });
    await waitFor(() => document.body.textContent?.includes('Current revision 1') === true, 'published route operations');
    assert.equal(document.querySelector('input[name="name"]'), null, 'Published routes never mount the editor');
    const workspace = Array.from(document.querySelectorAll('[data-route-workspace]')).find((node) => !node.closest('[hidden]'));
    assert.ok(workspace, 'The normal route entry point retains a visible map after publication loads');
    assert.equal(workspace.querySelector('[draggable]'), null);
    assert.equal(workspace.querySelector('[aria-label="Compare stop order"]'), null);
    assert.equal(workspace.textContent?.includes('Move down'), false);
    assert.match(workspace.textContent ?? '', /1 location is missing coordinates/);
    const second = workspace.querySelector('[aria-label="Select Customer 2"]'); assert.ok(second instanceof HTMLButtonElement);
    await click(second);
    assert.equal(second.getAttribute('aria-pressed'), 'true');
    const canvas = workspace.querySelector('.route-workspace-map');
    const refreshed = api.defer(`/routes/${live.id}/operations`);
    await click(button(document, 'Refresh route'));
    await act(async () => { refreshed.reply(live); });
    await waitFor(() => !workspace.textContent?.includes('Previous calculation shown'), 'fresh published schedule');
    assert.equal(workspace.querySelector('.route-workspace-map'), canvas);
    assert.equal(second.getAttribute('aria-pressed'), 'true');
    assert.equal(api.calls.some(({ method }) => method === 'PATCH'), false);
    assert.equal(api.calls.some(({ method }) => method !== 'GET'), false, 'Opening a published route does not run draft previews or mutations');
  } finally { await page.close(); }
});

void test('route refresh preserves an active draft and search-only anchor, and guards the stale edit', async () => {
  const api = new ApiFixture();
  api.defer('/routes').reply(list(1, saved.name));
  api.defer('/routes/jobs', 'GET', '').reply({ jobs: [stop], anchorHasCoordinates: null });
  api.defer('/routes/jobs', 'GET', `?anchorId=${stopId}&radiusKm=10`).reply({ jobs: [], anchorHasCoordinates: true });
  api.defer(`/routes/${draftId}`).reply(saved);
  api.defer('/routes/preview', 'POST').reply(saved);
  const page = await domHarness(api);
  try {
    const { RouteDrafts } = await import('../src/components/route-drafts');
    await page.render(createElement(RouteDrafts, { initialDraftId: draftId }));
    const document = page.dom.window.document;
    await waitFor(() => document.querySelectorAll('select').length > 0, 'route draft catalog');
    await openRouteTab(document, 'Map and schedule');
    await waitFor(() => document.body.textContent?.includes('60 min') === true && !document.body.textContent.includes('Recalculating'), 'first route preview');

    await openRouteTab(document, 'Add stops');
    await click(button(document, 'All jobs'));
    await openDisclosure(document, 'Search area and radius');
    api.defer('/routes/jobs', 'GET', '?search=Anchor').reply({ jobs: [anchor], anchorHasCoordinates: null });
    const search = field(document, 'Search customer, address, or Picking');
    assert.ok(search instanceof HTMLInputElement);
    await editInput(search, 'Anchor');
    await waitFor(() => Array.from(document.querySelectorAll('option')).some((option) => option.value === anchorId), 'search-only anchor choice');
    const near = `?anchorId=${anchorId}&radiusKm=10`;
    api.defer('/routes/jobs', 'GET', near).reply({ jobs: [stop], anchorHasCoordinates: true });
    const anchorField = field(document, 'Anchor stop');
    await select(anchorField, anchorId);
    await editInput(search, '');
    await waitFor(() => !button(document, 'Add anchor stop').disabled, 'nearby work');

    const name = field(document, 'Route name');
    assert.ok(name instanceof HTMLInputElement);
    const form = name.closest('form');
    assert.ok(form instanceof HTMLFormElement);
    await openRouteTab(document, 'Map and schedule');
    const manual = button(document, 'Manual travel times');
    await click(manual);
    assert.equal(manual.getAttribute('aria-expanded'), 'true');
    const updated = { ...saved, version: 2, name: 'Server updated route' };
    api.defer('/routes').reply(list(2, updated.name));
    api.defer('/routes/jobs', 'GET', '').reply({ jobs: [stop], anchorHasCoordinates: null });
    const draftRefresh = api.defer(`/routes/${draftId}`);
    const nearbyRefresh = api.defer('/routes/jobs', 'GET', near);
    const previewRefresh = api.defer('/routes/preview', 'POST');
    await editInput(name, 'Operator draft');
    await click(button(document, 'Refresh routes'));
    assert.equal(field(document, 'Route name'), name);
    assert.equal(name.value, 'Operator draft');
    assert.equal(anchorField.value, anchorId);
    assert.equal(manual.getAttribute('aria-expanded'), 'true');
    assert.equal(manual.isConnected, true);
    await waitFor(() => draftRefresh.called && nearbyRefresh.called && previewRefresh.called, 'draft, nearby and preview refresh requests');
    await act(async () => {
      draftRefresh.reply(updated);
      nearbyRefresh.reply({ jobs: [stop], anchorHasCoordinates: true });
      previewRefresh.reply(saved);
    });
    await waitFor(() => form.textContent?.includes('Use latest data') === true, 'stale route edit warning');
    assert.equal(name.value, 'Operator draft');
    assert.equal(anchorField.value, anchorId);
    await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    assert.equal(api.calls.some((call) => call.method === 'PATCH'), false);
    assert.match(form.textContent ?? '', /record changed while this form was open/);

    api.defer('/routes/preview', 'POST').reply(updated);
    await click(button(form, 'Use latest data'));
    assert.equal(field(document, 'Route name').value, updated.name);
  } finally {
    await page.close();
  }
});

const routeDeparture = '2026-11-10T08:00:00.000Z';
const twoStops = routeDraftSchema.parse({
  ...saved, useLocalEstimates: true, departAt: routeDeparture,
  stops: [{ deliveryId: anchorId, workMinutes: 40 }, { deliveryId: stopId, workMinutes: 35 }], jobs: [anchor, stop],
  pointContexts: [...saved.pointContexts, { pointId: anchorId, point: anchor.point, addressKey: null }],
  timeline: {
    departAt: routeDeparture, startPointId: point.id, endPointId: point.id, returnDepartAt: '2026-11-10T10:05:00.000Z',
    stops: [
      { deliveryId: anchorId, fromPointId: point.id, travelStartAt: routeDeparture, workMinutes: 40, windowStart: null, windowEnd: null, windowStatus: 'none', eta: '2026-11-10T08:30:00.000Z', workStartAt: '2026-11-10T08:30:00.000Z', workEndAt: '2026-11-10T09:10:00.000Z', waitMinutes: 0, late: null, travelMinutes: 30, travelSource: 'local_demo' },
      { deliveryId: stopId, fromPointId: anchorId, travelStartAt: '2026-11-10T09:10:00.000Z', workMinutes: 35, windowStart: null, windowEnd: null, windowStatus: 'none', eta: '2026-11-10T09:30:00.000Z', workStartAt: '2026-11-10T09:30:00.000Z', workEndAt: '2026-11-10T10:05:00.000Z', waitMinutes: 0, late: null, travelMinutes: 20, travelSource: 'local_demo' },
    ],
    returnAt: '2026-11-10T10:30:00.000Z', returnTravelMinutes: 25, returnTravelSource: 'local_demo', travelMinutes: 75, workMinutes: 75, waitingMinutes: 0, totalMinutes: 150,
  },
});

void test('reorder and Refresh retain the timeline and editor; manual zero binds current points and the free map never requests Google', async () => {
  const api = new ApiFixture();
  const catalog = { ...list(1, twoStops.name), googleMaps: { key: 'configured-demo-browser-key' }, roadRoutingEnabled: true, roadRoutingProvider: 'osrm' };
  api.defer('/routes').reply(catalog);
  api.defer('/routes/jobs', 'GET', '').reply({ jobs: [anchor, stop], anchorHasCoordinates: null });
  api.defer(`/routes/${draftId}`).reply(twoStops);
  api.defer('/routes/preview', 'POST').reply(twoStops);
  const page = await domHarness(api);
  try {
    const { RouteDrafts } = await import('../src/components/route-drafts');
    await page.render(createElement(RouteDrafts, { initialDraftId: draftId }));
    const document = page.dom.window.document;
    await waitFor(() => document.querySelectorAll('select').length > 0, 'route catalog');
    await openRouteTab(document, 'Map and schedule');
    await waitFor(() => document.body.textContent?.includes('150 min') === true && !document.body.textContent.includes('Recalculating'), 'complete timeline');
    const previewCalls = api.calls.filter((call) => call.pathname === '/routes/preview').length;
    await editStop(document, stopId, 'Stop');
    assert.equal(api.calls.filter((call) => call.pathname === '/routes/preview').length, previewCalls, 'Selecting a stop never changes or saves the draft');
    await openRouteTab(document, 'Map and schedule');
    const timeline = document.querySelector('[data-route-timeline]');
    assert.ok(timeline);
    assert.equal(timeline.closest('details')?.open, false);
    await openDisclosure(document, 'Route timeline');
    assert.match(timeline.textContent ?? '', /09:00/);
    assert.match(timeline.textContent ?? '', /11:30/);
    assert.match(timeline.textContent ?? '', /Local approximation/);
    assert.equal(document.querySelector('script[src*="maps.googleapis.com"]'), null);
    assert.equal(document.body.textContent?.includes('Route map'), true);
    assert.equal(document.body.textContent?.includes('Teaching model:'), false, 'Configured OSRM is never described as a coordinate approximation');
    assert.match(document.body.textContent ?? '', /Local OSRM calculates travel on the road network automatically/);
    const workspace = document.querySelector('[data-route-workspace]');
    assert.ok(workspace);
    assert.equal(workspace.querySelector('ol'), null, 'The map does not repeat the editor stop list');
    const firstPreview = api.calls.find((call) => call.pathname === '/routes/preview');
    assert.ok(firstPreview && typeof firstPreview.body === 'object' && firstPreview.body !== null);
    assert.equal('useGoogleRoads' in firstPreview.body, false);
    assert.deepEqual(routeDraftInputSchema.parse(firstPreview.body).planning?.driver, { kind: 'none' });

    const manual = button(document, 'Manual travel times');
    await click(manual);
    assert.equal(manual.getAttribute('aria-expanded'), 'true');
    const minutes = field(document, `${point.name} → Anchor · DEMO/Anchor (min)`);
    assert.ok(minutes instanceof HTMLInputElement);
    const manualPreview = api.defer('/routes/preview', 'POST');
    await editInput(minutes, '0');
    await waitFor(() => manualPreview.called, 'manual preview');
    const manualRequest = api.calls.filter((call) => call.pathname === '/routes/preview').at(-1);
    const manualInput = routeDraftInputSchema.parse(manualRequest?.body);
    assert.deepEqual(manualInput.manualEstimates, [{ fromPointId: point.id, toPointId: anchorId, minutes: 0, context: {
      from: { point: { latitude: 38, longitude: 15 }, addressKey: null }, to: { point: anchor.point, addressKey: null },
    } }]);
    manualPreview.reply({ ...twoStops, manualEstimates: manualInput.manualEstimates });
    await waitFor(() => !document.body.textContent?.includes('Recalculating'), 'manual reply');

    const reordering = api.defer('/routes/preview', 'POST');
    await click(button(stopRow(document, anchorId), 'Move down'));
    await waitFor(() => reordering.called, 'reordered preview');
    assert.equal(document.querySelector('[data-route-timeline]'), timeline);
    assert.match(timeline.textContent ?? '', /Previous calculation shown/);
    assert.equal(manual.getAttribute('aria-expanded'), 'true');
    const reorderedRequest = api.calls.filter((call) => call.pathname === '/routes/preview').at(-1);
    const reorderedInput = routeDraftInputSchema.parse(reorderedRequest?.body);
    assert.deepEqual(reorderedInput.stops.map(({ deliveryId }) => deliveryId), [stopId, anchorId]);
    assert.equal(reorderedInput.manualEstimates[0]?.minutes, 0);

    api.defer('/routes').reply(catalog);
    api.defer('/routes/jobs', 'GET', '').reply({ jobs: [anchor, stop], anchorHasCoordinates: null });
    api.defer(`/routes/${draftId}`).reply(twoStops);
    const refreshing = api.defer('/routes/preview', 'POST');
    const name = field(document, 'Route name');
    await click(button(document, 'Refresh routes'));
    assert.equal(field(document, 'Route name'), name);
    assert.equal(document.querySelector('[data-route-timeline]'), timeline);
    assert.equal(manual.getAttribute('aria-expanded'), 'true');
    await waitFor(() => refreshing.called, 'refresh preview');
    await act(async () => {
      reordering.reply({ ...twoStops, timeline: { ...twoStops.timeline, totalMinutes: 999 } });
      refreshing.reply({ ...twoStops, stops: reorderedInput.stops, manualEstimates: reorderedInput.manualEstimates, timeline: {
        ...twoStops.timeline, stops: [...twoStops.timeline.stops].reverse(), totalMinutes: 167, returnAt: '2026-11-10T10:47:00.000Z',
      } });
    });
    await waitFor(() => timeline.textContent?.includes('167 min') === true, 'current reordered timeline');
    assert.equal(timeline.textContent?.includes('999 min'), false);
    assert.equal(timeline.textContent?.includes('Previous calculation shown'), false);
    const patch = api.defer(`/routes/${draftId}`, 'PATCH');
    patch.reply({ ...twoStops, ...reorderedInput, version: 2 });
    await click(button(document, 'Save draft'));
    await waitFor(() => patch.called, 'save reordered draft');
    const save = routeDraftInputSchema.parse(api.calls.find((call) => call.method === 'PATCH')?.body);
    assert.equal(save.useLocalEstimates, true);
    assert.deepEqual(save.manualEstimates, manualInput.manualEstimates);
    assert.deepEqual(save.stops.map(({ deliveryId }) => deliveryId), [stopId, anchorId]);
  } finally { await page.close(); }
});

void test('new draft suggests the nearest point but respects an explicit departure or return selection', async () => {
  const catania = { id: 'catania-public-point', name: 'Catania demo', latitude: 37.51, longitude: 15.08 };
  const messina = { id: 'messina-public-point', name: 'Messina demo', latitude: 38.19, longitude: 15.55 };
  const milano = { id: 'legacy-milano', name: 'Milano demo', latitude: 45.49, longitude: 9.13 };
  const localJob = { ...anchor, point: { latitude: 37.5026, longitude: 15.0844 }, suggestedWorkMinutes: null };
  assert.equal(nearestRoutePoint([milano, messina, catania], localJob.point)?.id, catania.id);
  assert.equal(nearestRoutePoint([], localJob.point), undefined);
  assert.equal(nearestRoutePoint([milano, catania], null)?.id, milano.id);
  const api = new ApiFixture();
  api.defer('/routes').reply({ drafts: [], points: [milano, messina, catania] });
  api.defer('/routes/jobs', 'GET', '').reply({ jobs: [localJob], anchorHasCoordinates: null });
  const page = await domHarness(api);
  try {
    const { RouteDrafts } = await import('../src/components/route-drafts');
    await page.render(createElement(RouteDrafts));
    const document = page.dom.window.document;
    await waitFor(() => document.body.textContent?.includes('Catania demo') === true, 'catalog');
    const settings = button(document, 'Route settings');
    await click(settings);
    assert.equal(settings.getAttribute('aria-expanded'), 'true');
    await select(field(document, 'Return point'), messina.id);
    await openRouteTab(document, 'Add stops');
    await click(button(document, 'Add stop'));
    assert.equal(field(document, 'Departure point').value, milano.id);
    assert.equal(field(document, 'Return point').value, messina.id);
    const editor = await editStop(document, anchorId, 'Anchor');
    assert.match(editor.textContent ?? '', /Review work duration/);
    assert.equal(field(editor, 'Work duration (min)').value, '', 'Unknown work duration must not be replaced with thirty minutes');
    await click(button(document, 'New draft'));
    await openRouteTab(document, 'Add stops');
    await click(button(document, 'Add stop'));
    assert.equal(field(document, 'Departure point').value, catania.id);
    assert.equal(field(document, 'Return point').value, catania.id);
    const localToggle = Array.from(document.querySelectorAll('label')).find((label) => label.textContent === 'Use local approximate travel times')?.querySelector('input');
    assert.ok(localToggle instanceof HTMLInputElement);
    assert.equal(localToggle.checked, true);
  } finally { await page.close(); }
});

void test('batch adding and moving three stops preserves the query and retries the same ordered draft', async () => {
  const api = new ApiFixture();
  const north = job('50000000-0000-4000-8000-000000000075', 'Catania North');
  const centre = job('50000000-0000-4000-8000-000000000076', 'Catania Centre');
  const south = job('50000000-0000-4000-8000-000000000077', 'Catania South');
  const candidates = [north, centre, south];
  const order = [centre.deliveryId, south.deliveryId, north.deliveryId];
  const name = 'Catania morning';
  const dateValue = '2026-11-06T08:00';
  const failureMessage = 'Could not save this draft. Try again.';
  api.defer('/routes').reply({ drafts: [], points: [point] });
  api.defer('/routes/jobs', 'GET', '').reply({ jobs: [], anchorHasCoordinates: null });
  const result = api.defer('/routes/jobs', 'GET', '?search=Catania');
  result.reply({ jobs: candidates, anchorHasCoordinates: null });

  const page = await domHarness(api);
  try {
    const { RouteDrafts } = await import('../src/components/route-drafts');
    await page.render(createElement(RouteDrafts));
    const document = page.dom.window.document;
    await openRouteTab(document, 'Add stops');
    const search = field(document, 'Search customer, address, or Picking');
    assert.ok(search instanceof HTMLInputElement);
    await editInput(search, 'Catania');
    await waitFor(() => result.called && document.body.textContent?.includes('3 matches') === true, 'three searched jobs');
    const writes = () => api.calls.filter(({ method, pathname }) => method !== 'GET' && pathname !== '/routes/preview');
    const searchRequests = () => api.calls.filter(({ pathname }) => pathname === '/routes/jobs').map(({ search: query }) => query);
    const listedStops = () => Array.from(document.querySelectorAll('[data-route-stop-row]'))
      .map((row) => row.getAttribute('data-route-stop-row'));
    for (const candidate of [south, north, centre]) {
      const checkbox = document.querySelector<HTMLInputElement>(`[data-nearby-work] input[type="checkbox"][aria-label="Select ${candidate.pickingName} · ${candidate.customerName}"]`);
      assert.ok(checkbox && !checkbox.disabled, `Missing selectable search result ${candidate.pickingName}`);
      await act(async () => { checkbox.click(); });
      assert.equal(checkbox.checked, true);
    }
    assert.deepEqual(listedStops(), [], 'Checking results keeps them pending until Add selected');
    assert.deepEqual(writes(), []);
    await click(button(document, 'Add selected (3)'));
    assert.deepEqual(listedStops(), candidates.map(({ deliveryId }) => deliveryId), 'Batch order follows the visible results');
    assert.equal(field(document, 'Search customer, address, or Picking'), search);
    assert.equal(search.value, 'Catania');

    const editedStop = await editStop(document, north.deliveryId, north.customerName);
    const duration = field(editedStop, 'Work duration (min)');
    assert.ok(duration instanceof HTMLInputElement);
    assert.ok(duration.compareDocumentPosition(field(editedStop, 'Work for this stop')) & Node.DOCUMENT_POSITION_FOLLOWING);
    await editInput(duration, '55');
    await click(button(editedStop, 'Move to position'));
    const positionSelector = 'select[aria-label="Position in the route"]';
    await waitFor(() => document.querySelector(positionSelector) !== null, 'position popover');
    const position = document.querySelector<HTMLSelectElement>(positionSelector);
    assert.ok(position);
    assert.equal(position.value, '1');
    await select(position, '3');
    await click(button(document, 'Move'));
    assert.deepEqual(listedStops(), order);
    assert.equal(document.querySelector('[data-route-editor-stop]'), editedStop);
    assert.equal(field(editedStop, 'Work duration (min)').value, '55');

    const otherStop = await editStop(document, centre.deliveryId, centre.customerName);
    assert.equal(document.querySelectorAll('[data-route-editor-stop]').length, 1, 'Only the selected stop has an editor');
    assert.equal(field(otherStop, 'Work duration (min)').value, '30');
    const revisited = await editStop(document, north.deliveryId, north.customerName);
    assert.equal(field(revisited, 'Work duration (min)').value, '55');
    await openRouteTab(document, 'Add stops');
    assert.equal(field(document, 'Search customer, address, or Picking'), search);
    assert.equal(search.value, 'Catania');
    assert.deepEqual(listedStops(), order);
    assert.deepEqual(searchRequests(), ['', '?search=Catania']);
    assert.deepEqual(writes(), []);

    const routeName = field(document, 'Route name');
    const departAt = document.querySelector('[data-booking-field="departAt"]');
    assert.ok(routeName instanceof HTMLInputElement && departAt instanceof HTMLInputElement);
    const preview = api.defer('/routes/preview', 'POST');
    await editInput(routeName, name);
    await editInput(departAt, dateValue);
    await waitFor(() => preview.called, 'preview of all three stops');
    assert.deepEqual(searchRequests(), ['', '?search=Catania']);
    assert.deepEqual(writes(), []);

    const save = button(document, 'Save draft');
    assert.equal(document.querySelectorAll('form button[type="submit"]').length, 1);
    assert.ok(save.closest('.sticky'), 'The single Save action belongs to the sticky draft footer');
    const failed = api.defer('/routes', 'POST');
    await click(save);
    await waitFor(() => failed.called, 'first explicit save');
    const firstWrite = writes()[0];
    assert.ok(firstWrite);
    const firstInput = routeDraftInputSchema.parse(firstWrite.body);
    assert.deepEqual(firstInput.stops.map(({ deliveryId }) => deliveryId), order);
    assert.equal(firstInput.stops[2]?.workMinutes, 55);
    assert.equal(firstInput.stops[2]?.workDurationSource, 'manual');
    assert.equal(firstInput.name, name);
    assert.equal(firstInput.departAt, departure);
    await act(async () => { failed.reply({ message: failureMessage }, 422); });
    assert.ok(document.body.textContent?.includes(failureMessage));
    assert.equal(routeName.value, name);
    assert.equal(departAt.value, dateValue);
    assert.equal(search.value, 'Catania');
    assert.deepEqual(listedStops(), order);

    const accepted = api.defer('/routes', 'POST');
    const resultDraft = { ...saved, ...firstInput, stops: firstInput.stops, jobs: candidates };
    api.defer(`/routes/${draftId}`).reply(resultDraft);
    await click(save);
    await waitFor(() => accepted.called, 'retried save');
    assert.deepEqual(writes().map(({ body }) => body), [firstWrite.body, firstWrite.body]);
    await act(async () => { accepted.reply(resultDraft); });
    await waitFor(() => document.body.textContent?.includes('Route draft saved') === true, 'save success');
    assert.equal(field(document, 'Route name'), routeName);
    assert.equal(routeName.value, name);
    assert.equal(departAt.value, dateValue);
    assert.equal(field(document, 'Search customer, address, or Picking'), search);
    assert.equal(search.value, 'Catania');
    assert.deepEqual(searchRequests(), ['', '?search=Catania']);
  } finally { await page.close(); }
});

void test('manual stale-point warning is visible outside the collapsed manual editor', async () => {
  const api = new ApiFixture();
  const stale = routeDraftSchema.parse({ ...twoStops, warnings: [{ code: 'manual_estimate_stale', fromPointId: point.id, toPointId: anchorId }] });
  const page = await domHarness(api);
  try {
    const { RouteTimeline } = await import('../src/components/route-planning-panels');
    await page.render(createElement(RouteTimeline, { preview: stale, pointName: (id: string) => id === point.id ? point.name : 'Changed delivery', stale: false, loading: false, roadLoading: false, onRoadRetry: () => undefined, error: undefined }));
    const document = page.dom.window.document;
    assert.match(document.querySelector('[data-route-timeline]')?.textContent ?? '', /This manual time is excluded until you review and confirm it/);
    assert.equal(document.querySelector('details'), null);
  } finally { await page.close(); }
});

void test('Inbox stops open a single draft and recalculate after shared route settings change', async () => {
  const api = new ApiFixture();
  const crewId = '50000000-0000-4000-8000-000000000064';
  const vehicleId = '50000000-0000-4000-8000-000000000065';
  const nearer = { id: 'nearer-warehouse', name: 'Nearby warehouse', latitude: 38.01, longitude: 15.01 };
  const far = { ...point, latitude: 37, longitude: 14 };
  const known = routeJobSchema.parse({ ...stop, workFingerprint: 'a'.repeat(64) });
  const unknown = routeJobSchema.parse({ ...anchor, point: null, suggestedWorkMinutes: null, workFingerprint: 'b'.repeat(64) });
  const selectedJobs = [known, unknown];
  const routeList = { drafts: [], points: [far, nearer] };
  const routeJobs = { jobs: [], anchorHasCoordinates: null };
  api.crews = [{ id: crewId, version: 1, name: 'DEMO crew', classification: 'outdoor', area: 'Messina', enabled: true, people: [] }];
  api.vehicles = [{ id: vehicleId, version: 1, name: 'DEMO van', plate: 'DEMO5', ownership: 'company', providerName: null,
    providerContact: null, operationalStatus: 'available', enabled: true, notes: null }];
  api.defer('/routes').reply(routeList);
  api.defer('/routes/jobs', 'GET', '').reply(routeJobs);

  const page = await domHarness(api);
  try {
    const { RouteDrafts } = await import('../src/components/route-drafts');
    await page.render(createElement(RouteDrafts, { initialJobs: selectedJobs }));
    const document = page.dom.window.document;
    const writes = () => api.calls.filter(({ method, pathname }) => method !== 'GET' && pathname !== '/routes/preview');
    const previewInput = () => routeDraftInputSchema.parse(api.calls.filter(({ pathname }) => pathname === '/routes/preview').at(-1)?.body);
    const stopIds = () => Array.from(document.querySelectorAll('[data-route-stop-row]')).map((row) => row.getAttribute('data-route-stop-row'));
    await waitFor(() => document.querySelectorAll('[data-route-stop-row]').length === 2, 'selected Inbox stops');
    const name = field(document, 'Route name');
    const departAt = document.querySelector('[data-booking-field="departAt"]');
    assert.ok(name instanceof HTMLInputElement && departAt instanceof HTMLInputElement);
    assert.equal(name.value, 'Route · DEMO/Stop');
    assert.deepEqual(stopIds(), [stopId, anchorId]);
    assert.match(stopRow(document, anchorId).textContent ?? '', /Duration unknown|Work duration|DEMO\/Anchor/);
    assert.equal(field(document, 'Departure point').value, nearer.id);
    assert.equal(field(document, 'Return point').value, nearer.id);
    await openRouteTab(document, 'Map and schedule');
    assert.deepEqual(writes(), []);
    const save = button(document, 'Save draft');
    assert.equal(save.disabled, true);

    const firstPreview = api.defer('/routes/preview', 'POST');
    await editInput(departAt, '2026-11-06T08:00');
    await waitFor(() => firstPreview.called, 'preview after choosing the departure');
    const input = previewInput();
    assert.equal(input.departAt, departure);
    assert.deepEqual(input.stops, [
      { deliveryId: stopId, workMinutes: 30, workDurationSource: 'remaining_estimate', workFingerprint: known.workFingerprint },
      { deliveryId: anchorId, workMinutes: null, workDurationSource: 'remaining_estimate', workFingerprint: unknown.workFingerprint },
    ]);
    const template = saved.timeline.stops[0]; assert.ok(template);
    const reply = {
      ...saved, ...input, jobs: selectedJobs,
      timeline: { ...saved.timeline, startPointId: nearer.id, endPointId: nearer.id, returnAt: null, returnTravelMinutes: null, returnTravelSource: null, totalMinutes: null,
        stops: [{ ...template, fromPointId: nearer.id, eta: '2026-11-06T07:20:00.000Z', workStartAt: '2026-11-06T07:20:00.000Z', workEndAt: '2026-11-06T07:50:00.000Z' },
          { ...template, deliveryId: anchorId, fromPointId: stopId, workMinutes: null, eta: null, workStartAt: null, workEndAt: null, travelMinutes: null, travelSource: null }] },
    };
    await act(async () => { firstPreview.reply(reply); });
    assert.equal(save.disabled, true);
    await click(button(document, 'Choose a crew for the route'));
    assert.equal(document.activeElement, field(document, 'Crew').closest('label')?.querySelector('[role="combobox"]'));

    const crewPreview = api.defer('/routes/preview', 'POST');
    await select(field(document, 'Crew'), crewId);
    await waitFor(() => crewPreview.called, 'preview after assigning the crew');
    assert.equal(previewInput().crewId, crewId);
    assert.equal(previewInput().vehicleId, null);
    await act(async () => { crewPreview.reply({ ...reply, crewId }); });
    assert.equal(save.disabled, true);

    const vehiclePreview = api.defer('/routes/preview', 'POST');
    await select(field(document, 'Vehicle'), vehicleId);
    await waitFor(() => vehiclePreview.called, 'preview after assigning the vehicle');
    assert.equal(previewInput().vehicleId, vehicleId);
    await act(async () => { vehiclePreview.reply({ ...reply, crewId, vehicleId }); });
    assert.equal(save.disabled, false);
    const timeline = document.querySelector('[data-route-timeline]');
    assert.ok(timeline);
    assert.match(timeline.textContent ?? '', /08:20/);
    assert.match(timeline.textContent ?? '', /08:50/);

    const laterDeparture = '2026-11-06T08:00:00.000Z';
    const rescheduledPreview = api.defer('/routes/preview', 'POST');
    await editInput(departAt, '2026-11-06T09:00');
    await waitFor(() => rescheduledPreview.called, 'preview after changing the shared departure time');
    assert.equal(previewInput().departAt, laterDeparture);
    const configured = { ...reply, crewId, vehicleId, departAt: laterDeparture,
      timeline: { ...reply.timeline, departAt: laterDeparture, stops: reply.timeline.stops.map((entry) => entry.deliveryId === stopId
        ? { ...entry, travelStartAt: laterDeparture, eta: '2026-11-06T08:20:00.000Z', workStartAt: '2026-11-06T08:20:00.000Z', workEndAt: '2026-11-06T08:50:00.000Z' }
        : { ...entry, travelStartAt: '2026-11-06T08:50:00.000Z' }) } };
    await act(async () => { rescheduledPreview.reply(configured); });
    assert.match(timeline.textContent ?? '', /09:20/);
    assert.match(timeline.textContent ?? '', /09:50/);
    assert.doesNotMatch(timeline.textContent ?? '', /08:20|08:50/);

    api.defer('/routes').reply(routeList);
    api.defer('/routes/jobs', 'GET', '').reply(routeJobs);
    const refreshedPreview = api.defer('/routes/preview', 'POST');
    await click(button(document, 'Refresh routes'));
    await waitFor(() => refreshedPreview.called, 'refresh recalculates the configured route');
    assert.deepEqual(stopIds(), [stopId, anchorId]);
    assert.equal(field(document, 'Crew').value, crewId);
    assert.equal(field(document, 'Vehicle').value, vehicleId);
    assert.equal(departAt.value, '2026-11-06T09:00');
    await act(async () => { refreshedPreview.reply(configured); });
    assert.deepEqual(writes(), []);

    const write = api.defer('/routes', 'POST');
    api.defer(`/routes/${draftId}`).reply(configured);
    await click(save);
    await waitFor(() => write.called, 'one save for all Inbox stops');
    assert.deepEqual(writes().map(({ pathname, method }) => ({ pathname, method })), [{ pathname: '/routes', method: 'POST' }]);
    assert.deepEqual(routeDraftInputSchema.parse(writes()[0]?.body), previewInput());
    await act(async () => { write.reply(configured); });
    await waitFor(() => document.body.textContent?.includes('Route draft saved') === true, 'saved Inbox route');
    await click(button(document, 'New draft'));
    assert.deepEqual(stopIds(), []);
    assert.equal(field(document, 'Route name').value, '');
  } finally { await page.close(); }
});

void test('route work requires an explicit visit, keeps order-line identity, and preserves the choice and manual duration on Refresh', async () => {
  const firstVisitId = '50000000-0000-4000-8000-000000000071';
  const secondVisitId = '50000000-0000-4000-8000-000000000072';
  const legacyVisitId = '50000000-0000-4000-8000-000000000073';
  const options = [
    { id: firstVisitId, startsAt: '2026-11-11T09:00:00Z', endsAt: '2026-11-11T10:00:00Z', customerConfirmed: true, needsReview: false, suggestedWorkMinutes: 40 },
    { id: secondVisitId, startsAt: '2026-11-12T09:00:00Z', endsAt: '2026-11-12T10:00:00Z', customerConfirmed: true, needsReview: false, suggestedWorkMinutes: 20 },
    { id: legacyVisitId, startsAt: '2026-11-13T09:00:00Z', endsAt: '2026-11-13T10:00:00Z', customerConfirmed: true, needsReview: true, suggestedWorkMinutes: null },
  ];
  const available = routeJobSchema.parse({ ...stop, workBasis: 'available_remaining', hasAvailableRemaining: true, appointmentId: null,
    workReviewReason: null, appointmentOptions: options, suggestedWorkMinutes: 40,
    remaining: [{ sourceLineId: 511, orderName: 'SO/A', productName: 'Same chair', uom: 'unit', deliveryMilli: 1000, installationMilli: 1000, collectionMilli: 0 }] });
  const selectedJob = routeJobSchema.parse({ ...available, workBasis: 'appointment', appointmentId: secondVisitId, suggestedWorkMinutes: 20,
    remaining: [{ sourceLineId: 521, orderName: 'SO/B', productName: 'Same chair', uom: 'unit', deliveryMilli: 1000, installationMilli: 0, collectionMilli: 0 }] });
  const unbound = { ...saved, jobs: [available] };
  const selectedDraft = { ...saved, stops: [{ deliveryId: stopId, appointmentId: secondVisitId, workMinutes: 20 }], jobs: [selectedJob] };
  const api = new ApiFixture();
  api.defer('/routes').reply(list(1, saved.name));
  api.defer('/routes/jobs', 'GET', '').reply({ jobs: [available], anchorHasCoordinates: null });
  api.defer(`/routes/${draftId}`).reply(unbound);
  api.defer('/routes/preview', 'POST').reply(unbound);
  const page = await domHarness(api);
  try {
    const { RouteDrafts } = await import('../src/components/route-drafts');
    await page.render(createElement(RouteDrafts, { initialDraftId: draftId }));
    const document = page.dom.window.document;
    await waitFor(() => document.querySelectorAll('select').length > 0, 'route catalog');
    await openRouteTab(document, 'Map and schedule');
    await waitFor(() => document.body.textContent?.includes('60 min') === true && !document.body.textContent.includes('Recalculating'), 'available route work');
    const stopCard = await editStop(document, stopId, 'Stop');
    const work = field(stopCard, 'Work for this stop');
    assert.ok(work instanceof HTMLSelectElement);
    assert.equal(work.value, '', 'A booked visit must not be chosen implicitly');
    assert.equal(Array.from(work.options).find(({ value }) => value === legacyVisitId)?.disabled, true);
    assert.match(stopCard.textContent ?? '', /SO\/A · Line 511/);

    const selecting = api.defer('/routes/preview', 'POST');
    await select(work, secondVisitId);
    assert.match(stopCard.textContent ?? '', /Updating the selected work/);
    assert.doesNotMatch(stopCard.textContent ?? '', /SO\/A · Line 511/);
    assert.equal(field(document, 'Work duration (min)').value, '20');
    await waitFor(() => selecting.called, 'explicit scoped preview');
    const previewRequest = routeDraftInputSchema.parse(api.calls.filter(({ pathname }) => pathname === '/routes/preview').at(-1)?.body);
    assert.deepEqual(previewRequest.stops, [{ deliveryId: stopId, appointmentId: secondVisitId, workMinutes: 20 }]);
    await act(async () => { selecting.reply(selectedDraft); });
    await waitFor(() => stopCard.textContent?.includes('Planned work on 1 line') === true, 'scoped order line');
    assert.match(stopCard.textContent ?? '', /SO\/B · Line 521/);
    assert.doesNotMatch(stopCard.textContent ?? '', /SO\/A · Line 511/);

    const duration = field(document, 'Work duration (min)');
    assert.ok(duration instanceof HTMLInputElement);
    api.defer('/routes/preview', 'POST').reply(selectedDraft);
    await editInput(duration, '27');
    await waitFor(() => !document.body.textContent?.includes('Recalculating'), 'manual duration preview');
    const scopedWork = Array.from(stopCard.querySelectorAll('details')).find((detail) => detail.querySelector('summary')?.textContent === 'Planned work on 1 line');
    assert.ok(scopedWork);
    scopedWork.open = true;
    api.defer('/routes').reply(list(1, saved.name));
    api.defer('/routes/jobs', 'GET', '').reply({ jobs: [available], anchorHasCoordinates: null });
    api.defer(`/routes/${draftId}`).reply(unbound);
    const refreshing = api.defer('/routes/preview', 'POST');
    await click(button(document, 'Refresh routes'));
    await waitFor(() => refreshing.called, 'scoped refresh');
    assert.equal(field(document, 'Work for this stop'), work);
    assert.equal(work.value, secondVisitId);
    assert.equal(field(document, 'Work duration (min)'), duration);
    assert.equal(duration.value, '27');
    assert.equal(scopedWork.isConnected, true);
    assert.equal(scopedWork.open, true);
    await act(async () => { refreshing.reply(selectedDraft); });
    await waitFor(() => !document.body.textContent?.includes('Recalculating'), 'scoped refresh response');
    assert.equal(scopedWork.isConnected, true);
    assert.equal(scopedWork.open, true);
    const patch = api.defer(`/routes/${draftId}`, 'PATCH');
    patch.reply({ ...selectedDraft, version: 2, stops: [{ deliveryId: stopId, appointmentId: secondVisitId, workMinutes: 27 }] });
    await click(button(document, 'Save draft'));
    await waitFor(() => patch.called, 'scoped save');
    const savedInput = routeDraftInputSchema.parse(api.calls.find(({ method }) => method === 'PATCH')?.body);
    assert.deepEqual(savedInput.stops, [{ deliveryId: stopId, appointmentId: secondVisitId, workMinutes: 27, workDurationSource: 'manual' }]);
  } finally { await page.close(); }
});


void test('booked stops for the same Picking require each reviewed visit before saving', async () => {
  const api = new ApiFixture();
  const appointmentIds = ['50000000-0000-4000-8000-000000000074', '50000000-0000-4000-8000-000000000078'];
  const candidates = [stop, { ...anchor, pickingName: stop.pickingName }];
  const durations = [25, 35];
  const conflict = { message: 'No open jobs available. Select a verified visit or update your work schedule.' };
  const booked = candidates.map((job, index) => routeJobSchema.parse({ ...job, workBasis: 'available_remaining',
    appointmentId: null, planningStatus: 'confirmed', hasAvailableRemaining: false, remaining: [], appointmentOptions: [{
      id: appointmentIds[index], startsAt: departure, endsAt: '2026-11-06T08:00:00.000Z',
      customerConfirmed: true, needsReview: false, suggestedWorkMinutes: durations[index],
    }],
  }));
  const draft = { ...saved, jobs: booked, stops: candidates.map(({ deliveryId }) => ({ deliveryId, workMinutes: 30 })) };
  const attachedStops = candidates.map(({ deliveryId }, index) => ({ deliveryId, appointmentId: appointmentIds[index], workMinutes: durations[index] }));
  const selectedDraft = { ...draft, stops: attachedStops, jobs: booked.map((job, index) => routeJobSchema.parse({
    ...job, workBasis: 'appointment', appointmentId: appointmentIds[index],
    remaining: candidates[index]?.remaining, suggestedWorkMinutes: durations[index],
  })) };
  api.defer('/routes').reply(list(1, saved.name));
  api.defer('/routes/jobs', 'GET', '').reply({ jobs: booked, anchorHasCoordinates: null });
  api.defer('/routes/jobs', 'GET', '?anchorId=' + stopId + '&radiusKm=10').reply({ jobs: [], anchorHasCoordinates: true });
  api.defer('/routes/' + draftId).reply(draft);
  const initialPreview = api.defer('/routes/preview', 'POST');
  initialPreview.reply(draft);

  const page = await domHarness(api);
  const resizeOriginal = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver');
  const scrollOriginal = Object.getOwnPropertyDescriptor(page.dom.window.HTMLElement.prototype, 'scrollIntoView');
  class TestResizeObserver implements ResizeObserver {
    disconnect() {}
    observe() {}
    unobserve() {}
  }
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: TestResizeObserver });
  Object.defineProperty(page.dom.window.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value() {} });
  try {
    const { RouteDrafts } = await import('../src/components/route-drafts');
    await page.render(createElement(RouteDrafts, { initialDraftId: draftId }));
    const document = page.dom.window.document;
    await waitFor(() => initialPreview.called, 'initial booked route preview');
    const name = field(document, 'Route name');
    assert.ok(name instanceof HTMLInputElement);
    const dirtyPreview = api.defer('/routes/preview', 'POST');
    await editInput(name, 'DEMO · Booked stop preview');
    await waitFor(() => dirtyPreview.called, 'edited booked route preview');
    await act(async () => { dirtyPreview.reply(conflict, 409); });

    const writes = () => api.calls.filter(({ method, pathname }) => method !== 'GET' && pathname !== '/routes/preview');
    const save = button(document, 'Save draft');
    assert.equal(save.disabled, true);
    await act(async () => { save.click(); });
    assert.deepEqual(writes(), []);

    for (const [index, job] of booked.entries()) {
      assert.equal(save.disabled, true);
      const chooser = button(document, 'Choose a visit for stop ' + (index + 1) + ' · ' + job.pickingName);
      assert.equal(chooser.closest('.sticky'), save.closest('.sticky'));
      await click(chooser);
      const editor = document.querySelector<HTMLElement>('[data-route-editor-stop="' + job.deliveryId + '"]');
      assert.ok(editor && !editor.closest('[hidden]'));
      const work = field(editor, 'Work for this stop');
      assert.ok(work instanceof HTMLSelectElement);
      assert.equal(work.value, '');
      const focusTarget = work.closest('label')?.querySelector('button[role="combobox"]');
      assert.ok(focusTarget instanceof HTMLButtonElement);
      await waitFor(() => document.activeElement === focusTarget, 'focus on the visit selector for stop ' + (index + 1));
      assert.deepEqual(writes(), []);

      const selectedPreview = api.defer('/routes/preview', 'POST');
      const optionLabel = Array.from(work.options).find(({ value }) => value === appointmentIds[index])?.label;
      assert.ok(optionLabel);
      await click(focusTarget);
      const visibleChoice = () => Array.from(document.querySelectorAll<HTMLElement>('[cmdk-item]'))
        .find((item) => item.textContent?.includes(optionLabel));
      await waitFor(() => visibleChoice() !== undefined, 'reviewed visit in the visible menu');
      const option = visibleChoice();
      assert.ok(option);
      await act(async () => { option.click(); });
      await waitFor(() => selectedPreview.called, 'selected booked visit preview');
      await act(async () => {
        if (index + 1 === booked.length) selectedPreview.reply(selectedDraft);
        else selectedPreview.reply(conflict, 409);
      });
      assert.deepEqual(writes(), []);
    }

    assert.equal(save.disabled, false);
    const patch = api.defer('/routes/' + draftId, 'PATCH');
    patch.reply({ ...selectedDraft, version: 2, name: name.value });
    await click(save);
    await waitFor(() => patch.called, 'explicit save with both selected visits');
    assert.equal(writes().length, 1);
    const submitted = routeDraftInputSchema.parse(writes()[0]?.body);
    assert.deepEqual(submitted.stops, attachedStops);
  } finally {
    if (resizeOriginal) Object.defineProperty(globalThis, 'ResizeObserver', resizeOriginal); else Reflect.deleteProperty(globalThis, 'ResizeObserver');
    if (scrollOriginal) Object.defineProperty(page.dom.window.HTMLElement.prototype, 'scrollIntoView', scrollOriginal);
    else Reflect.deleteProperty(page.dom.window.HTMLElement.prototype, 'scrollIntoView');
    await page.close();
  }
});

void test('the current vehicle reservation conflict guides the operator to the vehicle field', async () => {
  const api = new ApiFixture();
  const vehicleId = '50000000-0000-4000-8000-000000000068';
  const vehicleName = 'DEMO occupied van';
  const message = 'DEMO occupied van is reserved for DEMO/OTHER, including required transfer buffer.';
  const draft = routeDraftSchema.parse({ ...saved, vehicleId });
  api.vehicles = [{ id: vehicleId, version: 1, name: vehicleName, plate: 'DEMO08', ownership: 'company', providerName: null,
    providerContact: null, operationalStatus: 'available', enabled: true, notes: null }];
  api.defer('/routes').reply(list(1, saved.name));
  api.defer('/routes/jobs', 'GET', '').reply({ jobs: [stop], anchorHasCoordinates: null });
  api.defer(`/routes/${draftId}`).reply(draft);
  const preview = api.defer('/routes/preview', 'POST');
  const page = await domHarness(api);
  try {
    const { RouteDrafts } = await import('../src/components/route-drafts');
    await page.render(createElement(RouteDrafts, { initialDraftId: draftId }));
    const document = page.dom.window.document;
    const warning = () => Array.from(document.querySelectorAll('h2'))
      .find((heading) => heading.textContent === `Vehicle conflict · ${vehicleName}`)?.parentElement;
    await waitFor(() => preview.called, 'initial route preview');
    assert.equal(warning(), undefined);
    await act(async () => { preview.reply({ ...draft, feasibility: {
      status: 'conflict', checkedAt: departure, fingerprint: 'd'.repeat(64), workDurations: [],
      findings: [{ severity: 'conflict', code: 'resource_busy', resourceId: `vehicle:${vehicleId}`, message,
        startsAt: '2026-11-06T07:15:00.000Z', endsAt: '2026-11-06T08:30:00.000Z' }],
    } }); });
    await waitFor(() => warning() !== undefined, 'selected vehicle reservation conflict');
    const card = warning();
    assert.ok(card);
    assert.ok(card.textContent?.includes(message));
    assert.match(card.textContent ?? '', /08:15 UTC\+01:00 → .*09:30 UTC\+01:00/);
    const vehicleField = Array.from(document.querySelectorAll('label'))
      .find((label) => label.firstElementChild?.textContent === 'Vehicle');
    const vehicle = vehicleField?.querySelector('button[role="combobox"]');
    assert.ok(vehicle instanceof HTMLButtonElement);
    assert.ok(vehicle.textContent?.includes(vehicleName));
    await click(button(card, 'Go to vehicle'));
    assert.equal(document.activeElement, vehicle);

    const refreshedPreview = api.defer('/routes/preview', 'POST');
    const name = field(document, 'Route name');
    assert.ok(name instanceof HTMLInputElement);
    await editInput(name, 'Saved route with edited name');
    assert.equal(warning(), undefined, 'A stale conflict is hidden while calculating the updated draft');
    await waitFor(() => refreshedPreview.called, 'preview for the edited route');
    assert.equal(warning(), undefined);
    await act(async () => { refreshedPreview.reply({ ...draft, name: name.value }); });
    assert.ok(api.calls.every(({ method, pathname }) => method === 'GET' || pathname === '/routes/preview'));
  } finally { await page.close(); }
});

void test('checking a day’s work proposes only free stops and applies them locally before saving the draft', async () => {
  const api = new ApiFixture();
  const crewId = '50000000-0000-4000-8000-000000000064';
  const vehicleId = '50000000-0000-4000-8000-000000000065';
  const reservedId = '50000000-0000-4000-8000-000000000066';
  const appointmentId = '50000000-0000-4000-8000-000000000067';
  const existingJob = routeJobSchema.parse({ ...stop, workFingerprint: 'a'.repeat(64), appointmentId, workBasis: 'appointment',
    planningStatus: 'confirmed', appointmentOptions: [{ id: appointmentId, startsAt: departure, endsAt: '2026-11-06T08:00:00.000Z',
      customerConfirmed: true, needsReview: false, suggestedWorkMinutes: 30 }] });
  const candidate = routeJobSchema.parse({ ...anchor, workFingerprint: 'b'.repeat(64), distanceKm: 2, hasAvailableRemaining: true });
  const reservedJob = routeJobSchema.parse({ ...job(reservedId, 'Reserved'), distanceKm: 4, planningStatus: 'booked',
    hasAvailableRemaining: false, remaining: [] });
  const originalStop = { deliveryId: stopId, appointmentId, workMinutes: 37, workDurationSource: 'manual' as const,
    workFingerprint: existingJob.workFingerprint, customerWindow: { kind: 'unrestricted' as const } };
  const expectedStops = [originalStop, { deliveryId: anchorId, workMinutes: 30, workDurationSource: 'remaining_estimate',
    workFingerprint: candidate.workFingerprint }];
  const firstTiming = saved.timeline.stops[0];
  assert.ok(firstTiming);
  const draft = routeDraftSchema.parse({ ...saved, crewId, vehicleId, stops: [originalStop], jobs: [existingJob] });
  const returnAt = '2026-11-06T09:05:00.000Z';
  const proposed = routeDraftSchema.parse({ ...draft, stops: expectedStops, jobs: [existingJob, candidate],
    feasibility: { status: 'feasible_estimate', checkedAt: departure, fingerprint: 'c'.repeat(64), findings: [], workDurations: [] },
    timeline: { ...draft.timeline, stops: [
      { ...firstTiming, workMinutes: 37 },
      { ...firstTiming, deliveryId: anchorId, fromPointId: stopId, eta: '2026-11-06T08:10:00.000Z',
        workStartAt: '2026-11-06T08:10:00.000Z', workEndAt: '2026-11-06T08:40:00.000Z' },
    ], returnAt, travelMinutes: 58, workMinutes: 67, totalMinutes: 125 },
  });
  api.crews = [{ id: crewId, version: 1, name: 'DEMO crew', classification: 'outdoor', area: 'Messina', enabled: true, people: [] }];
  api.vehicles = [{ id: vehicleId, version: 1, name: 'DEMO van', plate: 'DEMO5', ownership: 'company', providerName: null,
    providerContact: null, operationalStatus: 'available', enabled: true, notes: null }];
  api.defer('/routes').reply(list(1, saved.name));
  api.defer('/routes/jobs', 'GET', '').reply({ jobs: [existingJob], anchorHasCoordinates: null });
  api.defer(`/routes/${draftId}`).reply(draft);
  const initialPreview = api.defer('/routes/preview', 'POST');
  initialPreview.reply(draft);

  const page = await domHarness(api);
  try {
    const { RouteDrafts } = await import('../src/components/route-drafts');
    await page.render(createElement(RouteDrafts, { initialDraftId: draftId }));
    const document = page.dom.window.document;
    await waitFor(() => initialPreview.called, 'existing draft preview');
    await openRouteTab(document, 'Add stops');
    const trigger = Array.from(document.querySelectorAll('summary')).find((entry) => entry.textContent?.trim() === 'Suggest a day’s work');
    assert.ok(trigger);
    const suggestion = trigger.closest('details');
    assert.ok(suggestion);
    await act(async () => { trigger.click(); });
    assert.equal(suggestion.open, true);
    assert.match(suggestion.textContent ?? '', /Search near DEMO\/Stop/);
    const cutoff = field(document, 'Latest return (Rome time)');
    assert.ok(cutoff instanceof HTMLInputElement);
    await editInput(cutoff, '11:00');

    const nearby = api.defer('/routes/jobs', 'GET', `?anchorId=${stopId}&radiusKm=10`);
    nearby.reply({ jobs: [candidate, reservedJob], anchorHasCoordinates: true });
    const check = api.defer('/routes/preview', 'POST');
    check.reply(proposed);
    const writeCalls = () => api.calls.filter(({ pathname, method }) => method !== 'GET' && pathname !== '/routes/preview');
    await click(button(suggestion, 'Check nearby jobs'));
    await waitFor(() => suggestion.textContent?.includes('Add 1 suggested stop') === true, 'suggested free stop');
    assert.equal(nearby.called, true);
    assert.equal(check.called, true);
    const checkedDraft = routeDraftInputSchema.parse(api.calls.filter(({ pathname }) => pathname === '/routes/preview').at(-1)?.body);
    assert.deepEqual(checkedDraft.stops, expectedStops);
    assert.match(suggestion.textContent ?? '', /Estimated return/);
    const omitted = Array.from(suggestion.querySelectorAll('summary')).find((entry) => entry.textContent === 'Jobs not added (1)');
    assert.ok(omitted);
    await act(async () => { omitted.click(); });
    assert.equal(omitted.closest('details')?.open, true);
    assert.match(omitted.closest('details')?.textContent ?? '', /DEMO\/Reserved.*Already booked or no unreserved work remains\./);
    assert.equal(document.querySelectorAll('[data-route-stop-row]').length, 1);
    assert.deepEqual(writeCalls(), []);

    const localPreview = api.defer('/routes/preview', 'POST');
    localPreview.reply(proposed);
    await click(button(suggestion, 'Add 1 suggested stop'));
    await waitFor(() => localPreview.called, 'preview after explicitly applying suggested stops');
    assert.equal(document.querySelectorAll('[data-route-stop-row]').length, 2);
    const existing = await editStop(document, stopId, 'Stop');
    assert.equal(field(existing, 'Work duration (min)').value, '37');
    assert.equal(field(existing, 'Work for this stop').value, appointmentId);
    const added = await editStop(document, anchorId, 'Anchor');
    assert.equal(field(added, 'Work duration (min)').value, '30');
    assert.equal(field(document, 'Crew').value, crewId);
    assert.equal(field(document, 'Vehicle').value, vehicleId);
    assert.deepEqual(writeCalls(), []);

    const save = api.defer(`/routes/${draftId}`, 'PATCH');
    save.reply({ ...proposed, version: 2 });
    await click(button(document, 'Save draft'));
    await waitFor(() => save.called, 'explicit draft save');
    assert.deepEqual(writeCalls().map(({ pathname, method }) => ({ pathname, method })), [{ pathname: `/routes/${draftId}`, method: 'PATCH' }]);
    const submitted = routeDraftInputSchema.parse(writeCalls()[0]?.body);
    assert.deepEqual(submitted.stops, expectedStops);
    assert.equal(submitted.crewId, crewId);
    assert.equal(submitted.vehicleId, vehicleId);
  } finally { await page.close(); }
});
