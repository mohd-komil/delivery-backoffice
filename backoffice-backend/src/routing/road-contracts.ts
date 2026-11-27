import { z } from 'zod';
import { GeoPointSchema, InstantSchema } from '../domain/model';
import { RouteAddressKeySchema, RoutePointIdSchema } from './contracts';

export const RoadProviderSchema = z.enum(['osrm', 'google']);
export const RoadLegSchema = z.object({
  fromPointId: RoutePointIdSchema, toPointId: RoutePointIdSchema,
  distanceMeters: z.number().nonnegative().max(50_000_000),
  durationSeconds: z.number().nonnegative().max(604_800),
  encodedPolyline: z.string().min(1).max(500_000),
}).strict();
export const RoadWaypointSchema = z.object({
  pointId: RoutePointIdSchema, point: GeoPointSchema, snappedPoint: GeoPointSchema,
  snapDistanceMeters: z.number().nonnegative().max(100_000),
  addressKey: RouteAddressKeySchema.nullable().optional(),
}).strict();
const metadata = {
  provider: RoadProviderSchema, geometryEncoding: z.literal('polyline5'),
  pointsFingerprint: z.string().regex(/^[a-f0-9]{64}$/), calculatedAt: InstantSchema,
  dataVersion: z.string().max(200).nullable(), attribution: z.string().max(500),
  distanceMeters: z.number().nonnegative().max(50_000_000), durationSeconds: z.number().nonnegative().max(604_800),
  legs: z.array(RoadLegSchema).min(1).max(31), waypoints: z.array(RoadWaypointSchema).min(2).max(32),
};
export const ComputedRoadSchema = z.object({
  status: z.literal('ready'), encodedPolyline: z.string().min(1).max(500_000), ...metadata,
}).strict();
export type ComputedRoad = z.infer<typeof ComputedRoadSchema>;
export const RouteRoadSchema = z.discriminatedUnion('status', [
  // Older explicit Google previews returned only the whole-route polyline.
  z.object({ status: z.literal('ready'), encodedPolyline: z.string().min(1).max(500_000),
    ...z.object(metadata).partial().shape, routeVersion: z.number().int().positive().optional() }),
  z.object({ status: z.enum(['unconfigured', 'missing_coordinates', 'too_many_stops', 'unavailable', 'no_route', 'snap_too_far']),
    provider: RoadProviderSchema.optional() }),
]);
export type RouteRoad = z.infer<typeof RouteRoadSchema>;
