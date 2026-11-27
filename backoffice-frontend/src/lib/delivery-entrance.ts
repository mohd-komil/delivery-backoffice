import { z } from 'zod';
import { mapCoordinatesSchema } from './map-coordinates';
import { geocodingMetadataSchema } from './delivery-geocoding';
import { demoPointLabelSchema } from './demo-point';

const addressKey = z.string().regex(/^[a-f0-9]{64}$/);
export const entrancePointSchema = mapCoordinatesSchema;
export type EntrancePoint = z.infer<typeof entrancePointSchema>;

export const entranceReviewSchema = z.object({
  addressKey,
  deliveryVersion: z.number().int().positive(),
  entrance: z.object({
    point: entrancePointSchema,
    version: z.number().int().positive(),
    confirmedAt: z.iso.datetime({ offset: true }),
    confirmedBy: z.object({ id: z.uuid(), name: z.string() }),
    demoLabel: demoPointLabelSchema.nullable().optional(),
  }).nullable(),
  stale: z.boolean(),
  address: z.object({ street: z.string().nullable(), city: z.string().nullable(), country: z.string().nullable() }),
  referencePoint: entrancePointSchema.nullable(),
  referenceGeocoding: geocodingMetadataSchema.optional(),
  mapConfig: z.object({ key: z.string().min(1), mapId: z.string().optional() }).nullable().default(null),
});
export type EntranceReviewData = z.infer<typeof entranceReviewSchema>;

export type EntranceReviewSave = {
  addressKey: string;
  deliveryVersion: number;
  version: number | null;
  point: EntrancePoint;
  confirmed: true;
  demoLabel?: string | null;
};

export const entranceSuggestionSchema = z.object({ addressKey }).and(z.union([
  z.object({
    status: z.enum(['exact', 'approximate']),
    point: entrancePointSchema,
    source: z.enum(['google', 'source', 'geoapify']),
    attribution: z.string().min(1).max(2048).optional(),
  }),
  z.object({
    status: z.enum(['ambiguous', 'not_found', 'unconfigured', 'unavailable', 'rate_limited', 'missing_address', 'outside_demo', 'not_requested', 'pending', 'invalid_address', 'quota_exceeded']),
    point: z.null(),
    source: z.null(),
  }),
]));
export type EntranceSuggestion = z.infer<typeof entranceSuggestionSchema>;
