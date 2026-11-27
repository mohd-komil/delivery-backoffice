import type { CrewRoute, RouteStop } from '@/shared/api/route-contracts';
import { decodeRoadPolyline } from '../lib/polyline';

export type RouteMapPoint = { latitude: number; longitude: number };
export type RouteMapNode = {
  id: string; kind: 'start' | 'stop' | 'end'; name: string; point: RouteMapPoint | null; stop: RouteStop | null;
};

export type RouteRoadLeg = { points: RouteMapPoint[]; state: 'next' | 'completed' | 'upcoming' | 'skipped' };
export type RouteRoadView =
  | { state: 'ready'; legs: RouteRoadLeg[]; distanceMeters: number; durationSeconds: number; provider: 'osrm' | 'google'; attribution: string; calculatedAt: string; dataVersion: string | null; nextLeg: { distanceMeters: number; durationSeconds: number } | null }
  | { state: 'unconfigured' | 'missing_coordinates' | 'too_many_stops' | 'unavailable' | 'no_route' | 'snap_too_far' | 'stale' | 'invalid' };

function endpointMatches(left: RouteMapPoint, right: RouteMapPoint): boolean {
  const radians = Math.PI / 180;
  const latitude = Math.sin((left.latitude - right.latitude) * radians / 2) ** 2;
  const longitude = Math.cos(left.latitude * radians) * Math.cos(right.latitude * radians)
    * Math.sin((left.longitude - right.longitude) * radians / 2) ** 2;
  const distance = 2 * 6_371_000 * Math.asin(Math.sqrt(Math.min(1, latitude + longitude)));
  return distance <= 10;
}

/** The road must describe this exact revision and chain, independently of the inspected pin. */
export function routeRoadView(route: CrewRoute): RouteRoadView {
  const road = route.road;
  if (!road) return { state: 'unconfigured' };
  if (road.status !== 'ready') return { state: road.status };
  if (road.routeVersion !== route.version) return { state: 'stale' };
  const nodes = routeMapNodes(route);
  const legs = road.legs;
  const waypoints = road.waypoints;
  if (road.geometryEncoding !== 'polyline5' || !road.provider || !road.pointsFingerprint || !road.calculatedAt
    || road.distanceMeters === undefined || road.durationSeconds === undefined || !legs || !waypoints
    || legs.length !== nodes.length - 1 || waypoints.length !== nodes.length) return { state: 'invalid' };
  const pointIds = [route.draft.startPointId, ...nodes.flatMap((node) => node.stop ? [node.stop.deliveryId] : []), route.draft.endPointId];
  for (const [index, node] of nodes.entries()) {
    const waypoint = waypoints[index];
    if (!node.point || !waypoint || waypoint.pointId !== pointIds[index]
      || waypoint.point.latitude !== node.point.latitude || waypoint.point.longitude !== node.point.longitude) return { state: 'stale' };
  }
  const nextIndex = route.status === 'published' || route.status === 'in_progress'
    ? nodes.findIndex((node) => node.stop?.appointmentId === route.nextAppointmentId)
    : route.status === 'returning' ? nodes.length - 1 : -1;
  const decoded: RouteRoadLeg[] = [];
  let nextLeg: { distanceMeters: number; durationSeconds: number } | null = null;
  let totalPoints = 0;
  for (const [index, leg] of legs.entries()) {
    if (leg.fromPointId !== pointIds[index] || leg.toPointId !== pointIds[index + 1]) return { state: 'stale' };
    const points = decodeRoadPolyline(leg.encodedPolyline);
    if (!points) return { state: 'invalid' };
    const first = points[0];
    const last = points[points.length - 1];
    const from = waypoints[index]?.snappedPoint;
    const to = waypoints[index + 1]?.snappedPoint;
    if (!first || !last || !from || !to || !endpointMatches(first, from) || !endpointMatches(last, to)) return { state: 'invalid' };
    totalPoints += points.length;
    if (totalPoints > 100_000) return { state: 'invalid' };
    const target = nodes[index + 1];
    const skipped = target?.stop?.skipped || target?.stop?.status === 'cancelled';
    const completed = target?.stop?.reported || target?.stop?.status === 'completed' || target?.stop?.status === 'failed'
      || (!target?.stop && (route.status === 'returned' || route.status === 'closed'));
    const state = skipped ? 'skipped' : index + 1 === nextIndex ? 'next' : completed ? 'completed' : 'upcoming';
    if (state === 'next') nextLeg = { distanceMeters: leg.distanceMeters, durationSeconds: leg.durationSeconds };
    decoded.push({ points, state });
  }
  return { state: 'ready', legs: decoded, distanceMeters: road.distanceMeters, durationSeconds: road.durationSeconds,
    provider: road.provider, attribution: road.attribution ?? '', calculatedAt: road.calculatedAt, dataVersion: road.dataVersion ?? null, nextLeg };
}

/** Keep the exact published order, including locations whose point is unknown. */
export function routeMapNodes(route: CrewRoute): RouteMapNode[] {
  return [
    { id: 'start', kind: 'start', name: route.resources.start.name, point: route.resources.start.point ?? null, stop: null },
    ...[...route.stops].sort((a, b) => a.sequence - b.sequence).map((stop): RouteMapNode => ({
      id: stop.appointmentId, kind: 'stop', name: stop.customerName,
      point: stop.entrance, stop,
    })),
    { id: 'end', kind: 'end', name: route.resources.end.name, point: route.resources.end.point ?? null, stop: null },
  ];
}

export function routeCompletedStops(route: CrewRoute): number {
  return route.stops.filter((stop) => !stop.skipped && stop.status === 'completed').length;
}
