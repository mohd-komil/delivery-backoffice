import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { GoogleRoads } from '../src/routing/google-maps';
import { computeOsrmMatrix, computeOsrmRoute, OsrmBaseUrlSchema } from '../src/routing/osrm';
import { decodeRoadPolyline, encodeRoadPolyline } from '../src/routing/road-geometry';
import { RoadRouting } from '../src/routing/roads';

const points = [{ latitude: 38.5, longitude: -120.2 }, { latitude: 40.7, longitude: -120.95 }, { latitude: 43.252, longitude: -126.453 }];
const polyline = '_p~iF~ps|U_ulLnnqC_mqNvxq`@';
function response() {
  return { code: 'Ok', data_version: '2032-11-18T00:00:00Z',
    waypoints: points.map(({ latitude, longitude }) => ({ location: [longitude, latitude], distance: 0 })),
    routes: [{ distance: 3000, duration: 185, geometry: polyline, legs: [0, 1].map((index) => ({
      distance: index === 0 ? 1000 : 2000, duration: index === 0 ? 65 : 120,
      steps: [{ geometry: encodeRoadPolyline(points.slice(index, index + 2)) }],
    })) }],
  };
}

void test('bounded polyline5 handles the published reference and rejects malformed geometry', () => {
  assert.deepEqual(decodeRoadPolyline(polyline), points);
  assert.equal(encodeRoadPolyline(points), polyline);
  for (const invalid of ['', '_', '<html>', '~'.repeat(30), 'x'.repeat(500001)]) assert.throws(() => decodeRoadPolyline(invalid));
  assert.throws(() => decodeRoadPolyline(encodeRoadPolyline([{ latitude: 91, longitude: 0 }])));
});

void test('local OSRM receives only ordered coordinates and returns validated per-leg roads and metrics', async () => {
  const requests: Request[] = [];
  const request: typeof fetch = (input, init) => { requests.push(new Request(input, init)); return Promise.resolve(Response.json(response())); };
  const road = await computeOsrmRoute('http://osrm:5000', points, { fetch: request });
  assert.equal(requests.length, 1);
  const sent = requests[0]; assert.ok(sent);
  const url = new URL(sent.url);
  assert.equal(url.origin, 'http://osrm:5000');
  assert.equal(url.pathname, '/route/v1/driving/-120.2,38.5;-120.95,40.7;-126.453,43.252');
  assert.equal(url.searchParams.get('steps'), 'true');
  assert.equal(url.searchParams.get('geometries'), 'polyline');
  assert.equal(url.searchParams.get('alternatives'), 'false');
  assert.equal(sent.redirect, 'error');
  assert.deepEqual(road.legs.map(({ distanceMeters, durationSeconds }) => ({ distanceMeters, durationSeconds })), [
    { distanceMeters: 1000, durationSeconds: 65 }, { distanceMeters: 2000, durationSeconds: 120 },
  ]);
  assert.equal(road.distanceMeters, 3000); assert.equal(road.durationSeconds, 185);
  assert.deepEqual(decodeRoadPolyline(road.legs[1]?.encodedPolyline ?? ''), points.slice(1));
  assert.deepEqual(road.waypoints.map(({ snappedPoint }) => snappedPoint), points);
  for (const invalid of ['https://router.project-osrm.org', 'http://public.example.test', 'http://user:secret@osrm:5000', 'http://osrm:5000/private', 'http://osrm:5000?target=other']) {
    assert.equal(OsrmBaseUrlSchema.safeParse(invalid).success, false);
  }
});

