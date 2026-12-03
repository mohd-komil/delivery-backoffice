import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { z } from 'zod';
import { rows } from '../src/database/database';
import { createDelivery } from '../src/domain/model';
import { destinationAddressKey, DestinationDemoLabelSchema } from '../src/domain/destination-address';
import { DeliveryPoints } from '../src/operations/delivery-points';
import { testDeliveryStore } from './support/delivery-store';
import { apiDocument } from '../src/openapi';
import { DeliveryMap, DeliveryMapSchema } from '../src/routing/delivery-map';
import { AddressGeocoding } from '../src/routing/geocoding';
import { GeoapifyClient } from '../src/routing/geoapify-client';
import { ClearEntranceInputSchema, ConfirmEntranceInputSchema, EntranceResponseSchema } from '../src/routing/entrances';
import { GoogleRoads } from '../src/routing/google-maps';
import { RouteJobsSchema, RoutePreviewSchema } from '../src/routing/http-contracts';
import { RouteOperationsSchema } from '../src/routing/lifecycle-contracts';
import { CrewRouteSchema } from '../src/routing/crew-route-contracts';
import { encodeRoadPolyline } from '../src/routing/road-geometry';
import { RoadRouting } from '../src/routing/roads';
import { DeliveryDetail, lifecycleFixture } from './support/route-lifecycle-fixture';

const demoLabel = 'DEMO · Piazza San Francesco d’Assisi 3';
const publicPoint = { latitude: 37.5025956, longitude: 15.0843868 };

class SwitchableRoads extends RoadRouting {
  enabled = false;
  override get localEnabled() { return this.enabled; }
}

function localRoads() {
  const request: typeof fetch = (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    assert.equal(url.origin, 'http://osrm:5000');
    const raw = url.pathname.split('/').at(-1)?.split(';').map((pair) => pair.split(',').map(Number));
    const points = z.array(z.tuple([z.number(), z.number()])).parse(raw).map(([longitude, latitude]) => ({ latitude, longitude }));
    const legs = points.slice(1).map((to, index) => {
      const from = points[index]; assert.ok(from);
      return { distance: 100, duration: 60, steps: [{ geometry: encodeRoadPolyline([from,
        { latitude: (from.latitude + to.latitude) / 2 + .00002, longitude: (from.longitude + to.longitude) / 2 }, to]) }] };
    });
    return Promise.resolve(Response.json({ code: 'Ok', waypoints: points.map(({ latitude, longitude }) => ({ location: [longitude, latitude], distance: 0 })),
      routes: [{ distance: legs.length * 100, duration: legs.length * 60, geometry: encodeRoadPolyline(points), legs }] }));
  };
  return new SwitchableRoads(new GoogleRoads({ settings: undefined, compute: () => { throw new Error('No paid routing calls'); } }), {
    settings: { ROAD_ROUTING_PROVIDER: 'osrm', OSRM_BASE_URL: 'http://osrm:5000' }, fetch: request,
  });
}

void test('DEMO destination labels and version-guarded reset have explicit strict HTTP contracts', () => {
  assert.equal(DestinationDemoLabelSchema.parse(demoLabel), demoLabel);
  for (const value of ['Real entrance', 'DEMO · ', 'demo · reference', 'DEMO · a\nb', 'DEMO · ' + 'a'.repeat(201)]) {
    assert.equal(DestinationDemoLabelSchema.safeParse(value).success, false);
  }
  const base = { addressKey: 'a'.repeat(64), deliveryVersion: 1, version: null, point: publicPoint, confirmed: true };
  assert.ok(ConfirmEntranceInputSchema.safeParse({ ...base, demoLabel }).success);
  assert.ok(ConfirmEntranceInputSchema.safeParse({ ...base, demoLabel: null }).success);
  assert.equal(ConfirmEntranceInputSchema.safeParse({ ...base, note: 'unrecorded demo note' }).success, false);
  assert.equal(ClearEntranceInputSchema.safeParse({ addressKey: base.addressKey, deliveryVersion: 1, version: 1, reason: '' }).success, false);
  assert.equal(ClearEntranceInputSchema.safeParse({ addressKey: base.addressKey, deliveryVersion: 1, version: null, reason: 'Reset' }).success, false);
  const operation = z.object({ security: z.array(z.record(z.string(), z.array(z.string()))), responses: z.record(z.string(), z.unknown()) })
    .parse(apiDocument().paths['/deliveries/{id}/entrance']?.['delete']);
  assert.deepEqual(operation.security, [{ session: [] }]);
  assert.ok(operation.responses['200']);
});

