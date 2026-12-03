import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { z } from 'zod';
import { GoogleRoads } from '../src/routing/google-maps';
import { RoadRouting } from '../src/routing/roads';
import { encodeRoadPolyline } from '../src/routing/road-geometry';
import { RouteDetailSchema, RoutePreviewSchema, RouteSuggestionSchema } from '../src/routing/http-contracts';
import { RouteAmendReviewSchema, RouteOperationsSchema, RouteRevisionSchema } from '../src/routing/lifecycle-contracts';
import { CrewRouteSchema } from '../src/routing/crew-route-contracts';
import { EntranceResponseSchema } from '../src/routing/entrances';
import { PublicationReviewSchema, PublicationSummarySchema } from '../src/routing/publication-contracts';
import { CrewVisitDetailSchema } from '../src/crew/contracts';
import { routeJob } from '../src/routing/service';
import { DeliveryDetail, lifecycleFixture } from './support/route-lifecycle-fixture';

void test('local roads cross authenticated preview, publication, Crew snapshots and amendment without source writes', async () => {
  let calls = 0; let unavailable = false;
  const request: typeof fetch = (input) => {
    calls++;
    if (unavailable) return Promise.resolve(new Response('', { status: 503 }));
    const url = new URL(input instanceof Request ? input.url : String(input));
    assert.equal(url.origin, 'http://osrm:5000');
    const coordinates = z.array(z.tuple([z.number(), z.number()])).parse(url.pathname.split('/').at(-1)?.split(';').map((pair) => pair.split(',').map(Number)));
    const points = coordinates.map(([longitude, latitude]) => ({ latitude, longitude }));
    const waypoints = coordinates.map((location) => ({ location, distance: 0 }));
    const legs = points.slice(1).map((to, index) => {
      const from = points[index]; if (!from) throw new Error('Missing source test point');
      const via = { latitude: (from.latitude + to.latitude) / 2 + .0001, longitude: (from.longitude + to.longitude) / 2 };
      return { distance: 1000, duration: 90, steps: [{ geometry: encodeRoadPolyline([from, via, to]) }] };
    });
    return Promise.resolve(Response.json({ code: 'Ok', data_version: '2032-11-18T00:00:00Z', waypoints,
      routes: [{ distance: legs.length * 1000, duration: legs.length * 90, geometry: encodeRoadPolyline(points), legs }] }));
  };
  let now = Date.now();
  const roads = new RoadRouting(new GoogleRoads({ settings: undefined, compute: () => { throw new Error('No Google calls permitted'); } }), {
    settings: { ROAD_ROUTING_PROVIDER: 'osrm', OSRM_BASE_URL: 'http://osrm:5000', ROAD_ROUTING_DATA_VERSION: 'owned-test-graph' }, fetch: request, now: () => now,
  });
  const h = await lifecycleFixture({ roads });
  try {
    const fixture = await h.fixture();
    assert.ok(fixture.draft.planning);
    fixture.draft.planning.availabilityMode = 'shared_calendar';
    for (const person of fixture.draft.planning.participantAvailability) for (const interval of person.workingIntervals) {
      await h.ok('/planning/calendar', { method: 'POST', body: { ...interval, personId: person.participantId,
        kind: 'shift', timeZone: 'Europe/Rome', sourceReference: 'Owned road test roster', note: '',
        requestId: randomUUID(), reason: 'Verify the reviewed road also survives shared-calendar departure checks' } });
    }
    assert.equal((await h.request('/routes/preview', { method: 'POST', cookie: '', body: fixture.draft })).status, 401);
    const preview = RoutePreviewSchema.parse(await h.ok('/routes/preview', { method: 'POST', body: fixture.draft }));
    assert.equal(preview.road?.status, 'ready');
    assert.equal(preview.timeline.travelMinutes, 6);
    assert.ok(preview.timeline.stops.every(({ travelSource }) => travelSource === 'osrm'));
    const first = fixture.deliveries[0]; assert.ok(first);
    const manual = { ...fixture.draft, manualEstimates: [{ fromPointId: fixture.draft.startPointId, toPointId: first.id, minutes: 7 }] };
    const manualPreview = RoutePreviewSchema.parse(await h.ok('/routes/preview', { method: 'POST', body: manual }));
    assert.equal(manualPreview.timeline.stops[0]?.travelSource, 'manual');
    assert.equal(manualPreview.timeline.stops[0]?.travelMinutes, 7);
    assert.equal(manualPreview.road?.status, 'ready');
    now += 31 * 60_000;
    const refreshed = RoutePreviewSchema.parse(await h.ok('/routes/preview', { method: 'POST', body: fixture.draft }));
    assert.equal(refreshed.feasibility.fingerprint, preview.feasibility.fingerprint, 'Calculation timestamps do not invalidate an unchanged review');
    assert.notEqual(refreshed.road?.status === 'ready' ? refreshed.road.calculatedAt : '', preview.road?.status === 'ready' ? preview.road.calculatedAt : '');
    const route = await h.publish(fixture);
    const revision = RouteRevisionSchema.parse(await h.ok(`/routes/${route.id}/revisions/1`));
    assert.equal(revision.data.review.road?.status, 'ready');
    const beforeReads = calls;
    const state = CrewRouteSchema.parse(await h.ok(`/crew/routes/${route.id}`, { cookie: fixture.cookie }));
    assert.equal(state.road?.status, 'ready');
    if (state.road?.status !== 'ready') throw new Error('Expected frozen published road');
    assert.equal(state.road.routeVersion, state.version);
    assert.deepEqual(state.road.waypoints?.map(({ pointId }) => pointId), [fixture.draft.startPointId, ...state.stops.map(({ deliveryId }) => deliveryId), fixture.draft.endPointId]);
    await h.ok(`/crew/routes/${route.id}`, { cookie: fixture.cookie });
    assert.equal(calls, beforeReads, 'Repeated map reads reuse the reviewed road');
    const entrance = EntranceResponseSchema.parse(await h.ok(`/deliveries/${first.id}/entrance`));
    await h.ok(`/deliveries/${first.id}/entrance`, { method: 'PATCH', body: { addressKey: entrance.addressKey,
      deliveryVersion: entrance.deliveryVersion, version: null, point: { latitude: 37.501, longitude: 15.086 }, confirmed: true } });
    const afterEntrance = CrewRouteSchema.parse(await h.ok(`/crew/routes/${route.id}`, { cookie: fixture.cookie }));
    assert.notDeepEqual(afterEntrance.stops[0]?.entrance, state.stops[0]?.entrance);
    assert.equal(afterEntrance.road?.status, 'unavailable', 'A changed entrance must not mix fresh point metadata with the frozen road');
    assert.equal(afterEntrance.capabilities.departBlockerCode, 'ROUTE_ROAD_REVIEW_REQUIRED');
    const afterEntranceOperations = RouteOperationsSchema.parse(await h.ok(`/routes/${route.id}/operations`));
    assert.deepEqual(afterEntranceOperations.review.road, revision.data.review.road, 'Original road evidence remains in the versioned publication');
    const blockedDeparture = await h.request(`/crew/routes/${route.id}/depart`, { method: 'POST', cookie: fixture.cookie,
      body: { version: state.version, requestId: randomUUID() } });
    assert.equal(blockedDeparture.status, 409);
    assert.equal(z.object({ code: z.string() }).parse(blockedDeparture.data).code, 'ROUTE_ROAD_REVIEW_REQUIRED');
    const command = { version: state.version, reason: 'Review changed entrance and the street route', confirmNotDeparted: true, confirmNotLoaded: true,
      plan: afterEntranceOperations.draft, responsibleParticipants: state.stops.map(({ appointmentId }) => ({ appointmentId, participantId: fixture.participant.id })) };
    const review = RouteAmendReviewSchema.parse(await h.ok(`/routes/${route.id}/amend-review`, { method: 'POST', body: command }));
    const amended = RouteOperationsSchema.parse(await h.ok(`/routes/${route.id}/amend`, { method: 'POST', body: { ...command,
      requestId: randomUUID(), fingerprint: review.fingerprint, acknowledgeEstimates: true } }));
    assert.equal(amended.road?.status, 'ready');
    assert.notDeepEqual(amended.stops[0]?.entrance, state.stops[0]?.entrance);
    assert.notEqual(amended.road?.status === 'ready' ? amended.road.pointsFingerprint : '', state.road.pointsFingerprint);
    assert.deepEqual(await h.ok(`/routes/${route.id}/revisions/1`), revision);
    now += 31 * 60_000; unavailable = true;
    const failed = RoutePreviewSchema.parse(await h.ok('/routes/preview', { method: 'POST', body: amended.draft }));
    assert.equal(failed.road?.status, 'unavailable');
    assert.equal(failed.timeline.travelMinutes, null, 'A failed road provider must never silently become a straight-line travel estimate');
    assert.equal(failed.feasibility.status, 'insufficient_data');
    assert.ok(failed.feasibility.findings.some(({ code }) => code === 'road_unavailable'));
    const retained = CrewRouteSchema.parse(await h.ok(`/crew/routes/${route.id}`, { cookie: fixture.cookie }));
    assert.equal(retained.version, amended.version);
    assert.deepEqual(retained.road, CrewRouteSchema.parse(amended).road, 'Provider outage does not rewrite published execution facts or roads');
    const firstStop = retained.stops[0]; assert.ok(firstStop);
    await h.confirm(firstStop.deliveryId, firstStop.appointmentId);
    const beforeDepart = calls;
    const departed = CrewRouteSchema.parse(await h.ok(`/crew/routes/${route.id}/depart`, { method: 'POST', cookie: fixture.cookie,
      body: { version: retained.version, requestId: randomUUID() } }));
    assert.equal(departed.status, 'in_progress');
    assert.equal(calls, beforeDepart, 'Departure reuses its matching reviewed road even after cache expiry and service outage');
    assert.equal(departed.road?.status === 'ready' ? departed.road.routeVersion : null, departed.version);
    const activeEntrance = EntranceResponseSchema.parse(await h.ok(`/deliveries/${first.id}/entrance`));
    await h.ok(`/deliveries/${first.id}/entrance`, { method: 'PATCH', body: { addressKey: activeEntrance.addressKey,
      deliveryVersion: activeEntrance.deliveryVersion, version: activeEntrance.entrance?.version ?? null, point: { latitude: 37.502, longitude: 15.087 }, confirmed: true } });
    const corrected = CrewRouteSchema.parse(await h.ok(`/crew/routes/${route.id}`, { cookie: fixture.cookie }));
    assert.equal(corrected.road?.status, 'unavailable');
    assert.deepEqual(corrected.stops[0]?.entrance, { latitude: 37.502, longitude: 15.087 });
    assert.equal(corrected.stops[0]?.canStart, true, 'A correction during execution must not introduce an unsupported in-progress amendment requirement');
    assert.equal((await h.start(firstStop.appointmentId, fixture.cookie)).status, 'in_progress');
    const outsider = await h.person('Outside road access');
    assert.equal((await h.request(`/crew/routes/${route.id}`, { cookie: await h.login(outsider.login ?? '') })).status, 404);
  } finally { await h.close(); }
});

