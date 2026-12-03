import assert from 'node:assert/strict';
import { createElement } from 'react';
import test from 'node:test';
import { crewRouteSchema, routeReturnSchema, type CrewRoute } from '../src/shared/api/route-contracts';
import { groupRoutes } from '../src/_pages/routes/model/schedule';
import { prepareRouteCommand } from '../src/_pages/route-detail/model/command';
import { RouteContent } from '../src/_pages/route-detail/ui/route-detail-screen';
import { RouteStopCard } from '../src/_pages/route-detail/ui/route-stop';
import { RouteActionPanel } from '../src/_pages/route-detail/ui/route-actions';
import { RouteStatus } from '../src/shared/ui/route-status';
import { routeMessages } from '../src/shared/i18n/route-messages';
import { renderLocalized } from './render-localized';
import { routeCompletedStops, routeMapNodes, routeRoadView, type RouteRoadLeg } from '../src/_pages/route-detail/model/map';
import { decodeRoadPolyline } from '../src/_pages/route-detail/lib/polyline';
import { routeMapFitPadding } from '../src/_pages/route-detail/lib/leaflet-map';
import { routeStopDemoLabel } from '../src/_pages/route-detail/model/point-provenance';
import { RouteMapPointPreview } from '../src/_pages/route-detail/ui/route-map-point';

const routeId = '10000000-0000-4000-8000-000000000001';
const crewId = '10000000-0000-4000-8000-000000000002';
const personId = '10000000-0000-4000-8000-000000000003';
const vehicleId = '10000000-0000-4000-8000-000000000004';
const appointmentId = '10000000-0000-4000-8000-000000000005';
const deliveryId = '10000000-0000-4000-8000-000000000006';
const person = { id: personId, name: 'DEMO Matteo' };
const actions = { busy: null, run: () => Promise.resolve(true) };

void test('Full route retains a visible road extent on a short mobile map while keeping 44px pins clear of its edges', () => {
  const width = 342; const height = 236;
  const [horizontal, vertical] = routeMapFitPadding(width, height);
  // Browser QA: the road occupies 120x136px at the useful zoom, before the old padding forced another zoom out.
  assert.ok(120 + 2 * horizontal <= width);
  assert.ok(136 + 2 * vertical <= height);
  assert.ok(horizontal > 22 && vertical > 22, 'A 44px pin has edge clearance');
  const [smallHorizontal, smallVertical] = routeMapFitPadding(80, 80);
  assert.ok(2 * smallHorizontal < 80 && 2 * smallVertical < 80, 'Small embedded maps retain usable fit space');
});

function fixture(): CrewRoute {
  return {
    id: routeId, version: 1, status: 'published', name: 'DEMO Catania trip',
    draft: { departAt: '2026-11-11T08:00:00Z', startPointId: 'warehouse', endPointId: 'warehouse',
      stops: [{ deliveryId, workMinutes: 30 }], planning: { transferBufferMinutes: 10 } },
    review: { timeline: { departAt: '2026-11-11T08:00:00Z', returnAt: '2026-11-11T10:00:00Z', returnTravelMinutes: 25 } },
    runtime: { departed: null, returning: null, returned: null, aborted: null, cancelled: null, closed: null },
    resources: { crew: { id: crewId, name: 'DEMO Crew' }, vehicle: { id: vehicleId, name: 'DEMO Van', plate: 'DEMO 1' },
      driver: { kind: 'participant', person }, participants: [person], start: { id: 'warehouse', name: 'DEMO warehouse' }, end: { id: 'warehouse', name: 'DEMO warehouse' } },
    routeResponsible: person, nextAppointmentId: appointmentId,
    stops: [{ deliveryId, appointmentId, sequence: 1, pickingName: 'DEMO/OUT/01', customerName: 'DEMO customer',
      address: 'Piazza Duomo', city: 'Catania', entrance: { latitude: 37.5021, longitude: 15.0872 },
      customerWindow: { kind: 'work_end', startsAt: '2026-11-11T08:30:00Z', endsAt: '2026-11-11T10:00:00Z' },
      eta: '2026-11-11T08:30:00Z', workStartAt: '2026-11-11T08:30:00Z', workEndAt: '2026-11-11T09:00:00Z',
      status: 'booked', confirmationStatus: 'awaiting_customer_confirmation', responsibleParticipant: person,
      canStart: false, startBlockerCode: 'ROUTE_DEPARTURE_REQUIRED', skipped: false, reported: false }],
    lines: [11, 12].map((sourceLineId, index) => ({ appointmentId, sourceLineId, orderName: index ? 'Order B' : 'Order A', productName: 'Identical chair', uom: 'unit',
      plannedDeliveryMilli: index ? 500 : 1000, plannedInstallationMilli: 0, plannedCollectionMilli: 0 })),
    capabilities: { canDepart: false, canReturn: false, canMarkReturned: false,
      departBlockerCode: 'CUSTOMER_CONFIRMATION_REQUIRED', returnBlockerCode: null },
  };
}

