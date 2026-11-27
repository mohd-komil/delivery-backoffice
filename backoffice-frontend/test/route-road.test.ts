import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { decodeRoutePolyline, routeRoadPaths, routeRoadSchema } from '../src/lib/route-road';
import { ApiFixture, domHarness } from './refresh-fixtures';
import type { RouteCanvasPoint } from '../src/lib/route-leaflet-map';

const encoded = '_p~iF~ps|U_ulLnnqC_mqNvxq`@';
const start = { key: 'start', pointId: 'depot-a', point: { latitude: 38.5, longitude: -120.2 } };
const end = { key: 'return', pointId: 'depot-b', point: { latitude: 43.252, longitude: -126.453 } };
const road = routeRoadSchema.parse({ status: 'ready', provider: 'osrm', geometryEncoding: 'polyline5', encodedPolyline: encoded,
  distanceMeters: 1234, durationSeconds: 321, pointsFingerprint: 'a'.repeat(64), calculatedAt: '2026-11-18T09:00:00Z', dataVersion: 'test-road-graph', attribution: 'OpenStreetMap',
  legs: [{ fromPointId: 'depot-a', toPointId: 'depot-b', encodedPolyline: encoded, distanceMeters: 1234, durationSeconds: 321 }],
  waypoints: [{ pointId: 'depot-a', point: start.point, snappedPoint: start.point, snapDistanceMeters: 0 }, { pointId: 'depot-b', point: end.point, snappedPoint: end.point, snapDistanceMeters: 0 }],
});

void test('bounded polyline5 decoder preserves every street vertex and rejects invalid input', () => {
  assert.deepEqual(decodeRoutePolyline(encoded), [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]);
  for (const invalid of ['', '?', 'éé', '~~~~~~~~~~~~', '??'.repeat(100_001)]) assert.throws(() => decodeRoutePolyline(invalid));
  assert.throws(() => routeRoadSchema.parse({ status: 'ready', encodedPolyline: encoded, durationSeconds: -1 }));
  assert.throws(() => routeRoadSchema.parse({ status: 'ready', encodedPolyline: encoded, geometryEncoding: 'polyline6' }));
});

void test('road geometry is used only for its exact ordered points and a complete valid leg chain', () => {
  const result = routeRoadPaths(road, [start, end]);
  assert.equal(result?.length, 1);
  assert.deepEqual(result?.[0]?.coordinates, [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]);
  assert.equal(routeRoadPaths(road, [end, start]), null);
  assert.equal(routeRoadPaths(road, [start, { ...end, point: { ...end.point, latitude: 43 } }]), null);
  assert.equal(routeRoadPaths(road, [start, { ...end, point: null }]), null);
  assert.equal(routeRoadPaths({ status: 'ready', encodedPolyline: encoded, legs: [] }, [start, end]), null);
  assert.equal(routeRoadPaths({ status: 'ready', encodedPolyline: encoded, legs: [{ fromPointId: 'wrong', toPointId: 'depot-b', encodedPolyline: encoded, distanceMeters: 1, durationSeconds: 1 }] }, [start, end]), null);
  assert.equal(routeRoadPaths({ status: 'no_route', provider: 'osrm' }, [start, end]), null);
  assert.equal(routeRoadPaths({ status: 'snap_too_far', provider: 'osrm' }, [start, end]), null);
  assert.ok(routeRoadPaths({ status: 'ready', encodedPolyline: encoded }, [start, end]), 'Older recorded road responses remain readable');
});

void test('snapped geometry uses the server ten-metre endpoint tolerance: eight metres passes and twenty-two fails', () => {
  assert.ok(road.status === 'ready' && road.waypoints);
  const near = routeRoadSchema.parse({ ...road, waypoints: road.waypoints.map((point, index) => index !== 1 ? point : {
    ...point, snappedPoint: { ...point.snappedPoint, latitude: point.snappedPoint.latitude + 0.000072 }, snapDistanceMeters: 8,
  }) });
  const far = routeRoadSchema.parse({ ...road, waypoints: road.waypoints.map((point, index) => index !== 1 ? point : {
    ...point, snappedPoint: { ...point.snappedPoint, latitude: point.snappedPoint.latitude + 0.000198 }, snapDistanceMeters: 22,
  }) });
  assert.ok(routeRoadPaths(near, [start, end]));
  assert.equal(routeRoadPaths(far, [start, end]), null);
});

