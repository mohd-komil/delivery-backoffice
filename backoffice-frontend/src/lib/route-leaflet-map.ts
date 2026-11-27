import type * as Leaflet from 'leaflet';
import { openStreetMapTiles } from './open-street-map';
import { installReducedMotionMapKeys } from './leaflet-reduced-motion';
import { routeRoadPaths, type RouteRoad } from './route-road';

export type RouteCanvasPoint = {
  key: string;
  label: string;
  badge: string;
  kind: 'start' | 'stop' | 'return';
  pointId?: string;
  progress?: 'completed' | 'next' | 'pending';
  demoLabel?: string | null;
  point: { latitude: number; longitude: number } | null;
};

export function routeMarkerAnchor(points: readonly RouteCanvasPoint[], item: RouteCanvasPoint): [number, number] {
  const group = points.filter(({ point }) => point && point.latitude === item.point?.latitude && point.longitude === item.point?.longitude);
  if (group.length < 2) return [16, 16];
  const index = group.findIndex(({ key }) => key === item.key);
  const columns = Math.ceil(Math.sqrt(group.length));
  const rows = Math.ceil(group.length / columns);
  return [16 - (index % columns - (columns - 1) / 2) * 38, 16 - (Math.floor(index / columns) - (rows - 1) / 2) * 38];
}

export function mountRouteLeafletMap(element: HTMLElement, leaflet: typeof Leaflet, onSelect: (key: string) => void, onTileError: (failed: boolean) => void) {
  const map = leaflet.map(element, {
    zoomControl: false, keyboard: true, scrollWheelZoom: false, inertia: false,
    zoomAnimation: false, fadeAnimation: false, markerZoomAnimation: false, minZoom: 3, maxZoom: 19,
  });
  const removeKeys = installReducedMotionMapKeys(element, map);
  const tiles = openStreetMapTiles(leaflet).addTo(map);
  const failedTiles = new Set<string>();
  const tileKey = ({ x, y, z }: Leaflet.Coords) => `${z}/${x}/${y}`;
  tiles.on('tileerror', (event: Leaflet.TileErrorEvent) => { failedTiles.add(tileKey(event.coords)); onTileError(true); });
  const clearTileError = (event: Leaflet.TileEvent) => { failedTiles.delete(tileKey(event.coords)); onTileError(failedTiles.size > 0); };
  tiles.on('tileload', clearTileError); tiles.on('tileunload', clearTileError);
  const drawings = leaflet.layerGroup().addTo(map);
  const roadLines = leaflet.layerGroup().addTo(map);
  const markers = new Map<string, Leaflet.Marker>();
  let current: readonly RouteCanvasPoint[] = [];
  let signature = '';
  let geometry = '';
  let roadSignature = '';
  let fittedRoad = '';
  let roadCoordinates: [number, number][] = [];
  let selected = '';
  let initialized = false;

  function fit() {
    const locations: [number, number][] = [...roadCoordinates, ...current.flatMap(({ point }) => point ? [[point.latitude, point.longitude] as [number, number]] : [])];
    if (locations.length) map.fitBounds(leaflet.latLngBounds(locations), { padding: [36, 36], maxZoom: 15, animate: false });
    else map.setView([42, 12], 5, { animate: false });
  }

  function update(points: readonly RouteCanvasPoint[], selectedKey: string, road?: RouteRoad | null) {
    current = points;
    const nextSignature = JSON.stringify(points);
    if (nextSignature !== signature) {
      signature = nextSignature;
      drawings.clearLayers(); markers.clear();
      for (const item of points) {
        if (!item.point) continue;
        const content = document.createElement('span');
        content.textContent = item.badge;
        const marker = leaflet.marker([item.point.latitude, item.point.longitude], {
          icon: leaflet.divIcon({ html: content, className: `route-canvas-pin route-canvas-pin-${item.kind}${item.progress ? ` route-canvas-pin-${item.progress}` : ''}`, iconSize: [32, 32],
            iconAnchor: routeMarkerAnchor(points, item) }),
          title: item.label, alt: item.label, keyboard: true, riseOnHover: true,
        }).on('click', () => onSelect(item.key)).addTo(drawings);
        markers.set(item.key, marker);
      }
    }
    const nextRoadSignature = JSON.stringify([road, points.map(({ key, pointId, point, progress }) => [key, pointId, point, progress]), selectedKey]);
    if (roadSignature !== nextRoadSignature) {
      roadSignature = nextRoadSignature;
      roadLines.clearLayers();
      const paths = routeRoadPaths(road, points);
      roadCoordinates = paths?.flatMap(({ coordinates }) => coordinates) ?? [];
      for (const path of paths ?? []) {
        leaflet.polyline(path.coordinates, { color: 'var(--background)', weight: 8, opacity: 0.85, interactive: false }).addTo(roadLines);
        leaflet.polyline(path.coordinates, { color: path.progress === 'completed' ? 'var(--muted-foreground)' : 'var(--info-foreground)',
          weight: path.key === selectedKey || path.progress === 'next' ? 5 : 4, opacity: path.progress === 'completed' ? 0.65 : 0.95, interactive: false }).addTo(roadLines);
      }
    }
    const nextGeometry = JSON.stringify(points.map(({ key, point }) => [key, point]));
    const nextRoad = roadCoordinates.length > 0 && road?.status === 'ready' ? road.encodedPolyline : '';
    if (!initialized || geometry !== nextGeometry) { geometry = nextGeometry; fittedRoad = nextRoad; fit(); initialized = true; }
    else if (nextRoad && fittedRoad !== nextRoad) { fittedRoad = nextRoad; fit(); }
    for (const [key, marker] of markers) {
      const node = marker.getElement();
      node?.setAttribute('aria-label', points.find((point) => point.key === key)?.label ?? key);
      node?.setAttribute('aria-pressed', String(key === selectedKey));
      node?.classList.toggle('route-canvas-pin-selected', key === selectedKey);
      marker.setZIndexOffset(key === selectedKey ? 1000 : 0);
    }
    if (selected !== selectedKey) {
      selected = selectedKey;
      const location = markers.get(selectedKey)?.getLatLng();
      if (location && !map.getBounds().contains(location)) map.panTo(location, { animate: false });
    }
  }
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => map.invalidateSize({ pan: false, animate: false }));
  observer?.observe(element);
  return {
    update, fit,
    zoomIn: () => map.zoomIn(undefined, { animate: false }),
    zoomOut: () => map.zoomOut(undefined, { animate: false }),
    destroy() { observer?.disconnect(); removeKeys(); tiles.off(); map.remove(); },
  };
}
