import { z } from 'zod';
import { geographySchema } from './contracts';
import { mapCoordinatesSchema } from './map-coordinates';
import { inboxMapAreaResultSchema } from './inbox-map-area';
import { geocodingMetadataSchema } from './delivery-geocoding';
import { demoPointLabelSchema } from './demo-point';

const mapDeliverySchema = z.object({
  deliveryId: z.uuid(), pickingName: z.string(), orderNames: z.array(z.string()), customerName: z.string(),
  address: z.string().nullable(), geography: geographySchema,
  demoLabel: demoPointLabelSchema.nullable().optional(),
});

export const missingCoordinateReasonSchema = z.enum([
  'placeholder_address', 'incomplete_address', 'not_requested', 'pending', 'review_required',
  'not_found', 'failed', 'not_configured', 'source_review',
]);
export const missingMapDeliverySchema = mapDeliverySchema.extend({ missingReason: missingCoordinateReasonSchema });

export const inboxMapSchema = z.object({
  total: z.number().int().nonnegative(), mappedCount: z.number().int().nonnegative(), missingCount: z.number().int().nonnegative(),
  markers: z.array(mapDeliverySchema.extend({ point: mapCoordinatesSchema, pointSource: z.enum(['confirmed_entrance', 'public_demo', 'reference', 'geocoded']), geocoding: geocodingMetadataSchema.optional() })),
  missingCoordinates: z.array(missingMapDeliverySchema).max(10),
  missingPage: z.number().int().positive(), missingPageSize: z.literal(10), missingTotal: z.number().int().nonnegative(),
  area: inboxMapAreaResultSchema.nullable().default(null),
}).superRefine((data, context) => {
  const lastPage = Math.max(1, Math.ceil(data.missingTotal / data.missingPageSize));
  const expectedRows = Math.min(data.missingPageSize, Math.max(0, data.missingTotal - (data.missingPage - 1) * data.missingPageSize));
  if (data.total !== data.mappedCount + data.missingCount || data.markers.length !== data.mappedCount
    || data.missingTotal > data.missingCount || data.missingPage > lastPage || data.missingCoordinates.length !== expectedRows) {
    context.addIssue({ code: 'custom', message: 'Map counts do not match the deliveries' });
  }
  const ids = [...data.markers, ...data.missingCoordinates].map((delivery) => delivery.deliveryId);
  if (new Set(ids).size !== ids.length) context.addIssue({ code: 'custom', message: 'Map delivery IDs must be unique' });
});
export type InboxMapData = z.infer<typeof inboxMapSchema>;
export type MapDelivery = z.infer<typeof mapDeliverySchema>;
export type MissingMapDelivery = z.infer<typeof missingMapDeliverySchema>;

export function inboxMapRequestQuery(query: string, search: string, page: number) {
  const parameters = new URLSearchParams(query);
  if (search) parameters.set('missingSearch', search);
  if (page > 1) parameters.set('missingPage', String(page));
  return parameters.toString();
}