void test('Crew route contract validates capabilities and keeps identical SKU lines separate', () => {
  const route = crewRouteSchema.parse(fixture());
  assert.deepEqual(route.lines.map((line) => [line.sourceLineId, line.orderName, line.plannedDeliveryMilli]), [[11, 'Order A', 1000], [12, 'Order B', 500]]);
  assert.equal(crewRouteSchema.safeParse({ ...route, capabilities: { ...route.capabilities, canDepart: 'true' } }).success, false);
  assert.equal(crewRouteSchema.safeParse({ ...route, version: -1 }).success, false);
});

void test('previously saved route data keeps operational details without restoring staff notes', () => {
  const route = fixture();
  const [stop] = route.stops;
  assert.ok(stop?.entrance);
  const returnAt = '2026-11-11T10:30:00Z';
  const privateNote = 'Synthetic dispatcher-only note';
  const legacy = {
    ...route, status: 'returned',
    history: [{ reason: privateNote }],
    runtime: { ...route.runtime, returned: { at: returnAt, actualReturnedAt: returnAt, actor: person, note: privateNote },
      skipped: [{ appointmentId: stop.appointmentId, at: returnAt, actor: person, note: privateNote }],
      warehouseReceipts: [{ reason: privateNote }] },
    stops: [{ ...stop, status: 'completed', entrance: { ...stop.entrance, addressKey: 'synthetic-address-identity' } }],
    resources: { ...route.resources, driver: { kind: 'external', name: 'DEMO driver', phone: '+390000000012' } },
    lines: route.lines.map((line) => ({ ...line, declaration: { note: privateNote } })),
  };
  const parsed = crewRouteSchema.parse(legacy);
  assert.deepEqual(parsed.runtime.returned, { at: returnAt, actualReturnedAt: returnAt, actor: { name: person.name } });
  assert.deepEqual(parsed.stops[0]?.entrance, stop.entrance);
  assert.deepEqual(parsed.resources.driver, { kind: 'external', name: 'DEMO driver' });
  assert.doesNotMatch(JSON.stringify(parsed), /"history"|"warehouseReceipts"|"declaration"|Synthetic dispatcher-only note/);
  const html = renderLocalized(createElement(RouteContent, { route: parsed, actions }));
  assert.ok(html.includes(person.name));
  assert.ok(html.includes(routeMessages.en.actualReturn));
  assert.ok(!html.includes(privateNote));
});

void test('route grouping keeps overdue active travel visible and finished future routes out of Upcoming', () => {
  const route = fixture();
  const future: CrewRoute = { ...route, id: vehicleId, draft: { ...route.draft, departAt: '2026-11-12T08:00:00Z' } };
  const returning: CrewRoute = { ...route, id: personId, status: 'returning', draft: { ...route.draft, departAt: '2026-11-09T08:00:00Z' } };
  const returned: CrewRoute = { ...future, id: crewId, status: 'returned' };
  const cancelled: CrewRoute = { ...future, id: appointmentId, status: 'cancelled' };
  const input = [returned, future, route, returning, cancelled];
  const grouped = groupRoutes(input, '2026-11-11T09:00:00Z');
  assert.deepEqual(grouped.active.map(({ id }) => id), [personId, routeId]);
  assert.deepEqual(grouped.upcoming.map(({ id }) => id), [vehicleId]);
  assert.deepEqual(grouped.history.map(({ id }) => id), [crewId, appointmentId]);
  assert.deepEqual(input.map(({ id }) => id), [crewId, vehicleId, routeId, personId, appointmentId]);
});

void test('uncertain return retry keeps its original ID and actual timestamp, while changed input gets a new command', () => {
  let calls = 0;
  const createId = () => { calls += 1; return calls === 1 ? routeId : personId; };
  const first = prepareRouteCommand(null, 'return', 4, '  Delayed report  ', createId, () => '2026-11-11T12:00:00Z');
  const retry = prepareRouteCommand(first, 'return', 4, 'Delayed report', createId, () => '2026-11-11T12:05:00Z');
  assert.equal(retry, first);
  assert.deepEqual(routeReturnSchema.parse(retry.command), { requestId: routeId, version: 4, actualReturnedAt: '2026-11-11T12:00:00Z', note: 'Delayed report' });
  assert.equal(calls, 1);
  const changed = prepareRouteCommand(first, 'return', 5, 'Delayed report', createId, () => '2026-11-11T12:05:00Z');
  assert.equal(changed.command.requestId, personId);
  assert.equal(changed.command.version, 5);
  assert.equal(calls, 2);
});

