import assert from 'node:assert/strict';
import test from 'node:test';
import { mountRouteLeafletMap, routeMarkerAnchor, type RouteCanvasPoint } from '../src/lib/route-leaflet-map';
import { routeRoadPaths } from '../src/lib/route-road';
import { ApiFixture, domHarness } from './refresh-fixtures';

const location = { latitude: 37.5, longitude: 15.1 };
const depot: RouteCanvasPoint = { key: 'start', label: 'Depot', badge: 'S', kind: 'start', point: location };
const first: RouteCanvasPoint = { ...depot, key: 'first', kind: 'stop', badge: '1', label: '<img src=x onerror=alert(1)>' };
const second: RouteCanvasPoint = { ...first, key: 'second', badge: '2', label: 'Second order at the same address' };
const end: RouteCanvasPoint = { ...depot, key: 'return', kind: 'return', badge: 'R' };

void test('missing road data never invents connecting lines and coincident points remain individually selectable', () => {
  const missing: RouteCanvasPoint = { ...first, key: 'missing', point: null };
  const remote: RouteCanvasPoint = { ...second, key: 'remote', point: { latitude: 38, longitude: 15.5 } };
  assert.equal(routeRoadPaths(undefined, [depot, first, remote, end]), null);
  assert.equal(routeRoadPaths({ status: 'ready', encodedPolyline: '_p~iF~ps|U_ulLnnqC_mqNvxq`@' }, [depot, first, missing, remote, end]), null);
  const coincident = [depot, first, second, end];
  assert.equal(new Set(coincident.map((point) => JSON.stringify(routeMarkerAnchor(coincident, point)))).size, 4);
});

void test('free Leaflet map selects both co-located orders, escapes labels and preserves its view on Refresh', async () => {
  const page = await domHarness(new ApiFixture());
  let mounted: ReturnType<typeof mountRouteLeafletMap> | undefined;
  const leaflet = await import('leaflet');
  const svg = Object.getOwnPropertyDescriptor(leaflet.Browser, 'svg');
  Object.defineProperty(leaflet.Browser, 'svg', { configurable: true, value: true });
  try {
    const element = page.dom.window.document.createElement('div');
    Object.defineProperties(element, { clientWidth: { value: 640 }, clientHeight: { value: 440 } });
    page.container.append(element);
    const selected: string[] = [];
    mounted = mountRouteLeafletMap(element, leaflet, (key) => selected.push(key), () => undefined);
    const points = [depot, first, second, end];
    mounted.update(points, first.key);
    const markers = Array.from(element.querySelectorAll('.route-canvas-pin'));
    assert.equal(markers.length, 4);
    assert.equal(element.querySelector('img[src="x"]'), null);
    assert.equal(markers.filter((node) => node.getAttribute('aria-pressed') === 'true').length, 1);
    for (const label of [first.label, second.label]) {
      const marker = markers.find((node) => node.getAttribute('aria-label') === label);
      assert.ok(marker instanceof page.dom.window.HTMLElement);
      marker.click();
    }
    assert.deepEqual(selected, [first.key, second.key]);
    const firstMarker = markers[1];
    assert.ok(firstMarker);
    mounted.zoomIn();
    const view = element.querySelector('.leaflet-map-pane')?.getAttribute('style');
    mounted.update(structuredClone(points), second.key);
    assert.equal(element.querySelector('.route-canvas-pin[aria-label="Depot"]'), markers[0]);
    assert.equal(element.querySelector('.leaflet-map-pane')?.getAttribute('style'), view);
    assert.equal(element.querySelector('script[src*="google"]'), null);
    assert.match(element.querySelector('.leaflet-control-attribution')?.textContent ?? '', /OpenStreetMap/);
    assert.equal(element.querySelector('.leaflet-overlay-pane path'), null, 'Without road data no schematic line may appear');
    mounted.update(points, second.key, { status: 'ready', provider: 'osrm', encodedPolyline: '_p~iF~ps|U_ulLnnqC_mqNvxq`@' });
    assert.ok(element.querySelector('.leaflet-overlay-pane path'));
    assert.equal(element.querySelector('.leaflet-overlay-pane path[stroke-dasharray]'), null, 'Road paths use solid geometry');
    mounted.update(points, second.key, null);
    assert.equal(element.querySelector('.leaflet-overlay-pane path'), null, 'A stale or failed new request removes the earlier road');
  } finally {
    mounted?.destroy();
    if (svg) Object.defineProperty(leaflet.Browser, 'svg', svg);
    await page.close();
  }
});