void test('OSRM rejects incomplete legs, remote snapping, malformed geometry, provider failures and response overflow', async () => {
  const failures: [unknown, string][] = [
    [{ code: 'NoRoute' }, 'no_route'], [{ code: 'NoSegment' }, 'snap_too_far'],
    [{ ...response(), routes: [] }, 'unavailable'],
    [{ ...response(), waypoints: response().waypoints.slice(1) }, 'unavailable'],
    [{ ...response(), routes: [{ ...response().routes[0], legs: response().routes[0]?.legs.slice(1) }] }, 'unavailable'],
    [{ ...response(), routes: [{ ...response().routes[0], geometry: '<html>' }] }, 'unavailable'],
    [{ ...response(), routes: [{ ...response().routes[0], duration: -1 }] }, 'unavailable'],
    [{ ...response(), routes: [{ ...response().routes[0], legs: [...(response().routes[0]?.legs ?? [])].reverse() }] }, 'unavailable'],
    [{ ...response(), waypoints: response().waypoints.map((point, index) => index === 1 ? { ...point, distance: 501 } : point) }, 'snap_too_far'],
    [{ ...response(), waypoints: response().waypoints.map((point, index) => index === 1 ? { ...point, location: [-110, 40] } : point) }, 'snap_too_far'],
  ];
  for (const [body, reason] of failures) {
    const request: typeof fetch = () => Promise.resolve(Response.json(body));
    await assert.rejects(computeOsrmRoute('http://osrm:5000', points, { fetch: request }), { reason });
  }
  await assert.rejects(computeOsrmRoute('http://osrm:5000', points, { fetch: () => Promise.resolve(new Response('sensitive upstream detail', { status: 503 })) }), { reason: 'unavailable', message: 'Local road calculation could not be completed' });
  await assert.rejects(computeOsrmRoute('http://osrm:5000', points, { fetch: () => Promise.resolve(new Response('x'.repeat(8 * 1024 * 1024 + 1))) }), { reason: 'unavailable' });
});

void test('local provider reuses point/order/version-keyed bounded results and keeps missing geometry explicit', async () => {
  let calls = 0; let now = Date.parse('2032-11-18T09:00:00Z');
  const request: typeof fetch = () => { calls++; return Promise.resolve(Response.json(response())); };
  const google = new GoogleRoads({ settings: undefined, compute: () => { throw new Error('Google must never be called'); } });
  const service = new RoadRouting(google, { settings: { ROAD_ROUTING_PROVIDER: 'osrm', OSRM_BASE_URL: 'http://osrm:5000', ROAD_ROUTING_DATA_VERSION: 'test-graph' }, fetch: request, now: () => now });
  const ids = ['start', 'first', 'return'];
  const coordinates = new Map(ids.flatMap((id, index) => { const point = points[index]; return point ? [[id, point] as const] : []; }));
  const [road, simultaneous] = await Promise.all([service.calculate(ids, coordinates), service.calculate(ids, coordinates)]);
  assert.equal(calls, 1); assert.deepEqual(road, simultaneous); assert.equal(road.status, 'ready');
  if (road.status !== 'ready') throw new Error('Expected local road');
  assert.equal(road.provider, 'osrm'); assert.equal(road.dataVersion, 'test-graph');
  assert.deepEqual(road.legs?.map(({ fromPointId, toPointId }) => [fromPointId, toPointId]), [['start', 'first'], ['first', 'return']]);
  await service.calculate(ids, coordinates); assert.equal(calls, 1);
  assert.equal((await service.calculate(['start', 'unknown'], coordinates)).status, 'missing_coordinates'); assert.equal(calls, 1);
  now += 31 * 60_000;
  const refreshed = await service.calculate(ids, coordinates); assert.equal(calls, 2);
  assert.equal(refreshed.status === 'ready' ? refreshed.pointsFingerprint : '', road.pointsFingerprint);
  assert.notEqual(refreshed.status === 'ready' ? refreshed.calculatedAt : '', road.calculatedAt);
  await service.calculate(ids, coordinates, new Map(), road); assert.equal(calls, 2, 'Published road snapshots remain reusable after process cache expiry');
  const newerGraph = new RoadRouting(google, { settings: { ROAD_ROUTING_PROVIDER: 'osrm', OSRM_BASE_URL: 'http://osrm:5000', ROAD_ROUTING_DATA_VERSION: 'replacement-graph' },
    fetch: () => { throw new Error('Frozen publication must not call a newer graph'); } });
  assert.deepEqual(await newerGraph.calculate(ids, coordinates, new Map(), road), road);
  await service.calculate(ids, coordinates, new Map([['first', { point: points[1] ?? null, addressKey: 'c'.repeat(64) }]]), road);
  assert.equal(calls, 3, 'Changed destination context cannot reuse a saved road');
  await service.calculate([...ids].reverse(), coordinates, new Map(), road);
  assert.equal(calls, 4, 'A changed order cannot reuse a saved road');
});