void test('the additive demo column preserves old entrance inserts and old client confirmations', async () => {
  const h = await lifecycleFixture();
  try {
    const f = await h.fixture({ count: 1 }); const delivery = f.deliveries[0]; assert.ok(delivery);
    const [column] = await rows(h.database.source.manager, z.object({ nullable: z.literal('YES'), defaultValue: z.null() }),
      `SELECT is_nullable AS nullable,column_default AS "defaultValue" FROM information_schema.columns
       WHERE table_schema=$1 AND table_name='destination_entrance' AND column_name='demo_label'`, [h.schema]);
    assert.ok(column);
    await h.database.source.query(`INSERT INTO destination_entrance(source_instance,source_customer_id,address_key,latitude,longitude,version,confirmed_by_id,confirmed_by_name)
      VALUES($1,$2,$3,$4,$5,7,$6,'Legacy operator')`, [h.schema, delivery.source.customer.id, destinationAddressKey(delivery.source.customer),
      publicPoint.latitude, publicPoint.longitude, randomUUID()]);
    const before = EntranceResponseSchema.parse(await h.ok(`/deliveries/${delivery.id}/entrance`));
    assert.equal(before.entrance?.demoLabel, null); assert.equal(before.entrance?.version, 7);
    const updated = EntranceResponseSchema.parse(await h.ok(`/deliveries/${delivery.id}/entrance`, { method: 'PATCH', body: {
      addressKey: before.addressKey, deliveryVersion: before.deliveryVersion, version: 7, point: publicPoint, confirmed: true,
    } }));
    assert.equal(updated.entrance?.demoLabel, null); assert.equal(updated.entrance?.version, 8);
    const jobs = RouteJobsSchema.parse(await h.ok('/routes/jobs'));
    assert.equal(jobs.jobs.find(({ deliveryId }) => deliveryId === delivery.id)?.entranceConfirmed, true);
    await assert.rejects(h.database.source.query('UPDATE destination_entrance SET demo_label=$1 WHERE source_instance=$2', ['Not a DEMO label', h.schema]),
      /destination_entrance_demo_label_check/);
    assert.deepEqual((await h.detail(delivery.id)).delivery, delivery);
  } finally { await h.close(); }
});

