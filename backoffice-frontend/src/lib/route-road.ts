import { z } from 'zod';
import { mapCoordinatesSchema } from './map-coordinates';

const measure = z.number().finite().nonnegative();
const encodedLine = z.string().min(1).max(500_000);
const provider = z.enum(['osrm', 'google']);
export const routeRoadSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('ready'), encodedPolyline: encodedLine, provider: provider.optional(), geometryEncoding: z.literal('polyline5').optional(),
    routeVersion: z.number().int().positive().optional(),
    pointsFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(), calculatedAt: z.iso.datetime({ offset: true }).optional(), dataVersion: z.string().nullable().optional(),
    distanceMeters: measure.optional(), durationSeconds: measure.optional(), attribution: z.string().max(2048).optional(),
    legs: z.array(z.object({ fromPointId: z.string(), toPointId: z.string(), distanceMeters: measure, durationSeconds: measure, encodedPolyline: encodedLine })).max(31).optional(),
    waypoints: z.array(z.object({ pointId: z.string(), point: mapCoordinatesSchema, snappedPoint: mapCoordinatesSchema, snapDistanceMeters: measure })).max(32).optional(),
  }),
  z.object({ status: z.enum(['unconfigured', 'missing_coordinates', 'too_many_stops', 'unavailable', 'no_route', 'snap_too_far']), provider: provider.optional() }),
]);
export type RouteRoad = z.infer<typeof routeRoadSchema>;

/** Polyline5 decoding is bounded and validates every coordinate before map use. */
export function decodeRoutePolyline(encoded: string): [number, number][] {
  if (!encoded.length || encoded.length > 500_000) throw new Error('Invalid road geometry');
  let cursor = 0;
  let latitude = 0;
  let longitude = 0;
  const result: [number, number][] = [];
  function delta() {
    let value = 0;
    let shift = 0;
    for (;;) {
      if (cursor >= encoded.length || shift > 30) throw new Error('Invalid road geometry');
      const digit = encoded.charCodeAt(cursor++) - 63;
      if (digit < 0 || digit > 63) throw new Error('Invalid road geometry');
      value += (digit & 31) * 2 ** shift;
      if (digit < 32) return value % 2 ? -(value + 1) / 2 : value / 2;
      shift += 5;
    }
  }
  while (cursor < encoded.length) {
    latitude += delta(); longitude += delta();
    if (Math.abs(latitude) > 9_000_000 || Math.abs(longitude) > 18_000_000 || result.length >= 100_000) throw new Error('Invalid road geometry');
    result.push([latitude / 100_000, longitude / 100_000]);
  }
  if (result.length < 2) throw new Error('Invalid road geometry');
  return result;
}

type RoadPoint = { key: string; pointId?: string; point: { latitude: number; longitude: number } | null; progress?: 'completed' | 'next' | 'pending' };

function matchesRoadEndpoint(coordinate: [number, number] | undefined, snapped: { latitude: number; longitude: number } | undefined) {
  if (!snapped) return true;
  if (!coordinate) return false;
  const radians = Math.PI / 180;
  const latitude = Math.sin((coordinate[0] - snapped.latitude) * radians / 2) ** 2;
  const longitude = Math.cos(coordinate[0] * radians) * Math.cos(snapped.latitude * radians)
    * Math.sin((coordinate[1] - snapped.longitude) * radians / 2) ** 2;
  const haversine = Math.max(0, Math.min(1, latitude + longitude));
  return 2 * 6_371_000 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine)) <= 10;
}

export function routeRoadPaths(road: RouteRoad | null | undefined, points: readonly RoadPoint[]) {
  if (road?.status !== 'ready' || points.length < 2 || points.some(({ point }) => !point)) return null;
  try {
    if (road.waypoints && (road.waypoints.length !== points.length || road.waypoints.some((waypoint, index) => {
      const item = points[index];
      return !item || waypoint.pointId !== (item.pointId ?? item.key) || waypoint.point.latitude !== item.point?.latitude || waypoint.point.longitude !== item.point?.longitude;
    }))) return null;
    if (road.legs) {
      if (road.legs.length !== points.length - 1) return null;
      let pointCount = 0;
      return road.legs.map((leg, index) => {
        const from = points[index]; const to = points[index + 1];
        if (!from || !to || leg.fromPointId !== (from.pointId ?? from.key) || leg.toPointId !== (to.pointId ?? to.key)) throw new Error('Stale road geometry');
        const coordinates = decodeRoutePolyline(leg.encodedPolyline);
        pointCount += coordinates.length;
        if (pointCount > 100_000) throw new Error('Road geometry is too large');
        const snappedFrom = road.waypoints?.[index]?.snappedPoint;
        const snappedTo = road.waypoints?.[index + 1]?.snappedPoint;
        if (!matchesRoadEndpoint(coordinates[0], snappedFrom) || !matchesRoadEndpoint(coordinates.at(-1), snappedTo)) throw new Error('Road geometry endpoints changed');
        return { key: to.key, progress: to.progress, coordinates };
      });
    }
    return [{ key: 'route', progress: undefined, coordinates: decodeRoutePolyline(road.encodedPolyline) }];
  } catch { return null; }
}
