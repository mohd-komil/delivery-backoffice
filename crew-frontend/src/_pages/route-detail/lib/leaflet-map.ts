import type * as Leaflet from 'leaflet';
import type { RouteMapNode, RouteRoadView } from '../model/map';

export type RouteMapLabels = { node: (node: RouteMapNode) => string; start: string; end: string };

/** Keep 44px pins clear of the edge without consuming half a short mobile map. */
export function routeMapFitPadding(width: number, height: number): [number, number] {
  return [Math.min(28, width / 4), Math.min(28, height / 4)];
}

/** Import Leaflet in the browser before calling this module. Untrusted labels use DOM text. */
export function mountRouteMap(element: HTMLElement, leaflet: typeof Leaflet, onSelect: (id: string) => void, onTileError: (failed: boolean) => void) {
  const map = leaflet.map(element, { zoomControl: false, attributionControl: false, scrollWheelZoom: false,
    zoomAnimation: false, fadeAnimation: false, markerZoomAnimation: false, inertia: false, keyboard: false, maxZoom: 19 });
  const tiles = leaflet.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, noWrap: true, updateWhenIdle: true, keepBuffer: 1,
    referrerPolicy: 'strict-origin-when-cross-origin',
  }).addTo(map);
  const failedTiles = new Set<HTMLElement>();
  tiles.on('tileerror', (event: Leaflet.TileErrorEvent) => { failedTiles.add(event.tile); onTileError(true); });
  const recoveredTile = (event: Leaflet.TileEvent) => { failedTiles.delete(event.tile); onTileError(failedTiles.size > 0); };
  tiles.on('tileload', recoveredTile);
  tiles.on('tileunload', recoveredTile);
  const lines = leaflet.layerGroup().addTo(map);
  const markers = leaflet.layerGroup().addTo(map);
  const buttons = new Map<string, HTMLButtonElement>();
  let current: readonly RouteMapNode[] = [];
  let currentRoad: RouteRoadView = { state: 'unconfigured' };
  let rendered = '';
  let fitted = '';
  let initialized = false;
  let destroyed = false;

  function fit() {
    const points = current.flatMap((node): Leaflet.LatLngTuple[] => node.point ? [[node.point.latitude, node.point.longitude]] : []);
    if (currentRoad.state === 'ready') {
      for (const leg of currentRoad.legs) for (const point of leg.points) points.push([point.latitude, point.longitude]);
    }
    if (!points.length || destroyed || element.clientWidth <= 0 || element.clientHeight <= 0) return;
    map.invalidateSize({ animate: false, pan: false });
    map.fitBounds(leaflet.latLngBounds(points), { padding: routeMapFitPadding(element.clientWidth, element.clientHeight), maxZoom: 15, animate: false });
    initialized = true;
  }

  const onKey = (event: KeyboardEvent) => {
    if (event.target !== element || event.altKey || event.ctrlKey || event.metaKey || !initialized) return;
    const offsets: Record<string, Leaflet.PointTuple> = { ArrowLeft: [-80, 0], ArrowRight: [80, 0], ArrowUp: [0, -80], ArrowDown: [0, 80] };
    const offset = offsets[event.key];
    if (offset) { event.preventDefault(); map.panBy(offset, { animate: false }); }
    else if (event.key === '+' || event.key === '=') { event.preventDefault(); map.zoomIn(1, { animate: false }); }
    else if (event.key === '-') { event.preventDefault(); map.zoomOut(1, { animate: false }); }
  };
  element.addEventListener('keydown', onKey);
  const observer = new ResizeObserver(() => {
    if (destroyed) return;
    if (!initialized) fit();
    else map.invalidateSize({ animate: false, pan: false });
  });
  observer.observe(element);

  return {
    update(nodes: readonly RouteMapNode[], road: RouteRoadView, nextId: string | null, version: number, labels: RouteMapLabels) {
      if (destroyed) return;
      current = nodes;
      currentRoad = road;
      const signature = JSON.stringify([nodes, road, nextId, nodes.map(labels.node), labels.start, labels.end]);
      if (signature !== rendered) {
        const active = document.activeElement;
        const focusedId = active instanceof HTMLElement ? active.dataset.routePin : undefined;
        lines.clearLayers(); markers.clearLayers(); buttons.clear();
        if (road.state === 'ready') for (const leg of [...road.legs.filter((entry) => entry.state !== 'next'), ...road.legs.filter((entry) => entry.state === 'next')]) {
          const points = leg.points.map((point): Leaflet.LatLngTuple => [point.latitude, point.longitude]);
          const subdued = leg.state === 'completed' || leg.state === 'skipped';
          leaflet.polyline(points, { color: 'var(--card)', weight: leg.state === 'next' ? 9 : 7, opacity: .85, interactive: false }).addTo(lines);
          leaflet.polyline(points, {
            color: subdued ? 'var(--muted-foreground)' : 'var(--primary)', weight: leg.state === 'next' ? 6 : 4,
            opacity: subdued ? .55 : leg.state === 'next' ? 1 : .72, dashArray: leg.state === 'skipped' ? '5 7' : undefined,
            interactive: false, className: `route-road-line route-road-${leg.state}`,
          }).addTo(lines);
        }
        const groups = new Map<string, RouteMapNode[]>();
        for (const node of nodes) {
          if (!node.point) continue;
          const key = `${node.point.latitude},${node.point.longitude}`;
          const group = groups.get(key);
          if (group) group.push(node); else groups.set(key, [node]);
        }
        for (const group of groups.values()) {
          const point = group[0]?.point;
          if (!point) continue;
          const content = document.createElement('div'); content.className = 'route-map-pin-group';
          for (const node of group) {
            const button = document.createElement('button'); button.type = 'button';
            button.className = 'route-map-pin'; button.dataset.routePin = node.id;
            button.dataset.kind = node.kind; button.dataset.next = String(node.id === nextId);
            button.dataset.status = node.stop?.skipped ? 'skipped' : node.stop?.status ?? 'depot';
            button.title = labels.node(node); button.setAttribute('aria-label', labels.node(node)); button.setAttribute('aria-pressed', 'false');
            button.textContent = node.stop ? String(node.stop.sequence) : node.kind === 'start' ? labels.start : labels.end;
            button.addEventListener('click', (event) => { event.stopPropagation(); onSelect(node.id); });
            content.append(button); buttons.set(node.id, button);
          }
          leaflet.DomEvent.disableClickPropagation(content);
          const width = group.length * 44;
          leaflet.marker([point.latitude, point.longitude], { keyboard: false, interactive: false,
            zIndexOffset: group.some((node) => node.id === nextId) ? 500 : 0,
            icon: leaflet.divIcon({ html: content, className: 'route-map-marker', iconSize: [width, 44], iconAnchor: [width / 2, 22] }),
          }).addTo(markers);
        }
        if (focusedId) buttons.get(focusedId)?.focus({ preventScroll: true });
        rendered = signature;
      }
      const viewport = JSON.stringify([version, nodes.map((node) => [node.id, node.point]), road.state === 'ready' ? road.legs.map((leg) => leg.points) : road.state]);
      if (viewport !== fitted || !initialized) { fit(); fitted = viewport; }
    },
    select(id: string | null) { for (const [key, button] of buttons) button.setAttribute('aria-pressed', String(key === id)); },
    fit,
    retryTiles() { failedTiles.clear(); onTileError(false); tiles.redraw(); },
    zoom(delta: number) { if (initialized) map.setZoom(map.getZoom() + delta, { animate: false }); },
    destroy() { destroyed = true; observer.disconnect(); element.removeEventListener('keydown', onKey); map.remove(); },
  };
}

export type RouteLeafletMap = ReturnType<typeof mountRouteMap>;
