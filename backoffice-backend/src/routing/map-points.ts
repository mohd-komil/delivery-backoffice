import { z } from 'zod';
import { GeoPointSchema } from '../domain/model';
import { PlanningLocationAddressSchema, type PlanningLocation } from '../planning/location-contracts';
import { locationPoint } from '../planning/locations';
import { routeDepots } from './demo-estimates';

export const RouteResourceLocationSchema = z.object({
  id: z.string(), name: z.string(),
  point: GeoPointSchema.nullable().optional(),
  pointSource: z.enum(['unloading_entrance', 'manual', 'public_demo', 'missing']).optional(),
  verification: z.enum(['operator_confirmed', 'unverified', 'unknown']).optional(),
  address: PlanningLocationAddressSchema.optional(),
}).strict();

/** Map endpoints follow the published revision, independent of later directory edits. */
export function routeResourceLocation(id: string, snapshot: PlanningLocation | undefined) {
  if (snapshot?.id === id) {
    const point = locationPoint(snapshot);
    return {
      id, name: snapshot.name, point,
      pointSource: point === null ? 'missing' as const
        : snapshot.unloadingEntrance ? 'unloading_entrance' as const : snapshot.coordinateSource,
      verification: snapshot.verification, address: snapshot.address,
    };
  }
  // Before shared locations existed, publications could only select these four demo points.
  const legacy = snapshot === undefined ? routeDepots.find((point) => point.id === id) : undefined;
  return {
    id, name: legacy?.name ?? id,
    point: legacy ? { latitude: legacy.latitude, longitude: legacy.longitude } : null,
    pointSource: legacy ? 'public_demo' as const : 'missing' as const,
    verification: legacy ? 'unverified' as const : 'unknown' as const,
  };
}
