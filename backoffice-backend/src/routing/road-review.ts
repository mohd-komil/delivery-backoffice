import type { EntityManager } from 'typeorm';
import { z } from 'zod';
import { rows } from '../database/database';
import { destinationAddressKey } from '../domain/destination-address';
import { DeliverySchema } from '../domain/model';
import { resolveDeliveryPoints, storedDestinationOverride } from '../operations/delivery-points';
import { RouteDraftInputSchema } from './contracts';
import { RouteRoadSchema } from './road-contracts';

/** A changed destination cannot silently reuse the street path from a reviewed publication. */
export async function publishedRoadReviewBlocker(manager: EntityManager, routeId: string) {
  const [publication] = await rows(manager, z.object({ data: z.object({ draft: RouteDraftInputSchema,
    review: z.object({ road: RouteRoadSchema.optional() }) }) }), 'SELECT data FROM route_publication WHERE id=$1', [routeId]);
  const road = publication?.data.review.road;
  if (!publication || road?.status !== 'ready' || !road.waypoints) return null;
  const found = await rows(manager, z.object({ data: DeliverySchema }), `SELECT d.data FROM route_stop s JOIN delivery d ON d.id=s.delivery_id
    WHERE s.route_id=$1 ORDER BY s.sequence,s.id`, [routeId]);
  const effective = await resolveDeliveryPoints(found.map(({ data }) => data), manager);
  const changed = found.some(({ data }, index) => {
    const expected = road.waypoints?.[index + 1];
    const addressKey = destinationAddressKey(data.source.customer);
    const planned = publication.data.draft.stops.find(({ deliveryId }) => deliveryId === data.id);
    const pin = planned?.pin?.addressKey === addressKey ? planned.pin : undefined;
    const current = effective.get(data.id);
    const point = storedDestinationOverride(current)?.point ?? pin ?? current?.point;
    return !expected || expected.pointId !== data.id || expected.addressKey !== addressKey || !point
      || expected.point.latitude !== point.latitude || expected.point.longitude !== point.longitude;
  });
  return changed ? { code: 'ROUTE_ROAD_REVIEW_REQUIRED',
    message: 'A published destination or unloading point changed. Ask the dispatcher to review the route before departure.', routeId } : null;
}