void test('legacy in-progress roads gain truthful shared DEMO points without changing facts; reset/recreate rejects stale ABA writes', async () => {
  const roads = localRoads();
  const h = await lifecycleFixture({ roads });
  try {
    const f = await h.fixture({ count: 3 });
    for (const delivery of f.deliveries) {
      delete delivery.routePoint;
      await testDeliveryStore(h.database).save(h.database.source.manager, delivery);
    }
    const third = f.deliveries[2]; assert.ok(third);
    const shared = createDelivery({ ...third.source, pickingId: 990001, pickingName: 'DEMO/SHARED/DESTINATION' }, randomUUID());
    await h.database.source.query('INSERT INTO delivery(id,source_instance,source_id,version,data) VALUES($1,$2,$3,$4,$5::jsonb)',
      [shared.id, h.schema, 990001, shared.version, JSON.stringify(shared)]);
    const initial = RoutePreviewSchema.parse(await h.ok('/routes/preview', { method: 'POST', body: f.draft }));
    const contexts = new Map(initial.pointContexts.map(({ pointId, point, addressKey }) => [pointId, { point, addressKey }]));
    const chain = [f.draft.startPointId, ...f.draft.stops.map(({ deliveryId }) => deliveryId), f.draft.endPointId];
    f.draft.manualEstimates = chain.slice(1).map((toPointId, index) => {
      const fromPointId = chain[index]; const from = fromPointId ? contexts.get(fromPointId) : undefined; const to = contexts.get(toPointId);
      assert.ok(fromPointId && from && to); return { fromPointId, toPointId, minutes: 1, context: { from, to } };
    });
    const route = await h.publish(f); const first = route.stops[0]; assert.ok(first);
    await h.confirm(first.deliveryId, first.appointmentId);
    const departed = CrewRouteSchema.parse(await h.ok(`/crew/routes/${route.id}/depart`, { method: 'POST', cookie: f.cookie,
      body: { version: route.version, requestId: randomUUID() } }));
    const departureOperations = RouteOperationsSchema.parse(await h.ok(`/routes/${route.id}/operations`));
    assert.equal(departed.version, 2); assert.equal(departureOperations.review.road, undefined);
    const beforeDeliveries = await Promise.all(f.deliveries.map(({ id }) => h.detail(id)));
    const sharedBefore = await h.detail(shared.id);
    roads.enabled = true;
    const missing = CrewRouteSchema.parse(await h.ok(`/crew/routes/${route.id}`, { cookie: f.cookie }));
    assert.equal(missing.road?.status, 'missing_coordinates');
    for (const [index, stop] of departed.stops.entries()) {
      const input = EntranceResponseSchema.parse(await h.ok(`/deliveries/${stop.deliveryId}/entrance`));
      const command = { addressKey: input.addressKey, deliveryVersion: input.deliveryVersion, version: null,
        point: { latitude: publicPoint.latitude + index * .001, longitude: publicPoint.longitude }, confirmed: true, demoLabel };
      if (index === 0) {
        assert.equal((await h.request(`/deliveries/${stop.deliveryId}/entrance`, { method: 'PATCH', cookie: '', body: command })).status, 401);
        assert.equal((await h.request(`/deliveries/${stop.deliveryId}/entrance`, { method: 'PATCH', cookie: f.cookie, body: command })).status, 401);
        assert.equal((await h.request(`/deliveries/${stop.deliveryId}/entrance`, { method: 'PATCH', origin: 'https://untrusted.example', body: command })).status, 403);
        assert.equal((await h.request(`/deliveries/${stop.deliveryId}/entrance`, { method: 'PATCH', body: { ...command, demoLabel: 'Real entrance' } })).status, 400);
      }
      const saved = EntranceResponseSchema.parse(await h.ok(`/deliveries/${stop.deliveryId}/entrance`, { method: 'PATCH', body: command }));
      assert.equal(saved.entrance?.demoLabel, demoLabel); assert.equal(saved.entrance?.version, 1);
    }
    const ready = CrewRouteSchema.parse(await h.ok(`/crew/routes/${route.id}`, { cookie: f.cookie }));
    const readyOperations = RouteOperationsSchema.parse(await h.ok(`/routes/${route.id}/operations`));
    assert.equal(ready.road?.status, 'ready');
    if (ready.road?.status !== 'ready') throw new Error('Expected legacy road projection');
    assert.equal(ready.road.routeVersion, 2); assert.equal(ready.version, 2);
    assert.equal(ready.nextAppointmentId, departed.nextAppointmentId);
    assert.deepEqual(ready.review, departed.review); assert.deepEqual(ready.runtime, departed.runtime);
    assert.deepEqual(readyOperations.draft.stops.map(({ workFingerprint }) => workFingerprint),
      departureOperations.draft.stops.map(({ workFingerprint }) => workFingerprint));
    assert.ok(ready.stops.every(({ pointSource, demoLabel: label }) => pointSource === 'public_demo' && label === demoLabel));
    assert.deepEqual(ready.stops.map(({ eta, workStartAt, workEndAt, status }) => ({ eta, workStartAt, workEndAt, status })),
      departed.stops.map(({ eta, workStartAt, workEndAt, status }) => ({ eta, workStartAt, workEndAt, status })));
    const jobs = RouteJobsSchema.parse(await h.ok('/routes/jobs'));
    assert.equal(jobs.jobs.find(({ deliveryId }) => deliveryId === shared.id)?.demoLabel, demoLabel);
    assert.equal(jobs.jobs.find(({ deliveryId }) => deliveryId === shared.id)?.entranceConfirmed, false);
    const store = testDeliveryStore(h.database); const points = new DeliveryPoints(store);
    assert.equal((await points.confirmedFor(f.deliveries)).size, 0);
    const map = DeliveryMapSchema.parse(await new DeliveryMap(store, points,
      new AddressGeocoding(store, new GeoapifyClient({ settings: null }))).get({}));
    assert.equal(map.markers.find(({ deliveryId }) => deliveryId === shared.id)?.pointSource, 'public_demo');
    assert.equal(map.markers.find(({ deliveryId }) => deliveryId === shared.id)?.demoLabel, demoLabel);
    const firstEntrance = EntranceResponseSchema.parse(await h.ok(`/deliveries/${first.deliveryId}/entrance`));
    const pinPreview = RoutePreviewSchema.parse(await h.ok('/routes/preview', { method: 'POST', body: { ...readyOperations.draft,
      stops: readyOperations.draft.stops.map((stop) => stop.deliveryId === first.deliveryId ? { ...stop, pin: {
        latitude: 37.6, longitude: 15.1, addressKey: firstEntrance.addressKey } } : stop) } }));
    assert.deepEqual(pinPreview.pointContexts.find(({ pointId }) => pointId === first.deliveryId)?.point, publicPoint);
    assert.equal(pinPreview.jobs[0]?.entranceConfirmed, false); assert.equal(pinPreview.jobs[0]?.demoLabel, demoLabel);
    const omitted = EntranceResponseSchema.parse(await h.ok(`/deliveries/${first.deliveryId}/entrance`, { method: 'PATCH', body: {
      addressKey: firstEntrance.addressKey, deliveryVersion: firstEntrance.deliveryVersion, version: 1, point: publicPoint, confirmed: true } }));
    assert.equal(omitted.entrance?.demoLabel, demoLabel);
    const ordinary = EntranceResponseSchema.parse(await h.ok(`/deliveries/${first.deliveryId}/entrance`, { method: 'PATCH', body: {
      addressKey: firstEntrance.addressKey, deliveryVersion: firstEntrance.deliveryVersion, version: omitted.entrance?.version,
      point: publicPoint, confirmed: true, demoLabel: null } }));
    assert.equal(ordinary.entrance?.demoLabel, null);
    const sharedEntrance = EntranceResponseSchema.parse(await h.ok(`/deliveries/${shared.id}/entrance`));
    const reset = { addressKey: sharedEntrance.addressKey, deliveryVersion: sharedEntrance.deliveryVersion, version: 1, reason: 'DEMO reset to original absence' };
    assert.equal((await h.request(`/deliveries/${shared.id}/entrance`, { method: 'DELETE', cookie: '', body: reset })).status, 401);
    assert.equal((await h.request(`/deliveries/${shared.id}/entrance`, { method: 'DELETE', body: { ...reset, reason: '' } })).status, 400);
    const cleared = EntranceResponseSchema.parse(await h.ok(`/deliveries/${shared.id}/entrance`, { method: 'DELETE', body: reset }));
    assert.equal(cleared.entrance, null);
    assert.equal(CrewRouteSchema.parse(await h.ok(`/crew/routes/${route.id}`, { cookie: f.cookie })).road?.status, 'missing_coordinates');
    const thirdEntrance = EntranceResponseSchema.parse(await h.ok(`/deliveries/${third.id}/entrance`));
    const recreate = { addressKey: thirdEntrance.addressKey, deliveryVersion: thirdEntrance.deliveryVersion, version: null,
      point: { latitude: publicPoint.latitude + .002, longitude: publicPoint.longitude }, confirmed: true, demoLabel };
    const recreated = EntranceResponseSchema.parse(await h.ok(`/deliveries/${third.id}/entrance`, { method: 'PATCH', body: recreate }));
    assert.equal(recreated.entrance?.version, 3, 'Clear consumes a revision; recreate must not reuse old version 1');
    assert.equal((await h.request(`/deliveries/${third.id}/entrance`, { method: 'PATCH', body: { ...recreate, version: 1 } })).status, 409);
    assert.equal((await h.request(`/deliveries/${third.id}/entrance`, { method: 'DELETE', body: { ...reset, deliveryVersion: thirdEntrance.deliveryVersion } })).status, 409);
    const revisions = await rows(h.database.source.manager, z.object({ revision: z.number().int() }), `SELECT (details->>'version')::int AS revision
      FROM audit WHERE delivery_id=ANY($1::uuid[]) AND action IN ('destination_entrance.confirmed','destination_entrance.cleared') ORDER BY revision`, [[third.id, shared.id]]);
    assert.deepEqual(revisions.map(({ revision }) => revision), [1, 2, 3]);
    const afterDeliveries = await Promise.all(f.deliveries.map(({ id }) => h.detail(id)));
    assert.deepEqual(afterDeliveries.map(({ delivery }) => delivery), beforeDeliveries.map(({ delivery }) => delivery));
    assert.deepEqual((await h.detail(shared.id)).delivery, sharedBefore.delivery, 'Shared Pickings keep source/work/facts untouched');
    const final = CrewRouteSchema.parse(await h.ok(`/crew/routes/${route.id}`, { cookie: f.cookie }));
    assert.equal(final.road?.status, 'ready'); assert.equal(final.version, 2);
    assert.deepEqual(final.review, departed.review); assert.deepEqual(final.runtime, departed.runtime);
    assert.equal(DeliveryDetail.parse(await h.ok(`/deliveries/${first.deliveryId}`)).delivery.version, beforeDeliveries[0]?.delivery.version);
  } finally { await h.close(); }
});