void test('road source, distance, time and unavailable states render in four languages without a provider call', async () => {
  assert.ok(road.status === 'ready');
  const api = new ApiFixture(); const page = await domHarness(api);
  const points: RouteCanvasPoint[] = [{ ...start, label: 'Depot A', kind: 'start', badge: 'S' },
    { key: 'visit', pointId: 'visit', label: 'First customer', kind: 'stop', badge: '1', point: start.point },
    { ...end, label: 'Depot B', kind: 'return', badge: 'R' }];
  const uiRoad = { ...road,
    legs: [{ fromPointId: 'depot-a', toPointId: 'visit', encodedPolyline: '_p~iF~ps|U??', distanceMeters: 0, durationSeconds: 0 },
      { fromPointId: 'visit', toPointId: 'depot-b', encodedPolyline: encoded, distanceMeters: 1234, durationSeconds: 321 }],
    waypoints: [{ pointId: 'depot-a', point: start.point, snappedPoint: start.point, snapDistanceMeters: 0 },
      { pointId: 'visit', point: start.point, snappedPoint: start.point, snapDistanceMeters: 0 },
      { pointId: 'depot-b', point: end.point, snappedPoint: end.point, snapDistanceMeters: 0 }],
  };
  try {
    const { RouteWorkspaceMap } = await import('../src/components/route-workspace-map');
    for (const locale of ['en', 'it', 'ru', 'uz'] as const) {
      await page.render(createElement(RouteWorkspaceMap, { points, selectedKey: 'start', onSelect: () => undefined, road: uiRoad }), locale);
      assert.equal(page.container.querySelector('[data-road-status]')?.getAttribute('data-road-status'), 'ready');
      assert.match(page.container.textContent ?? '', /OSRM · OpenStreetMap/);
      assert.match(page.container.textContent ?? '', /test-road-graph/);
      assert.match(page.container.textContent ?? '', /1[,.]2/);
      assert.match(page.container.textContent ?? '', /5[,.]4/);
      assert.doesNotMatch(page.container.textContent ?? '', /Dashed lines|Пунктир|Schema approssimativo/);
      await page.render(createElement(RouteWorkspaceMap, { points, selectedKey: 'start', onSelect: () => undefined, road: { ...uiRoad, routeVersion: 1 }, routeVersion: 2 }), locale);
      assert.equal(page.container.querySelector('[data-road-status]')?.getAttribute('data-road-status'), 'invalid_geometry');
      assert.doesNotMatch(page.container.textContent ?? '', /test-road-graph/);
      await page.render(createElement(RouteWorkspaceMap, { points, selectedKey: 'start', onSelect: () => undefined, road: uiRoad, roadLoading: true }), locale);
      assert.equal(page.container.querySelector('[data-road-status]')?.getAttribute('data-road-status'), 'loading');
      assert.doesNotMatch(page.container.textContent ?? '', /test-road-graph/);
      await page.render(createElement(RouteWorkspaceMap, { points, selectedKey: 'start', onSelect: () => undefined, road: { status: 'no_route', provider: 'osrm' } }), locale);
      assert.equal(page.container.querySelector('[data-road-status]')?.getAttribute('data-road-status'), 'no_route');
      assert.doesNotMatch(page.container.textContent ?? '', /test-road-graph/);
    }
    assert.equal(api.calls.length, 0, 'The browser consumes backend results and never calls a routing provider');
  } finally { await page.close(); }
});

void test('an empty draft has no road error or calculation status; real failures remain visible after adding a stop', async () => {
  const api = new ApiFixture(); const page = await domHarness(api);
  const departure: RouteCanvasPoint = { ...start, label: 'Departure', kind: 'start', badge: 'S' };
  const returning: RouteCanvasPoint = { ...end, label: 'Return', kind: 'return', badge: 'R' };
  const depots = [departure, returning];
  try {
    const { RouteWorkspaceMap } = await import('../src/components/route-workspace-map');
    await page.render(createElement(RouteWorkspaceMap, { points: depots, selectedKey: 'start', onSelect: () => undefined }));
    assert.equal(page.container.querySelector('[data-road-status]')?.getAttribute('data-road-status'), 'empty');
    assert.doesNotMatch(page.container.textContent ?? '', /Street route unavailable|Calculating the street route|road routing service is not configured/);
    await page.render(createElement(RouteWorkspaceMap, { points: depots, selectedKey: 'start', onSelect: () => undefined, road, roadLoading: true }));
    assert.equal(page.container.querySelector('[data-road-status]')?.getAttribute('data-road-status'), 'empty');
    assert.doesNotMatch(page.container.textContent ?? '', /Calculating the street route|test-road-graph|OSRM/);
    const visit: RouteCanvasPoint = { key: 'visit', label: 'Customer', badge: '1', kind: 'stop', point: start.point };
    await page.render(createElement(RouteWorkspaceMap, { points: [departure, visit, returning], selectedKey: 'visit', onSelect: () => undefined, road: { status: 'unavailable', provider: 'osrm' } }));
    assert.match(page.container.textContent ?? '', /Street route unavailable/);
    assert.equal(api.calls.length, 0);
  } finally { await page.close(); }
});