void test('stop card shows exact orders, work-end window and saved unloading entrance without merging work', () => {
  const route = fixture();
  const stop = route.stops[0];
  assert.ok(stop);
  const html = renderLocalized(createElement(RouteStopCard, { stop, route, next: true }));
  assert.match(html, /Order A/);
  assert.match(html, /Order B/);
  assert.match(html, /1 unit/);
  assert.match(html, /0.5 unit/);
  assert.match(html, /Work completed/);
  assert.match(html, /https:\/\/www\.google\.com\/maps\/dir\/\?api=1&amp;destination=37.5021%2C15.0872&amp;travelmode=driving&amp;dir_action=navigate/);
  assert.match(html, new RegExp(`/visits/${appointmentId}`));
  assert.match(html, /Record departure/);
  assert.match(html, /Unloading entrance/);
  assert.doesNotMatch(html, /Powered by Geoapify/);
});

void test('the next stop appears once above compact lists with Rome ETA and status labels', () => {
  const route = fixture();
  const planned = route.stops[0];
  assert.ok(planned);
  const next = { ...planned, sequence: 2, confirmationStatus: 'customer_confirmed' as const };
  const upcoming = {
    ...planned, deliveryId: '10000000-0000-4000-8000-000000000007', appointmentId: '10000000-0000-4000-8000-000000000008',
    sequence: 3, pickingName: 'DEMO/OUT/02', address: 'Via Etnea', eta: '2026-11-11T09:15:00Z', customerWindow: null,
  };
  const skipped = {
    ...planned, deliveryId: '10000000-0000-4000-8000-000000000009', appointmentId: '10000000-0000-4000-8000-000000000010',
    sequence: 4, pickingName: 'DEMO/OUT/04', address: 'Via Crociferi', eta: null, customerWindow: null,
    status: 'cancelled' as const, skipped: true,
  };
  const past = {
    ...planned, deliveryId: '10000000-0000-4000-8000-000000000011', appointmentId: '10000000-0000-4000-8000-000000000012',
    sequence: 1, pickingName: 'DEMO/OUT/00', address: 'Via Vittorio Emanuele', eta: '2026-11-11T08:00:00Z',
    status: 'completed' as const, confirmationStatus: 'customer_confirmed' as const, reported: true,
  };
  const live: CrewRoute = { ...route, status: 'in_progress', stops: [past, next, upcoming, skipped] };
  const html = renderLocalized(createElement(RouteContent, { route: live, actions }));
  const highlight = html.match(/<article\b[^>]*aria-label="Next stop"[^>]*>[\s\S]*?<\/article>/)?.[0];
  assert.ok(highlight);
  assert.match(highlight, /Piazza Duomo, Catania/);
  assert.match(highlight, /09:30/);
  assert.match(highlight, /Customer confirmed/);
  assert.equal(html.split(`href="/visits/${next.appointmentId}"`).length - 1, 1);

  const summaries = html.match(/<summary\b[^>]*>[\s\S]*?<\/summary>/g) ?? [];
  const upcomingRow = summaries.find((summary) => summary.includes(upcoming.pickingName));
  const skippedRow = summaries.find((summary) => summary.includes(skipped.pickingName));
  const pastRow = summaries.find((summary) => summary.includes(past.pickingName));
  assert.ok(upcomingRow);
  assert.match(upcomingRow, /Via Etnea/);
  assert.match(upcomingRow, /10:15/);
  assert.match(upcomingRow, /Awaiting customer confirmation/);
  assert.ok(skippedRow);
  assert.ok(skippedRow.includes(routeMessages.en.unknown));
  assert.ok(skippedRow.includes(routeMessages.en.skipped));
  assert.ok(pastRow);
  assert.match(pastRow, /09:00/);
  assert.match(pastRow, /Completed/);
  assert.ok(!summaries.some((summary) => summary.includes(next.pickingName)));
});

void test('geocoded route references retain attribution and never claim a confirmed unloading entrance in any locale', () => {
  const original = fixture();
  const geocoding = { provider: 'geoapify', precision: 'building', confidence: 1,
    attribution: 'Synthetic datasource <img src=x onerror=alert(1)>', acceptance: 'automatic' };
  const route = crewRouteSchema.parse({ ...original, stops: original.stops.map((stop) => ({ ...stop, geocoding })) });
  const stop = route.stops[0]; assert.ok(stop);
  assert.deepEqual(stop.geocoding, geocoding);
  for (const locale of ['en', 'it', 'ru', 'uz'] as const) {
    const html = renderLocalized(createElement(RouteStopCard, { stop, route, next: true }), locale);
    assert.ok(html.includes(routeMessages[locale].addressPoint));
    assert.ok(html.includes(routeMessages[locale].addressPointHint));
    assert.ok(!html.includes(`${routeMessages[locale].entrance} ·`));
    assert.match(html, /href="https:\/\/www\.geoapify\.com\/"/);
    assert.match(html, /href="https:\/\/www\.openstreetmap\.org\/copyright"/);
    assert.match(html, /Synthetic datasource &lt;img/);
    assert.doesNotMatch(html, /<img/);
    assert.match(html, /destination=37.5021%2C15.0872&amp;travelmode=driving&amp;dir_action=navigate/);
  }
  for (const invalid of [{ ...geocoding, confidence: 2 }, { ...geocoding, precision: 'exact_entrance' }, { ...geocoding, attribution: 'x'.repeat(2049) }]) {
    assert.equal(crewRouteSchema.safeParse({ ...original, stops: original.stops.map((entry) => ({ ...entry, geocoding: invalid })) }).success, false);
  }
});

