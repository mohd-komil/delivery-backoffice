import { z } from 'zod';
import { IdSchema, ServiceTypeSchema, SourceItemSchema, TextSchema } from '../domain/model';
import { VersionSchema } from './contracts';

export const BULK_SERVICE_MAX_DELIVERIES = 1000;
export const BULK_SERVICE_MAX_LINES = 20_000;

const DeliveryIdsSchema = z.array(IdSchema.toLowerCase()).min(1).max(BULK_SERVICE_MAX_DELIVERIES)
  .refine((ids) => new Set(ids).size === ids.length, 'Select each delivery only once');

export const BulkServicePreviewInput = z.object({ service: ServiceTypeSchema, deliveryIds: DeliveryIdsSchema }).strict();
export const BulkServiceApplyInput = z.object({
  service: ServiceTypeSchema,
  deliveries: z.array(VersionSchema.extend({ id: IdSchema.toLowerCase() }).strict()).min(1).max(BULK_SERVICE_MAX_DELIVERIES)
    .refine((deliveries) => new Set(deliveries.map(({ id }) => id)).size === deliveries.length, 'Select each delivery only once'),
  requestId: IdSchema.toLowerCase(),
}).strict();

const BulkServiceLine = z.object({
  sourceLineId: SourceItemSchema.shape.sourceLineId,
  productName: TextSchema,
  orderName: TextSchema.nullable(),
  currentService: ServiceTypeSchema.nullable(),
  nextService: ServiceTypeSchema.nullable(),
  change: z.enum(['will_change', 'kept']),
  reason: z.enum(['override', 'configured_quantities', 'work_protected', 'same_service', 'delivery_blocked']).nullable(),
}).strict();

const BulkServicePreviewItem = z.object({
  id: IdSchema,
  version: VersionSchema.shape.version.nullable(),
  pickingName: TextSchema.nullable(),
  status: z.enum(['eligible', 'unchanged', 'blocked']),
  reason: z.enum(['closed', 'source_review', 'not_found', 'no_changes', 'protected']).nullable(),
  lines: z.array(BulkServiceLine).max(500),
}).strict();

export const BulkServicePreviewResult = z.object({
  service: ServiceTypeSchema, items: z.array(BulkServicePreviewItem).max(BULK_SERVICE_MAX_DELIVERIES),
}).strict();
export const BulkServiceApplyResult = z.object({ updatedIds: DeliveryIdsSchema }).strict();
export const BulkServiceSelectionResult = z.object({ deliveryIds: z.array(IdSchema).max(BULK_SERVICE_MAX_DELIVERIES),
  total: z.number().int().nonnegative(), limit: z.literal(BULK_SERVICE_MAX_DELIVERIES) }).strict();

export type BulkServicePreviewItem = z.infer<typeof BulkServicePreviewItem>;
