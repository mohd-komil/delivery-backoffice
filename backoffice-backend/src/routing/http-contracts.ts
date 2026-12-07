import { z } from 'zod';
import { GeoPointSchema, IdSchema, InstantSchema, RemainingWorkEstimateSchema } from '../domain/model';
import { MAX_ROUTE_STOPS, RouteAddressKeySchema, RouteDraftInputSchema, RoutePointContextSchema, RoutePointIdSchema, RouteTimelineSchema } from './contracts';
import { RouteFeasibilitySchema } from './feasibility';
import { GeocodingMetadataSchema } from './geocoding-contracts';
import { PublicationStatusSchema } from './publication-contracts';
import { RouteLocationsSchema } from '../planning/location-contracts';
import { RouteCalendarSchema } from '../planning/calendar-contracts';
import { RouteRoadSchema } from './road-contracts';
import { DestinationDemoLabelSchema } from '../domain/destination-address';
export { RouteRoadSchema, type RouteRoad } from './road-contracts';

export const RouteJobsQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  anchorId: IdSchema.optional(),
  radiusKm: z.string().regex(/^\d{1,2}(?:\.\d{1,2})?$/).refine((value) => Number(value) >= 1 && Number(value) <= 50).optional(),
}).strict().refine(({ radiusKm, anchorId }) => radiusKm === undefined || anchorId !== undefined, 'A radius requires an anchor');

const PositiveQueryIntegerSchema = z.string().regex(/^[1-9]\d{0,15}$/).transform(Number)
  .pipe(z.number().int().positive().max(Number.MAX_SAFE_INTEGER));
export const RouteCatalogueQuerySchema = z.object({
  page: PositiveQueryIntegerSchema.default(1),
  pageSize: PositiveQueryIntegerSchema.pipe(z.number().max(50)).default(10),
  search: z.string().trim().max(120).default(''),
}).strict();

const RouteStopWorkSchema = z.object({
  sourceLineId: z.number().int().positive(),
  orderName: z.string(),
  productName: z.string(),
  uom: z.string(),
  deliveryMilli: z.number().int().nonnegative(),
  installationMilli: z.number().int().nonnegative(),
  collectionMilli: z.number().int().nonnegative(),
});

const RouteWorkReviewReasonSchema = z.enum([
  'source_review', 'prior_work_review', 'unknown_service', 'legacy_scope_review', 'scope_outdated', 'over_reserved',
  'missing_scope', 'source_changed', 'work_changed', 'appointment_unavailable', 'stock_pending', 'damage_hold',
]);
const RouteAppointmentOptionSchema = z.object({
  id: IdSchema, startsAt: InstantSchema, endsAt: InstantSchema,
  customerConfirmed: z.boolean(), needsReview: z.boolean(),
  suggestedWorkMinutes: z.number().int().positive().nullable(),
});