void test('Crew keeps validated DEMO labels and public point provenance while real and older stops remain readable', () => {
  const original = fixture();
  const demoLabel = 'DEMO · Catania public reference';
  const route = crewRouteSchema.parse({ ...original, stops: original.stops.map((stop) => ({ ...stop, pointSource: 'public_demo', demoLabel: `  ${demoLabel}  ` })) });
  assert.equal(route.stops[0]?.demoLabel, demoLabel);
  assert.equal(routeMapNodes(route)[1]?.stop?.demoLabel, demoLabel);
  assert.equal(route.stops[0]?.pointSource, 'public_demo');
  assert.equal(crewRouteSchema.safeParse(original).success, true);
  assert.equal(crewRouteSchema.safeParse({ ...original, stops: original.stops.map((stop) => ({ ...stop, demoLabel: null, pointSource: 'confirmed_entrance' })) }).success, true);
  for (const label of ['', 'Customer entrance', 'DEMO · ', `DEMO · ${'x'.repeat(194)}`, 'DEMO · first\nsecond']) {
    assert.equal(crewRouteSchema.safeParse({ ...original, stops: original.stops.map((stop) => ({ ...stop, demoLabel: label })) }).success, false);
  }
});

void test('DEMO point labels override confirmed and geocoded flags in the next stop, list summary and map preview across four locales', () => {
  const original = fixture();
  const demoLabel = 'DEMO · Reference <img src=x onerror=alert(1)>';
  const geocoding = { provider: 'geoapify', precision: 'building', confidence: 1, attribution: 'Incorrect inherited provider', acceptance: 'automatic' };
  const route = crewRouteSchema.parse({ ...original, stops: original.stops.map((stop) => ({ ...stop, pointSource: 'confirmed_entrance', demoLabel, geocoding })) });
  const stop = route.stops[0]; assert.ok(stop);
  const node = routeMapNodes(route)[1]; assert.ok(node);
  assert.equal(routeStopDemoLabel(stop, 'fallback'), demoLabel);
  assert.equal(routeStopDemoLabel({ demoLabel: null, pointSource: 'public_demo' }, 'fallback'), 'fallback');
  assert.equal(routeStopDemoLabel({ demoLabel: null, pointSource: 'confirmed_entrance' }, 'fallback'), null);
  for (const locale of ['en', 'it', 'ru', 'uz'] as const) {
    const next = renderLocalized(createElement(RouteStopCard, { stop, route, next: true }), locale);
    const list = renderLocalized(createElement(RouteStopCard, { stop, route, next: false }), locale);
    const preview = renderLocalized(createElement(RouteMapPointPreview, { selected: node, route, onClose: () => undefined }), locale);
    for (const html of [next, list, preview]) {
      assert.match(html, /DEMO · Reference &lt;img/);
      assert.ok(html.includes(routeMessages[locale].demoPointHint));
      assert.doesNotMatch(html, /<img|Powered by Geoapify|Incorrect inherited provider/);
      assert.ok(!html.includes(`${routeMessages[locale].entrance} ·`));
      assert.ok(!html.includes(routeMessages[locale].addressPointHint));
    }
    const summary = list.match(/<summary\b[^>]*>[\s\S]*?<\/summary>/)?.[0];
    assert.ok(summary?.includes('DEMO · Reference &lt;img'));
    assert.match(next, /destination=37.5021%2C15.0872&amp;travelmode=driving/);
    const screen = renderLocalized(createElement(RouteContent, { route, actions }), locale);
    assert.doesNotMatch(screen, /Powered by Geoapify|Incorrect inherited provider/);
  }
});

