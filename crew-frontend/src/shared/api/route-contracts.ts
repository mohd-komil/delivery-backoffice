import { z } from 'zod';

const instant = z.iso.datetime({ offset: true });
const person = z.object({ id: z.uuid(), name: z.string() });
const quantity = z.number().int().nonnegative();
const mapPoint = z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) });
const encodedRoad = z.string().min(1).max(500_000).regex(/^[?-~]+$/);
const roadMeasure = z.number().nonnegative();
export const routeRoadSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('ready'), encodedPolyline: encodedRoad,
    provider: z.enum(['osrm', 'google']).optional(), geometryEncoding: z.literal('polyline5').optional(),
    pointsFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(), routeVersion: z.number().int().positive().optional(),
    calculatedAt: instant.optional(), dataVersion: z.string().max(512).nullable().optional(), attribution: z.string().max(2048).optional(),
    distanceMeters: roadMeasure.optional(), durationSeconds: roadMeasure.optional(),
    legs: z.array(z.object({ fromPointId: z.string().min(1).max(200), toPointId: z.string().min(1).max(200),
      distanceMeters: roadMeasure, durationSeconds: roadMeasure, encodedPolyline: encodedRoad,
    })).min(1).max(31).refine((legs) => legs.reduce((length, leg) => length + leg.encodedPolyline.length, 0) <= 500_000).optional(),
    waypoints: z.array(z.object({ pointId: z.string().min(1).max(200), point: mapPoint, snappedPoint: mapPoint, snapDistanceMeters: roadMeasure })).min(2).max(32).optional(),
  }),
  z.object({ status: z.enum(['unconfigured', 'missing_coordinates', 'too_many_stops', 'unavailable', 'no_route', 'snap_too_far']), provider: z.enum(['osrm', 'google']).optional() }),
]);
const routeLocation = z.object({
  id: z.string(), name: z.string(), point: mapPoint.nullable().optional(),
  pointSource: z.enum(['unloading_entrance', 'manual', 'public_demo', 'missing']).optional(),
  verification: z.enum(['operator_confirmed', 'unverified', 'unknown']).optional(),
  address: z.object({ street: z.string().nullable(), city: z.string().nullable(), province: z.string().nullable(), postalCode: z.string().nullable(), country: z.string().nullable() }).optional(),
});
export const routeStatusSchema = z.enum(['published', 'in_progress', 'returning', 'returned', 'closed', 'cancelled']);
export const routeReferenceSchema = z.object({ id: z.uuid(), name: z.string(), version: z.number().int().positive(), status: routeStatusSchema });
const event = z.object({ at: instant, actor: person, note: z.string().nullable() });
const customerWindow = z.union([
  z.object({ kind: z.enum(['unknown', 'unrestricted']) }),
  z.object({ kind: z.enum(['arrival', 'work_end']), startsAt: instant, endsAt: instant }),
]);
const geocodingMetadata = z.object({
  provider: z.literal('geoapify'),
  precision: z.enum(['building', 'amenity', 'street', 'suburb', 'district', 'postcode', 'city', 'county', 'state', 'country', 'unknown']),
  confidence: z.number().min(0).max(1).nullable(),
  attribution: z.string().min(1).max(2048),
  acceptance: z.enum(['automatic', 'operator']),
}).strict();

export const routeStopSchema = z.object({
  deliveryId: z.uuid(), appointmentId: z.uuid(), sequence: z.number().int().positive(), source: z.enum(['created', 'attached']),
  pickingName: z.string(), customerName: z.string(), address: z.string().nullable(), city: z.string().nullable(),
  entrance: z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180), addressKey: z.string() }).nullable(),
  geocoding: geocodingMetadata.optional(),
  pointSource: z.enum(['confirmed_entrance', 'manual_pin', 'geocoded', 'reference', 'public_demo', 'missing']).optional(),
  demoLabel: z.string().trim().max(200).regex(/^DEMO · \S.*$/u).nullable().optional(),
  customerWindow: customerWindow.nullable(), eta: instant.nullable(), workStartAt: instant.nullable(), workEndAt: instant.nullable(),
  status: z.enum(['booked', 'in_progress', 'completed', 'failed', 'cancelled']),
  confirmationStatus: z.enum(['customer_confirmed', 'awaiting_customer_confirmation']).nullable(),
  responsibleParticipant: person.nullable(), canStart: z.boolean(), startBlocker: z.string().nullable(), startBlockerCode: z.string().nullable(), skipped: z.boolean(), reported: z.boolean(),
});

export const crewRouteSchema = routeReferenceSchema.extend({
  road: routeRoadSchema.optional(),
  draft: z.object({
    departAt: instant, startPointId: z.string(), endPointId: z.string(),
    stops: z.array(z.object({ deliveryId: z.uuid(), workMinutes: z.number().int().positive().nullable() })),
    planning: z.object({ transferBufferMinutes: z.number().int().nonnegative().nullable() }).optional(),
  }),
  review: z.object({ timeline: z.object({ departAt: instant, returnAt: instant.nullable(), returnTravelMinutes: z.number().nonnegative().nullable() }) }),
  runtime: z.object({
    departed: event.nullable(), returning: event.nullable(), returned: event.extend({ actualReturnedAt: instant }).nullable(),
    aborted: event.nullable(), cancelled: event.nullable(), closed: event.nullable(),
    skipped: z.array(event.extend({ appointmentId: z.uuid() })),
  }),
  resources: z.object({
    crew: person, vehicle: person.extend({ plate: z.string() }),
    driver: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('none') }),
      z.object({ kind: z.literal('participant'), person }),
      z.object({ kind: z.literal('external'), name: z.string(), phone: z.string() }),
    ]),
    participants: z.array(person), start: routeLocation, end: routeLocation,
  }),
  routeResponsible: person, nextAppointmentId: z.uuid().nullable(), stops: z.array(routeStopSchema),
  lines: z.array(z.object({
    deliveryId: z.uuid(), appointmentId: z.uuid(), sourceLineId: z.number().int().positive(), orderName: z.string(), productName: z.string(), uom: z.string(),
    plannedDeliveryMilli: quantity, plannedInstallationMilli: quantity, plannedCollectionMilli: quantity,
    deliveredMilli: quantity, installedMilli: quantity, collectedMilli: quantity,
    remainingDeliveryMilli: quantity, remainingInstallationMilli: quantity, remainingCollectionMilli: quantity,
    reportMissing: z.boolean(), incompleteWork: z.array(z.object({ operation: z.enum(['delivery', 'installation', 'collection']), reason: z.string(), note: z.string().nullable() })),
  })),
  capabilities: z.object({
    canDepart: z.boolean(), canReturn: z.boolean(), canMarkReturned: z.boolean(),
    departBlocker: z.string().nullable(), returnBlocker: z.string().nullable(), departBlockerCode: z.string().nullable(), returnBlockerCode: z.string().nullable(),
  }),
});

export const crewRoutesSchema = z.object({ routes: z.array(crewRouteSchema) });
export type CrewRoute = z.infer<typeof crewRouteSchema>;
export type RouteStop = z.infer<typeof routeStopSchema>;
export type RouteStatus = z.infer<typeof routeStatusSchema>;

export const routeActionSchema = z.object({ version: z.number().int().positive(), requestId: z.uuid() }).strict();
export const routeReturnSchema = routeActionSchema.extend({ actualReturnedAt: instant, note: z.string().trim().min(1).max(2000).optional() });