export const RouteJobSchema = z.object({
  deliveryId: IdSchema,
  pickingName: z.string(),
  orderNames: z.array(z.string()),
  customerName: z.string(),
  address: z.string(),
  city: z.string().nullable(),
  point: GeoPointSchema.nullable(),
  entranceConfirmed: z.boolean(),
  pointSource: z.enum(['confirmed_entrance', 'public_demo', 'geocoded', 'reference', 'missing']).optional(),
  demoLabel: DestinationDemoLabelSchema.nullable().optional(),
  geocoding: GeocodingMetadataSchema.optional(),
  addressKey: RouteAddressKeySchema,
  distanceKm: z.number().nonnegative().nullable(),
  suggestedWorkMinutes: z.number().int().positive().nullable(),
  remainingWorkEstimate: RemainingWorkEstimateSchema.optional(),
  remaining: z.array(RouteStopWorkSchema),
  workFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  workBasis: z.enum(['available_remaining', 'appointment']),
  hasAvailableRemaining: z.boolean(),
  appointmentId: IdSchema.nullable(),
  workReviewReason: RouteWorkReviewReasonSchema.nullable(),
  appointmentOptions: z.array(RouteAppointmentOptionSchema),
  planningStatus: z.enum(['unplanned', 'booked', 'confirmed', 'unavailable']),
});
export type RouteJob = z.infer<typeof RouteJobSchema>;
export const RouteJobsSchema = z.object({
  jobs: z.array(RouteJobSchema),
  anchorJob: RouteJobSchema.nullable(),
  anchorHasCoordinates: z.boolean().nullable(),
});
export const RouteJobSelectionInputSchema = z.object({
  deliveryIds: z.array(IdSchema.toLowerCase()).min(1).max(MAX_ROUTE_STOPS)
    .refine((ids) => new Set(ids).size === ids.length, 'Select each delivery only once'),
}).strict();
const RouteJobSelectionItemSchema = z.discriminatedUnion('status', [
  z.object({ deliveryId: IdSchema, pickingName: z.string(), status: z.literal('ready'), job: RouteJobSchema }).strict(),
  z.object({ deliveryId: IdSchema, pickingName: z.null(), status: z.literal('not_found'), job: z.null() }).strict(),
  z.object({ deliveryId: IdSchema, pickingName: z.string(), status: z.enum(['service_required', 'source_review', 'reserved', 'unavailable']), job: z.null() }).strict(),
]);
export const RouteJobSelectionSchema = z.object({ items: z.array(RouteJobSelectionItemSchema).max(MAX_ROUTE_STOPS) }).strict();
export type RouteJobSelection = z.infer<typeof RouteJobSelectionSchema>;
export const RouteWarningSchema = z.object({
  code: z.enum(['manual_estimate_stale', 'manual_estimate_unverified']),
  fromPointId: RoutePointIdSchema, toPointId: RoutePointIdSchema,
}).strict();
export const RoutePreviewSchema = z.object({
  calendar: RouteCalendarSchema.optional(),
  timeline: RouteTimelineSchema, jobs: z.array(RouteJobSchema), road: RouteRoadSchema.optional(),
  pointContexts: z.array(RoutePointContextSchema.extend({ pointId: RoutePointIdSchema })).max(32),
  warnings: z.array(RouteWarningSchema).max(31),
  feasibility: RouteFeasibilitySchema,
  locations: RouteLocationsSchema.optional(),
});
export const RouteSuggestionSchema = z.object({
  status: z.enum(['suggested', 'no_improvement_found', 'insufficient_data']),
  objective: z.enum(['travel_minutes', 'return_time']),
  current: RoutePreviewSchema,
  suggested: RoutePreviewSchema.nullable(),
  deliveryIds: z.array(IdSchema).max(30),
  travelMinutesSaved: z.number().nullable(), totalMinutesSaved: z.number().nullable(),
  evaluatedOrders: z.number().int().nonnegative(),
  explanation: z.string(),
});
const DraftMetadataSchema = z.object({
  id: IdSchema,
  version: z.number().int().positive(),
  createdAt: InstantSchema,
  updatedAt: InstantSchema,
});
export const RouteDetailSchema = RouteDraftInputSchema.extend({ ...DraftMetadataSchema.shape, ...RoutePreviewSchema.shape });
export const RouteDraftSummarySchema = DraftMetadataSchema.omit({ createdAt: true }).extend({
  name: z.string(), departAt: InstantSchema, stopCount: z.number().int().nonnegative(),
  status: z.enum(['draft', ...PublicationStatusSchema.options]),
});
export const RouteDraftListSchema = z.object({
  drafts: z.array(RouteDraftSummarySchema),
  points: z.array(GeoPointSchema.extend({ id: RoutePointIdSchema, name: z.string() })),
  googleMaps: z.object({ key: z.string(), mapId: z.string().optional() }).nullable(),
  roadRoutingEnabled: z.boolean(),
  roadRoutingProvider: z.enum(['osrm', 'google']).nullable().optional(),
});
export const RouteCatalogueSchema = z.object({
  drafts: z.array(RouteDraftSummarySchema).max(50),
  pagination: z.object({
    page: z.number().int().positive(), pageSize: z.number().int().min(1).max(50),
    total: z.number().int().nonnegative(), totalPages: z.number().int().positive(),
  }),
  totalDrafts: z.number().int().nonnegative(),
});
