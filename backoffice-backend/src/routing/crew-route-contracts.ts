import { z } from 'zod';
import { GeoPointSchema, InstantSchema, ResponsibleParticipantSchema, TransportAllocationSchema, VehicleNameSchema } from '../domain/model';
import { RouteDraftInputSchema, RoutePlanningSchema, RouteTimelineSchema } from './contracts';
import { RouteCapabilitiesSchema, RouteEventSchema, RouteLineStatusSchema, RouteLiveStopSchema, RouteOperationsSchema } from './lifecycle-contracts';
import { RouteResourceLocationSchema } from './map-points';
import { RoadLegSchema, RoadWaypointSchema, RouteRoadSchema } from './road-contracts';

const CrewRoutePersonSchema = ResponsibleParticipantSchema.pick({ id: true, name: true }).strip();
const DisplayNameSchema = ResponsibleParticipantSchema.pick({ name: true }).strip();
const CrewRouteLocationSchema = RouteResourceLocationSchema.pick({ id: true, name: true, point: true }).strip();
const CrewRouteEventSchema = RouteEventSchema.pick({ at: true }).extend({ actor: DisplayNameSchema }).strip();
const CrewRouteDriverSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }),
  z.object({ kind: z.literal('participant'), person: CrewRoutePersonSchema }),
  z.object({ kind: z.literal('external'), name: VehicleNameSchema }),
]);

const [ReadyRoadSchema, OtherRoadStatusSchema] = RouteRoadSchema.options;
const CrewRouteRoadSchema = z.discriminatedUnion('status', [
  ReadyRoadSchema.pick({
    status: true, encodedPolyline: true, provider: true, geometryEncoding: true, pointsFingerprint: true,
    calculatedAt: true, dataVersion: true, attribution: true, distanceMeters: true, durationSeconds: true, routeVersion: true,
  }).extend({
    legs: z.array(RoadLegSchema.pick({
      fromPointId: true, toPointId: true, distanceMeters: true, durationSeconds: true, encodedPolyline: true,
    }).strip()).min(1).max(31).optional(),
    waypoints: z.array(RoadWaypointSchema.pick({ pointId: true, point: true, snappedPoint: true, snapDistanceMeters: true }).strip()).min(2).max(32).optional(),
  }),
  OtherRoadStatusSchema.pick({ status: true, provider: true }),
]);

const CrewRouteStopSchema = RouteLiveStopSchema.pick({
  deliveryId: true, appointmentId: true, sequence: true, pickingName: true, customerName: true,
  address: true, city: true, pointSource: true, demoLabel: true, geocoding: true,
  eta: true, workStartAt: true, workEndAt: true, status: true, confirmationStatus: true,
  canStart: true, startBlockerCode: true, skipped: true, reported: true,
}).extend({
  customerWindow: RouteLiveStopSchema.shape.customerWindow.default(null),
  entrance: GeoPointSchema.strip().nullable(),
  responsibleParticipant: CrewRoutePersonSchema.nullable().default(null),
}).strip();

const CrewRouteLineSchema = RouteLineStatusSchema.pick({
  appointmentId: true, sourceLineId: true, orderName: true, productName: true, uom: true,
  plannedDeliveryMilli: true, plannedInstallationMilli: true, plannedCollectionMilli: true,
}).strip();

/** The Crew HTTP projection is an allowlist at every dispatcher-owned object boundary. */
export const CrewRouteSchema = RouteOperationsSchema.pick({
  id: true, name: true, version: true, status: true, nextAppointmentId: true,
}).extend({
  road: CrewRouteRoadSchema.optional(),
  draft: RouteDraftInputSchema.pick({ departAt: true, startPointId: true, endPointId: true }).extend({
    stops: z.array(RouteDraftInputSchema.shape.stops.element.pick({ deliveryId: true, workMinutes: true }).strip()),
    planning: RoutePlanningSchema.pick({ transferBufferMinutes: true }).strip().optional(),
  }).strip(),
  review: z.object({ timeline: RouteTimelineSchema.pick({ departAt: true, returnAt: true, returnTravelMinutes: true }).strip() }),
  runtime: z.object({
    departed: CrewRouteEventSchema.nullable(),
    returning: CrewRouteEventSchema.nullable(),
    returned: CrewRouteEventSchema.extend({ actualReturnedAt: InstantSchema }).nullable(),
    aborted: CrewRouteEventSchema.nullable(),
    cancelled: CrewRouteEventSchema.nullable(),
    closed: CrewRouteEventSchema.nullable(),
  }),
  resources: z.object({
    crew: CrewRoutePersonSchema,
    vehicle: TransportAllocationSchema.shape.vehicle.pick({ id: true, name: true, plate: true }).strip(),
    driver: CrewRouteDriverSchema,
    participants: z.array(CrewRoutePersonSchema),
    start: CrewRouteLocationSchema,
    end: CrewRouteLocationSchema,
  }),
  routeResponsible: CrewRoutePersonSchema,
  stops: z.array(CrewRouteStopSchema),
  lines: z.array(CrewRouteLineSchema),
  capabilities: RouteCapabilitiesSchema.pick({
    canDepart: true, canReturn: true, canMarkReturned: true, departBlockerCode: true, returnBlockerCode: true,
  }).strip(),
}).strip();

export const CrewRoutesSchema = z.object({ routes: z.array(CrewRouteSchema) });
