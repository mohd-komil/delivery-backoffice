import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { demoPointLabelSchema } from '../src/lib/demo-point';
import { routeJobSchema } from '../src/lib/route-drafts';
import { routeOperationsSchema } from '../src/lib/route-operations';
import { inboxMapSchema } from '../src/lib/inbox-map';
import { mountInboxLeafletMap, type InboxMapCanvasLabels } from '../src/lib/inbox-leaflet-map';
import * as entranceMessages from '../src/i18n/messages/entrance-review';
import { operationsFixture } from './route-operations-fixtures';
import { ApiFixture, domHarness, waitFor } from './refresh-fixtures';

const demoLabel = 'DEMO · Public square <img src=x>';
const point = { latitude: 37.5, longitude: 15.1 };

void test('DEMO provenance is bounded and survives the Inbox, job and published stop contracts', () => {
  assert.equal(demoPointLabelSchema.parse(`  ${demoLabel}  `), demoLabel);
  for (const value of ['Actual entrance', 'DEMO · ', `DEMO · ${'x'.repeat(200)}`]) assert.equal(demoPointLabelSchema.safeParse(value).success, false);
  const live = operationsFixture(); const first = live.stops[0]; assert.ok(first);
  const parsed = routeOperationsSchema.parse({ ...live, stops: [{ ...first, pointSource: 'public_demo', demoLabel, entrance: { ...point, addressKey: 'a'.repeat(64) } }] });
  assert.equal(parsed.stops[0]?.demoLabel, demoLabel);
  const job = routeJobSchema.parse({ deliveryId: first.deliveryId, pickingName: first.pickingName, customerName: first.customerName,
    orderNames: [], address: first.address, city: first.city, point, pointSource: 'public_demo', demoLabel,
    entranceConfirmed: false, distanceKm: null, suggestedWorkMinutes: 30, planningStatus: 'booked', remaining: [] });
  assert.equal(job.demoLabel, demoLabel); assert.equal(job.entranceConfirmed, false);
  assert.equal(routeJobSchema.parse({ ...job, demoLabel: null }).demoLabel, null);
});

void test('published DEMO labels override an incorrect confirmed source in selected details, list, caption and marker labels', async () => {
  const page = await domHarness(new ApiFixture());
  const live = operationsFixture('in_progress');
  live.stops = live.stops.map((stop, index) => index === 0 ? { ...stop, demoLabel, pointSource: 'confirmed_entrance', entrance: { ...point, addressKey: 'a'.repeat(64) } } : stop);
  try {
    const { PublishedRouteWorkspace } = await import('../src/components/published-route-workspace');
    for (const locale of ['en', 'it', 'ru', 'uz'] as const) {
      await page.render(createElement(PublishedRouteWorkspace, { data: live, stale: false }), locale);
      await waitFor(() => page.container.querySelector('.route-canvas-pin') !== null, 'published DEMO marker');
      assert.ok(page.container.textContent?.includes(entranceMessages[locale].demoHelp));
      assert.equal(page.container.textContent?.includes(entranceMessages[locale].saved), false);
      assert.ok((page.container.querySelector('[data-route-stop-key] [data-demo-point]')?.textContent ?? '').includes(demoLabel));
      assert.ok(Array.from(page.container.querySelectorAll('.route-canvas-pin')).some((pin) => pin.getAttribute('aria-label')?.includes(demoLabel)));
      assert.equal(page.container.querySelector('img[src="x"]'), null);
      assert.equal(page.container.querySelector('[draggable]'), null);
    }
  } finally { await page.close(); }
});

void test('Inbox DEMO point provenance reaches the visible caption, list and safe map popup', async () => {
  const api = new ApiFixture(); const page = await domHarness(api);
  const live = operationsFixture(); const first = live.stops[0]; assert.ok(first);
  const marker = { deliveryId: first.deliveryId, pickingName: first.pickingName, customerName: first.customerName, orderNames: [], address: first.address,
    geography: { city: 'Catania', province: 'CT', postalCode: null, source: 'synthetic_fixture' }, point, pointSource: 'public_demo', demoLabel };
  const mapData = inboxMapSchema.parse({ total: 1, mappedCount: 1, missingCount: 0, missingCoordinates: [], missingPage: 1, missingPageSize: 10, missingTotal: 0, markers: [marker] });
  api.defer('/deliveries/map', 'GET').reply(mapData);
  let mounted: ReturnType<typeof mountInboxLeafletMap> | undefined;
  try {
    const { InboxDeliveryMap } = await import('../src/components/inbox-delivery-map');
    await page.render(createElement(InboxDeliveryMap, { query: '', refreshKey: 0, visible: true, onOpen: () => undefined }));
    await waitFor(() => (page.container.textContent ?? '').includes(demoLabel), 'Inbox DEMO disclosure');
    assert.ok(page.container.textContent?.includes(entranceMessages.en.demoHelp));
    const element = page.dom.window.document.createElement('div');
    Object.defineProperties(element, { clientWidth: { value: 640 }, clientHeight: { value: 420 } }); page.container.append(element);
    const labels: InboxMapCanvasLabels = { region: 'Map', loading: 'Loading', loadError: 'Error', tilesError: 'Tiles', retry: 'Retry', zoomIn: '+', zoomOut: '-', fitAll: 'Fit', closePopup: 'Close', useVisibleArea: 'Area', areaUnavailable: 'Unavailable', openDelivery: (name) => name, groupedDeliveries: (count) => `${count} stops` };
    const leaflet = await import('leaflet');
    mounted = mountInboxLeafletMap(element, leaflet, () => undefined, () => undefined);
    const demoPoint = { deliveryId: first.deliveryId, pickingName: first.pickingName, customerName: first.customerName, ...point, demoLabel };
    mounted.update([demoPoint, { ...demoPoint, deliveryId: 'second', demoLabel: null }], '', labels);
    const pin = element.querySelector('.inbox-map-pin'); assert.ok(pin instanceof page.dom.window.HTMLElement); pin.click();
    assert.ok(element.querySelector('.inbox-map-popup')?.textContent?.includes(demoLabel));
    assert.equal(element.querySelector('img[src="x"]'), null);
  } finally { mounted?.destroy(); await page.close(); }
});