void test('the route action dock follows lifecycle and server capabilities', () => {
  const route = fixture();
  const renderActions = (current: CrewRoute) => renderLocalized(createElement(RouteActionPanel, { route: current, actions }));
  const departure = renderActions(route);
  assert.match(departure, /data-route-action-bar/);
  assert.match(departure, /next customer has not confirmed/);
  assert.match(departure, /disabled=""/);
  assert.match(departure, /data-route-action-inline="true"/);

  const readyToDepart = renderActions({ ...route, capabilities: {
    ...route.capabilities, canDepart: true, departBlockerCode: null,
  } });
  assert.match(readyToDepart, /data-route-action-bar/);
  assert.ok(readyToDepart.includes(routeMessages.en.depart));
  assert.doesNotMatch(readyToDepart, /disabled=""/);
  assert.doesNotMatch(readyToDepart, /data-route-action-inline/);

  const inProgress: CrewRoute = { ...route, status: 'in_progress', capabilities: {
    ...route.capabilities, canMarkReturned: true, returnBlockerCode: 'ROUTE_UNFINISHED_STOPS',
  } };
  const blockedReturn = renderActions(inProgress);
  assert.match(blockedReturn, /data-route-action-bar/);
  assert.match(blockedReturn, /Some stops still need a report/);
  assert.match(blockedReturn, /disabled=""/);
  assert.match(blockedReturn, /data-route-action-inline="true"/);
  assert.ok(blockedReturn.includes(routeMessages.en.recordReturn), 'Actual return remains available when a planned report is missing');

  const returning = renderActions({ ...inProgress, status: 'returning', capabilities: {
    ...inProgress.capabilities, returnBlockerCode: null,
  } });
  assert.match(returning, /data-route-action-bar/);
  assert.match(returning, /aria-haspopup="dialog"/);
  assert.ok(returning.includes(routeMessages.en.recordReturn));
  assert.ok(!returning.includes(routeMessages.en.beginReturn));

  const otherParticipant = renderActions({ ...inProgress, status: 'returning', capabilities: {
    ...inProgress.capabilities, canMarkReturned: false, returnBlockerCode: 'ROUTE_RESPONSIBLE_REQUIRED',
  } });
  assert.match(otherParticipant, /data-route-action-bar/);
  assert.match(otherParticipant, /disabled=""/);
  assert.match(otherParticipant, /or assigned driver/);

  const returned = renderActions({ ...route, status: 'returned' });
  assert.doesNotMatch(returned, /data-route-action-bar|<button\b/);
  assert.ok(returned.includes(routeMessages.en.warehouseSeparate));
  assert.equal(renderActions({ ...route, status: 'closed' }), '');
  assert.equal(renderActions({ ...route, status: 'cancelled' }), '');
});

void test('route lifecycle states and action panels render in all four languages', () => {
  const route = fixture();
  const expected = { en: 'Ready for departure', it: 'Pronto alla partenza', ru: 'Ожидает выезда', uz: 'Chiqishni kutmoqda' };
  for (const locale of ['en', 'it', 'ru', 'uz'] as const) {
    const html = renderLocalized(createElement(RouteStatus, { status: 'published' }), locale);
    assert.ok(html.includes(expected[locale]));
    const actionHtml = renderLocalized(createElement(RouteActionPanel, { route, actions }), locale);
    assert.doesNotMatch(actionHtml, /MISSING_MESSAGE|undefined/);
  }
});

void test('driverless routes identify the responsible participant while retaining legacy assigned-driver guidance', () => {
  const original = fixture();
  const legacy = { ...original, capabilities: { ...original.capabilities, departBlockerCode: 'ROUTE_RESPONSIBLE_REQUIRED' } };
  const route = crewRouteSchema.parse({ ...legacy, resources: { ...legacy.resources, driver: { kind: 'none' } } });
  const html = renderLocalized(createElement(RouteActionPanel, { route, actions }));
  assert.match(html, /The route’s responsible participant records this action/);
  assert.doesNotMatch(html, /assigned driver/);
  assert.match(renderLocalized(createElement(RouteActionPanel, { route: legacy, actions })), /or assigned driver/);
});

void test('published map accepts validated saved endpoint points while older route responses remain readable', () => {
  const route = fixture();
  assert.equal(crewRouteSchema.safeParse(route).success, true);
  const endpoint = { ...route.resources.start, point: { latitude: 37.48, longitude: 15.08 },
    pointSource: 'manual', verification: 'operator_confirmed',
    address: { street: 'DEMO warehouse', city: 'Catania', province: null, postalCode: null, country: 'IT' } };
  const saved = crewRouteSchema.parse({ ...route, resources: { ...route.resources, start: endpoint, end: { ...endpoint, point: null, pointSource: 'missing' } } });
  assert.deepEqual(saved.resources.start.point, endpoint.point);
  assert.equal(saved.resources.end.point, null);
  for (const point of [{ latitude: 91, longitude: 15 }, { latitude: 37, longitude: -181 }, { latitude: '37', longitude: 15 }]) {
    assert.equal(crewRouteSchema.safeParse({ ...route, resources: { ...route.resources, start: { ...endpoint, point } } }).success, false);
  }
});