void test('OSRM keeps coincident zero-length legs and one-point arrival steps for the full 30-stop draft limit', async () => {
  const first = points[0]; assert.ok(first);
  const coincident = Array.from({ length: 32 }, () => ({ ...first }));
  const body = { code: 'Ok', waypoints: coincident.map(({ longitude, latitude }) => ({ location: [longitude, latitude], distance: 0 })),
    routes: [{ distance: 0, duration: 0, geometry: encodeRoadPolyline(coincident), legs: coincident.slice(1).map(() => ({
      distance: 0, duration: 0, steps: [{ geometry: encodeRoadPolyline([first]) }],
    })) }] };
  const road = await computeOsrmRoute('http://osrm:5000', coincident, { fetch: () => Promise.resolve(Response.json(body)) });
  assert.equal(road.legs.length, 31);
  assert.equal(road.distanceMeters, 0); assert.equal(road.durationSeconds, 0);
  assert.deepEqual(decodeRoadPolyline(road.legs[0]?.encodedPolyline ?? ''), [first, first]);
  const service = new RoadRouting(new GoogleRoads({ settings: undefined }), { settings: { ROAD_ROUTING_PROVIDER: 'osrm', OSRM_BASE_URL: 'http://osrm:5000' },
    fetch: () => { throw new Error('The stop limit must be checked before a provider call'); } });
  assert.equal((await service.calculate(Array.from({ length: 33 }, (_, index) => String(index)), new Map())).status, 'too_many_stops');
});

void test('local table matrix preserves directed durations and rejects incomplete or non-road matrices', async () => {
  const body = { code: 'Ok', durations: [[0, 10, 20], [11, 0, null], [30, 40, 0]],
    sources: response().waypoints, destinations: response().waypoints };
  const requests: URL[] = [];
  const request: typeof fetch = (input) => { requests.push(new URL(input instanceof Request ? input.url : String(input))); return Promise.resolve(Response.json(body)); };
  assert.deepEqual(await computeOsrmMatrix('http://osrm:5000', points, { fetch: request }), body.durations);
  assert.equal(requests[0]?.searchParams.get('annotations'), 'duration');
  const invalid: unknown = { ...body, durations: [[0]] };
  await assert.rejects(computeOsrmMatrix('http://osrm:5000', points, { fetch: () => Promise.resolve(Response.json(invalid)) }), { reason: 'unavailable' });
  assert.ok(z.array(z.array(z.number().nullable())).safeParse(body.durations).success);
});

void test('explicit none and local OSRM never invoke a configured Google provider', async () => {
  let googleCalls = 0;
  const google = new GoogleRoads({ settings: { browserKey: 'test-browser', routesKey: 'test-server' },
    compute: () => { googleCalls++; throw new Error('Unexpected paid provider call'); } });
  const disabled = new RoadRouting(google, { settings: { ROAD_ROUTING_PROVIDER: 'none' } });
  assert.equal(disabled.configured, false); assert.equal(disabled.provider, null); assert.equal(disabled.googleEnabled, false);
  assert.equal((await disabled.calculate(['a', 'b'], new Map([['a', points[0] ?? { latitude: 0, longitude: 0 }], ['b', points[1] ?? { latitude: 0, longitude: 0 }]]))).status, 'unconfigured');
  const local = new RoadRouting(google, { settings: { ROAD_ROUTING_PROVIDER: 'osrm', OSRM_BASE_URL: 'http://osrm:5000' },
    fetch: () => Promise.resolve(Response.json(response())) });
  await local.calculate(['a', 'b', 'c'], new Map(points.map((point, index) => [['a', 'b', 'c'][index] ?? '', point])));
  assert.equal(googleCalls, 0); assert.equal(local.provider, 'osrm'); assert.equal(local.googleEnabled, false);
});
