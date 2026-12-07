import { z } from 'zod';
import { serviceTypeSchema } from './service-types';

export const BULK_SERVICE_LIMIT = 1000;
const ids = z.array(z.uuid()).max(BULK_SERVICE_LIMIT).refine((value) => new Set(value).size === value.length);
export const bulkServicePreviewSchema = z.object({
  service: serviceTypeSchema,
  items: z.array(z.object({
    id: z.uuid(), version: z.number().int().positive().nullable(), pickingName: z.string().nullable(),
    status: z.enum(['eligible', 'unchanged', 'blocked']),
    reason: z.enum(['closed', 'source_review', 'not_found', 'no_changes', 'protected']).nullable(),
    lines: z.array(z.object({
      sourceLineId: z.number().int().positive(), productName: z.string(), orderName: z.string().nullable(),
      currentService: serviceTypeSchema.nullable(), nextService: serviceTypeSchema.nullable(),
      change: z.enum(['will_change', 'kept']),
      reason: z.enum(['override', 'configured_quantities', 'work_protected', 'same_service', 'delivery_blocked']).nullable(),
    })),
  })).max(BULK_SERVICE_LIMIT).refine((items) => new Set(items.map(({ id }) => id)).size === items.length),
});
export const bulkServiceApplySchema = z.object({ updatedIds: ids });
export const bulkServiceSelectionSchema = z.object({
  deliveryIds: ids, total: z.number().int().nonnegative(), limit: z.number().int().positive().max(BULK_SERVICE_LIMIT),
}).refine(({ deliveryIds, total, limit }) => total > limit ? deliveryIds.length === 0 : deliveryIds.length === total);
export type BulkServicePreview = z.infer<typeof bulkServicePreviewSchema>;

export function bulkServiceApplyPayload(preview: BulkServicePreview, selected: readonly string[]) {
  const wanted = new Set(selected);
  return {
    service: preview.service,
    deliveries: preview.items.flatMap((item) => item.status === 'eligible' && item.version !== null && wanted.has(item.id)
      ? [{ id: item.id, version: item.version }] : []),
  };
}