void test('route map retains separate coincident stops and missing coordinates in published order', () => {
  const route = fixture();
  const first = route.stops[0]; assert.ok(first);
  const second = { ...first, sequence: 2, appointmentId: '10000000-0000-4000-8000-000000000007', entrance: null };
  const third = { ...first, sequence: 3, appointmentId: '10000000-0000-4000-8000-000000000008' };
  const current: CrewRoute = { ...route, stops: [third, first, second], resources: { ...route.resources,
    start: { ...route.resources.start, point: { latitude: 37.48, longitude: 15.08 } },
    end: { ...route.resources.end, point: { latitude: 37.48, longitude: 15.08 } },
  } };
  const nodes = routeMapNodes(current);
  assert.deepEqual(nodes.map((node) => node.id), ['start', first.appointmentId, second.appointmentId, third.appointmentId, 'end']);
  assert.deepEqual(current.stops.map((stop) => stop.sequence), [3, 1, 2]);
  assert.equal(nodes[2]?.point, null);
  assert.equal(routeRoadView(current).state, 'unconfigured');
  assert.equal(current.nextAppointmentId, first.appointmentId);
});

void test('route map renders localized unavailable-road disclosure and completion counts without inventing positions', () => {
  const route = fixture();
  const first = route.stops[0]; assert.ok(first);
  const completed = { ...first, appointmentId: '10000000-0000-4000-8000-000000000007', status: 'completed' as const };
  const failed = { ...first, appointmentId: '10000000-0000-4000-8000-000000000008', status: 'failed' as const };
  const current = { ...route, stops: [first, completed, failed] };
  assert.equal(routeCompletedStops(current), 1);
  assert.equal(routeCompletedStops({ ...current, stops: [{ ...completed, skipped: true }, failed] }), 0);
  for (const locale of ['en', 'it', 'ru', 'uz'] as const) {
    const html = renderLocalized(createElement(RouteContent, { route: current, actions }), locale);
    assert.ok(html.includes(routeMessages[locale].road_unconfigured));
    assert.match(html, /<progress[^>]*value="1"[^>]*max="3"/);
    assert.match(html, /tile|OpenStreetMap/);
    assert.doesNotMatch(html, /MISSING_MESSAGE|undefined/);
  }
  const missing = { ...route, stops: [{ ...first, entrance: null }] };
  const html = renderLocalized(createElement(RouteContent, { route: missing, actions }));
  assert.ok(html.includes(routeMessages.en.mapNoPoints));
  assert.doesNotMatch(html, /class="route-map-canvas"/);
  assert.match(html, /destination=Piazza\+Duomo%2C\+Catania&amp;travelmode=driving&amp;dir_action=navigate/);
});

function roadFixture(): CrewRoute {
  const original = fixture();
  const stop = original.stops[0]; assert.ok(stop);
  const stops = [
    { ...stop, status: 'completed', reported: true, entrance: { latitude: 1, longitude: 1 } },
    { ...stop, sequence: 2, appointmentId: '10000000-0000-4000-8000-000000000007', deliveryId: '10000000-0000-4000-8000-000000000008', entrance: { latitude: 2, longitude: 2 } },
  ];
  const point = { latitude: 0, longitude: 0 };
  const ids = ['warehouse', deliveryId, '10000000-0000-4000-8000-000000000008', 'warehouse'];
  const points = [point, { latitude: 1, longitude: 1 }, { latitude: 2, longitude: 2 }, point];
  const geometries = ['??_ibE_ibE', '_ibE_ibE_ibE_ibE', '_seK_seK~reK~reK'];
  return crewRouteSchema.parse({ ...original, version: 4, status: 'in_progress', stops, nextAppointmentId: '10000000-0000-4000-8000-000000000007',
    resources: { ...original.resources, start: { ...original.resources.start, point }, end: { ...original.resources.end, point } },
    road: { status: 'ready', routeVersion: 4, geometryEncoding: 'polyline5', provider: 'osrm', pointsFingerprint: 'a'.repeat(64),
      encodedPolyline: '??_ibE_ibE_ibE_ibE~reK~reK', calculatedAt: '2026-11-18T10:00:00Z', dataVersion: 'DEMO map snapshot',
      attribution: 'DEMO OSM data', distanceMeters: 6000, durationSeconds: 900,
      legs: geometries.map((encodedPolyline, index) => ({ fromPointId: ids[index], toPointId: ids[index + 1], distanceMeters: 2000, durationSeconds: 300, encodedPolyline })),
      waypoints: points.map((point, index) => ({ pointId: ids[index], point, snappedPoint: point, snapDistanceMeters: 0 })),
    },
  });
}

void test('bounded polyline5 decoder matches known coordinates and rejects malformed, overflowing or excessive geometry', () => {
  assert.deepEqual(decodeRoadPolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@'), [
    { latitude: 38.5, longitude: -120.2 }, { latitude: 40.7, longitude: -120.95 }, { latitude: 43.252, longitude: -126.453 },
  ]);
  for (const value of ['', '_', '???', '~~~~~~??', '\u0000???', '_ibE_ibE', '?'.repeat(500_001), '??'.repeat(100_001)]) {
    assert.equal(decodeRoadPolyline(value), null);
  }
});

