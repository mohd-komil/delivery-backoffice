import assert from 'node:assert/strict';
import test from 'node:test';
import { PlanningLocationSchema } from '../src/planning/location-contracts';
import { RouteResourceLocationSchema, routeResourceLocation } from '../src/routing/map-points';

const location = PlanningLocationSchema.parse({
  id: 'test-departure', name: 'Published departure', version: 2, kind: 'warehouse',
  address: { street: 'Test street 1', city: 'Catania', province: 'CT', postalCode: '95100', country: 'IT' },
  point: { latitude: 37.515, longitude: 15.083 },
  unloadingEntrance: { point: { latitude: 37.516, longitude: 15.084 }, note: 'Published loading entrance' },
  coordinateSource: 'manual', verification: 'operator_confirmed', enabled: true, demo: false,
  updatedAt: '2032-11-18T09:00:00.000Z', updatedBy: null, confirmedAt: null, confirmedBy: null,
});

void test('published map locations preserve independent snapshots and unloading-point provenance', () => {
  const before = structuredClone(location);
  assert.deepEqual(routeResourceLocation(location.id, location), {
    id: location.id, name: 'Published departure', point: { latitude: 37.516, longitude: 15.084 },
    pointSource: 'unloading_entrance', verification: 'operator_confirmed', address: location.address,
  });
  assert.deepEqual(location, before);
  const addressPoint = { ...location, unloadingEntrance: null, verification: 'unverified' as const };
  assert.equal(routeResourceLocation(location.id, addressPoint).pointSource, 'manual');
  assert.equal(routeResourceLocation(location.id, addressPoint).verification, 'unverified');
  assert.deepEqual(routeResourceLocation(location.id, addressPoint).point, { latitude: 37.515, longitude: 15.083 });
});

void test('legacy map locations use only known demo endpoints; missing current coordinates stay missing', () => {
  const legacy = routeResourceLocation('demo-start-catania', undefined);
  assert.deepEqual(legacy.point, { latitude: 37.5154798, longitude: 15.0834923 });
  assert.equal(legacy.pointSource, 'public_demo');
  assert.equal(legacy.verification, 'unverified');
  assert.deepEqual(routeResourceLocation('unknown-warehouse', undefined), {
    id: 'unknown-warehouse', name: 'unknown-warehouse', point: null, pointSource: 'missing', verification: 'unknown',
  });
  const noCoordinates = { ...location, id: 'demo-start-catania', point: null, unloadingEntrance: null };
  assert.equal(routeResourceLocation(noCoordinates.id, noCoordinates).point, null);
  assert.equal(routeResourceLocation(noCoordinates.id, noCoordinates).pointSource, 'missing');
  assert.equal(routeResourceLocation('different-warehouse', location).point, null);
  assert.ok(RouteResourceLocationSchema.safeParse({ id: 'legacy', name: 'Legacy' }).success);
  assert.ok(!RouteResourceLocationSchema.safeParse({ ...legacy, point: { latitude: 91, longitude: 15 } }).success);
});