void test('a failed candidate street route after a valid matrix remains insufficient data and does not claim an improvement', async () => {
  let routeCalls = 0;
  const roads = new RoadRouting(new GoogleRoads({ settings: undefined, compute: () => { throw new Error('No Google calls permitted'); } }), {
    settings: { ROAD_ROUTING_PROVIDER: 'osrm', OSRM_BASE_URL: 'http://osrm:5000' },
    fetch: (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const coordinates = z.array(z.tuple([z.number(), z.number()])).parse(url.pathname.split('/').at(-1)?.split(';').map((pair) => pair.split(',').map(Number)));
      const points = coordinates.map(([longitude, latitude]) => ({ latitude, longitude }));
      const waypoints = coordinates.map((location) => ({ location, distance: 0 }));
      if (url.pathname.startsWith('/table/')) return Promise.resolve(Response.json({ code: 'Ok',
        durations: [[0, 600, 60], [60, 0, 600], [600, 60, 0]], sources: waypoints, destinations: waypoints }));
      if (++routeCalls > 1) return Promise.resolve(new Response('', { status: 503 }));
      const legs = points.slice(1).map((to, index) => {
        const from = points[index]; assert.ok(from);
        return { distance: 1000, duration: 90, steps: [{ geometry: encodeRoadPolyline([from, to]) }] };
      });
      return Promise.resolve(Response.json({ code: 'Ok', waypoints, routes: [{ distance: legs.length * 1000,
        duration: legs.length * 90, geometry: encodeRoadPolyline(points), legs }] }));
    },
  });
  const h = await lifecycleFixture({ roads });
  try {
    const fixture = await h.fixture();
    const initial = RoutePreviewSchema.parse(await h.ok('/routes/preview', { method: 'POST', body: fixture.draft }));
    for (const stop of fixture.draft.stops) {
      const delivery = fixture.deliveries.find(({ id }) => id === stop.deliveryId);
      const timing = initial.timeline.stops.find(({ deliveryId }) => deliveryId === stop.deliveryId);
      assert.ok(delivery && timing?.workStartAt && timing.workEndAt);
      const booked = DeliveryDetail.parse(await h.ok(`/deliveries/${delivery.id}/appointments`, { method: 'POST', body: {
        version: delivery.version, requestId: randomUUID(), startsAt: timing.workStartAt, endsAt: timing.workEndAt, workLines: fixture.workLines,
      } }));
      const appointment = booked.delivery.appointments[0]; assert.ok(appointment);
      const assigned = DeliveryDetail.parse(await h.ok(`/deliveries/${delivery.id}/appointments/${appointment.id}/assign`, { method: 'POST', body: {
        version: booked.delivery.version, requestId: randomUUID(), crewIds: [fixture.crew.id], templateIds: [fixture.template.id],
        staffing: [{ crewId: fixture.crew.id, participantIds: [fixture.participant.id, fixture.colleague.id] }],
      } }));
      stop.appointmentId = appointment.id;
      stop.workFingerprint = routeJob(assigned.delivery, undefined, appointment.id).workFingerprint;
    }
    const result = RouteSuggestionSchema.parse(await h.ok('/routes/suggest-order', { method: 'POST', body: {
      ...fixture.draft, objective: 'travel_minutes',
    } }));
    assert.equal(routeCalls, 2, `${result.status}: ${result.explanation}; ${result.current.feasibility.findings.map(({ code }) => code).join(',')}`);
    assert.equal(result.current.road?.status, 'ready');
    assert.equal(result.status, 'insufficient_data');
    assert.equal(result.suggested, null);
    assert.deepEqual(result.deliveryIds, fixture.draft.stops.map(({ deliveryId }) => deliveryId));
    assert.match(result.explanation, /could not be confirmed/);
  } finally { await h.close(); }
});

