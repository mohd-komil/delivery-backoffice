import { z } from 'zod';
import { MAX_ROUTE_STOPS, routeJobSchema } from './route-drafts';

const selectedIds = z.array(z.uuid().toLowerCase()).min(1).max(MAX_ROUTE_STOPS)
  .refine((ids) => new Set(ids).size === ids.length);

export const inboxRouteSelectionInput = z.object({ deliveryIds: selectedIds }).strict();

const routeSelectionItem = z.discriminatedUnion('status', [
  z.object({ deliveryId: z.uuid(), pickingName: z.string(), status: z.literal('ready'), job: routeJobSchema }).strict(),
  z.object({ deliveryId: z.uuid(), pickingName: z.null(), status: z.literal('not_found'), job: z.null() }).strict(),
  z.object({ deliveryId: z.uuid(), pickingName: z.string(), status: z.enum(['service_required', 'source_review', 'reserved', 'unavailable']), job: z.null() }).strict(),
]).refine(({ deliveryId, status, job }) => status !== 'ready' || (deliveryId === job.deliveryId
  && job.planningStatus !== 'unavailable' && job.hasAvailableRemaining !== false && !job.appointmentId && job.remaining.length > 0));

const selectionResponse = z.object({ items: z.array(routeSelectionItem).min(1).max(MAX_ROUTE_STOPS) }).strict();

export function inboxRouteSelectionResponse(deliveryIds: readonly string[]) {
  return selectionResponse.refine(({ items }) => items.length === deliveryIds.length
    && items.every(({ deliveryId }, index) => deliveryIds[index] === deliveryId));
}

export type InboxRouteSelection = z.infer<typeof selectionResponse>;