void test('current road legs keep the exact chain and authoritative next stop distinct from completed travel', () => {
  const route = roadFixture();
  const road = routeRoadView(route);
  assert.equal(road.state, 'ready');
  if (road.state !== 'ready') assert.fail('Expected a matched road route');
  assert.deepEqual(road.legs.map((leg) => leg.state), ['completed', 'next', 'upcoming']);
  assert.deepEqual(road.legs[1]?.points, [{ latitude: 1, longitude: 1 }, { latitude: 2, longitude: 2 }]);
  assert.deepEqual(road.nextLeg, { distanceMeters: 2000, durationSeconds: 300 });
  assert.equal(road.distanceMeters, 6000);
  assert.equal(route.nextAppointmentId, '10000000-0000-4000-8000-000000000007');
  const returning = routeRoadView({ ...route, status: 'returning' });
  assert.equal(returning.state, 'ready');
  if (returning.state === 'ready') assert.deepEqual(returning.legs.map((leg) => leg.state), ['completed', 'upcoming', 'next']);
});

void test('three completed or skipped stops advance the next leg to the fixed return base without changing the published road', () => {
  const original = roadFixture();
  const first = original.stops[0]; const second = original.stops[1];
  const savedRoad = original.road;
  assert.ok(first && second && savedRoad?.status === 'ready');
  const third = { ...second, sequence: 3, deliveryId: '10000000-0000-4000-8000-000000000009',
    appointmentId: '10000000-0000-4000-8000-000000000010', entrance: { latitude: 3, longitude: 3 } };
  const plannedStops = [first, second, third].map((stop) => ({ ...stop, status: 'booked' as const, reported: false, skipped: false }));
  const pointIds = ['warehouse', first.deliveryId, second.deliveryId, third.deliveryId, 'warehouse'];
  const points = [{ latitude: 0, longitude: 0 }, { latitude: 1, longitude: 1 }, { latitude: 2, longitude: 2 },
    { latitude: 3, longitude: 3 }, { latitude: 0, longitude: 0 }];
  const geometries = ['??_ibE_ibE', '_ibE_ibE_ibE_ibE', '_seK_seK_ibE_ibE', '_}hQ_}hQ~|hQ~|hQ'];
  const route = crewRouteSchema.parse({ ...original, stops: plannedStops, nextAppointmentId: first.appointmentId,
    draft: { ...original.draft, stops: plannedStops.map((stop) => ({ deliveryId: stop.deliveryId, workMinutes: 30 })) },
    road: { ...savedRoad, encodedPolyline: '??_ibE_ibE_ibE_ibE_ibE_ibE~|hQ~|hQ', distanceMeters: 7600, durationSeconds: 1140,
      legs: geometries.map((encodedPolyline, index) => ({ fromPointId: pointIds[index], toPointId: pointIds[index + 1],
        distanceMeters: index === 3 ? 1600 : 2000, durationSeconds: index === 3 ? 240 : 300, encodedPolyline })),
      waypoints: points.map((point, index) => ({ pointId: pointIds[index], point, snappedPoint: point, snapDistanceMeters: 0 })),
    },
  });
  const road = route.road; assert.ok(road?.status === 'ready');

  for (const middle of ['completed', 'skipped'] as const) {
    const stages: { completed: number; status: CrewRoute['status']; next: string | null; expected: RouteRoadLeg['state'][] }[] = [
      { completed: 0, status: 'in_progress' as const, next: first.appointmentId, expected: ['next', 'upcoming', 'upcoming', 'upcoming'] },
      { completed: 1, status: 'in_progress' as const, next: second.appointmentId, expected: ['completed', 'next', 'upcoming', 'upcoming'] },
      { completed: 2, status: 'in_progress' as const, next: third.appointmentId, expected: ['completed', middle, 'next', 'upcoming'] },
      { completed: 3, status: 'in_progress' as const, next: null, expected: ['completed', middle, 'completed', 'upcoming'] },
      { completed: 3, status: 'returning' as const, next: null, expected: ['completed', middle, 'completed', 'next'] },
      { completed: 3, status: 'returned' as const, next: null, expected: ['completed', middle, 'completed', 'completed'] },
    ];
    for (const [index, stage] of stages.entries()) {
      const version = route.version + index;
      const current = crewRouteSchema.parse({ ...route, version, status: stage.status, nextAppointmentId: stage.next,
        road: { ...road, routeVersion: version },
        stops: plannedStops.map((stop, position) => position >= stage.completed ? stop
          : { ...stop, status: position === 1 && middle === 'skipped' ? 'cancelled' : 'completed',
            reported: position !== 1 || middle !== 'skipped', skipped: position === 1 && middle === 'skipped' }),
      });
      const before = JSON.stringify(current);
      const nodes = routeMapNodes(current);
      assert.deepEqual(nodes.map((node) => node.stop?.deliveryId ?? node.id), ['start', first.deliveryId, second.deliveryId, third.deliveryId, 'end']);
      assert.deepEqual(nodes.at(-1)?.point, { latitude: 0, longitude: 0 });
      const view = routeRoadView(current);
      assert.equal(view.state, 'ready');
      if (view.state !== 'ready') assert.fail('Expected the unchanged published road');
      assert.deepEqual(view.legs.map((leg) => leg.state), stage.expected);
      assert.deepEqual(view.legs.at(-1)?.points, [{ latitude: 3, longitude: 3 }, { latitude: 0, longitude: 0 }]);
      assert.deepEqual(view.nextLeg, stage.status === 'returning' ? { distanceMeters: 1600, durationSeconds: 240 }
        : stage.next ? { distanceMeters: 2000, durationSeconds: 300 } : null);
      for (const selected of nodes) {
        renderLocalized(createElement(RouteMapPointPreview, { selected, route: current, onClose: () => undefined }));
        assert.deepEqual(routeRoadView(current), view, 'Inspecting any pin must retain the server-selected next stop or return leg');
      }
      assert.equal(JSON.stringify(current), before);
      assert.deepEqual(current.road?.status === 'ready' ? current.road.legs : null, road.legs);
      assert.equal(current.road?.status === 'ready' ? current.road.encodedPolyline : null, road.encodedPolyline);
      const html = renderLocalized(createElement(RouteContent, { route: current, actions }));
      assert.equal(html.match(/class="route-next-stop\b/g)?.length ?? 0, stage.next ? 1 : 0);
      assert.match(html, /11:00/);
    }
  }
});

void test('road result rejects a stale revision, changed point, wrong leg identity and invalid endpoints without a straight-line fallback', () => {
  const route = roadFixture();
  assert.equal(routeRoadView({ ...route, version: 5 }).state, 'stale');
  assert.equal(routeRoadView({ ...route, resources: { ...route.resources, start: { ...route.resources.start, point: { latitude: .01, longitude: 0 } } } }).state, 'stale');
  const road = route.road;
  assert.ok(road?.status === 'ready' && road.legs);
  const wrongOrder = { ...road, legs: [...road.legs].reverse() };
  assert.equal(routeRoadView({ ...route, road: wrongOrder }).state, 'stale');
  assert.equal(routeRoadView({ ...route, road: { ...road, legs: road.legs.map((leg, index) => index === 0 ? { ...leg, encodedPolyline: '_' } : leg) } }).state, 'invalid');
  assert.equal(routeRoadView({ ...route, road: { ...road, legs: road.legs.map((leg, index) => index === 0 ? { ...leg, encodedPolyline: '????' } : leg) } }).state, 'invalid');
  assert.ok(road.waypoints);
  const shifted = (latitude: number) => ({ ...road, waypoints: road.waypoints?.map((waypoint, index) => index === 0
    ? { ...waypoint, snappedPoint: { latitude, longitude: 0 }, snapDistanceMeters: 8 } : waypoint) });
  assert.equal(routeRoadView({ ...route, road: shifted(.00007) }).state, 'ready', 'Accept the same 10 m endpoint tolerance as the backend');
  assert.equal(routeRoadView({ ...route, road: shifted(.0002) }).state, 'invalid');
  const html = renderLocalized(createElement(RouteContent, { route: { ...route, version: 5 }, actions }));
  assert.ok(html.includes(routeMessages.en.road_stale));
  assert.doesNotMatch(html, /6 km|Schematic connections/);
});

void test('road distance and provenance are localized and failures preserve visit navigation without fabricated geometry', () => {
  const route = roadFixture();
  for (const locale of ['en', 'it', 'ru', 'uz'] as const) {
    const html = renderLocalized(createElement(RouteContent, { route, actions }), locale);
    assert.match(html, /OSRM/);
    assert.ok(html.includes(routeMessages[locale].roadEstimateHint));
    assert.ok(html.includes(routeMessages[locale].roadPlanHint));
    assert.match(html, /6 (?:km|км)/);
    assert.match(html, /destination=2%2C2&amp;travelmode=driving/);
    assert.doesNotMatch(html, /Schematic connections|MISSING_MESSAGE/);
  }
  for (const status of ['unconfigured', 'missing_coordinates', 'too_many_stops', 'unavailable', 'no_route', 'snap_too_far'] as const) {
    const current: CrewRoute = { ...route, road: { status, provider: 'osrm' } };
    assert.deepEqual(routeRoadView(current), { state: status });
    const html = renderLocalized(createElement(RouteContent, { route: current, actions }));
    assert.ok(html.includes(routeMessages.en[`road_${status}`]));
    assert.match(html, /destination=2%2C2&amp;travelmode=driving/);
    assert.doesNotMatch(html, /6 km|Schematic connections/);
  }
});