void test('reviewed manual travel remains publishable with acknowledgement when local roads are missing or unavailable', async () => {
  const roads = new RoadRouting(new GoogleRoads({ settings: undefined, compute: () => { throw new Error('No Google calls permitted'); } }), {
    settings: { ROAD_ROUTING_PROVIDER: 'osrm', OSRM_BASE_URL: 'http://osrm:5000' },
    fetch: () => Promise.resolve(new Response('', { status: 503 })),
  });
  const h = await lifecycleFixture({ roads });
  try {
    for (const missingCoordinates of [false, true]) {
      const fixture = await h.fixture({ count: 1 });
      if (missingCoordinates) for (const delivery of fixture.deliveries) {
        delete delivery.routePoint;
        await h.database.source.query('UPDATE delivery SET data=$2::jsonb WHERE id=$1', [delivery.id, JSON.stringify(delivery)]);
      }
      const unknown = RoutePreviewSchema.parse(await h.ok('/routes/preview', { method: 'POST', body: fixture.draft }));
      const expectedStatus = missingCoordinates ? 'missing_coordinates' : 'unavailable';
      assert.equal(unknown.road?.status, expectedStatus);
      assert.equal(unknown.feasibility.status, 'insufficient_data');
      const contexts = new Map(unknown.pointContexts.map(({ pointId, point, addressKey }) => [pointId, { point, addressKey }]));
      const chain = [fixture.draft.startPointId, ...fixture.draft.stops.map(({ deliveryId }) => deliveryId), fixture.draft.endPointId];
      fixture.draft.manualEstimates = chain.slice(1).map((toPointId, index) => {
        const fromPointId = chain[index]; const from = fromPointId ? contexts.get(fromPointId) : undefined; const to = contexts.get(toPointId);
        assert.ok(fromPointId && from && to);
        return { fromPointId, toPointId, minutes: 8, context: { from, to } };
      });
      const saved = RouteDetailSchema.parse(await h.ok('/routes', { method: 'POST', body: { ...fixture.draft, requestId: randomUUID() } }));
      const input = { version: saved.version, stops: fixture.deliveries.map(({ id: deliveryId }) => ({ mode: 'create', deliveryId,
        responsibleParticipantId: fixture.participant.id, workLines: fixture.workLines, templateIds: [fixture.template.id] })) };
      const review = PublicationReviewSchema.parse(await h.ok(`/routes/${saved.id}/publication-review`, { method: 'POST', body: input }));
      assert.equal(review.road?.status, expectedStatus);
      assert.equal(review.feasibility.status, 'feasible_estimate');
      assert.equal(review.timeline.travelMinutes, 16);
      assert.equal(review.timeline.stops[0]?.travelSource, 'manual');
      assert.equal(review.timeline.returnTravelSource, 'manual');
      const command = { ...input, fingerprint: review.fingerprint, acknowledgeEstimates: false, requestId: randomUUID() };
      const unacknowledged = await h.request(`/routes/${saved.id}/publish`, { method: 'POST', body: command });
      assert.equal(unacknowledged.status, 409);
      assert.equal(z.object({ code: z.string() }).parse(unacknowledged.data).code, 'ROUTE_ESTIMATE_ACK_REQUIRED');
      const published = PublicationSummarySchema.parse(await h.ok(`/routes/${saved.id}/publish`, { method: 'POST', body: {
        ...command, acknowledgeEstimates: true, requestId: randomUUID(),
      } }));
      const state = CrewRouteSchema.parse(await h.ok(`/crew/routes/${published.id}`, { cookie: fixture.cookie }));
      const operations = RouteOperationsSchema.parse(await h.ok(`/routes/${published.id}/operations`));
      assert.equal(operations.review.road?.status, expectedStatus);
      assert.equal(state.road?.status, expectedStatus);
      assert.equal(operations.review.timeline.travelMinutes, 16);
      const pending = CrewVisitDetailSchema.parse(await h.ok(`/crew/visits/${state.stops[0]?.appointmentId}`, { cookie: fixture.cookie }));
      assert.equal(pending.status, 'booked');
    }
  } finally { await h.close(); }
});
