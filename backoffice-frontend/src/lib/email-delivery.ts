import { z } from 'zod';

export const emailFilters = ['attention','all','queued','sent','confirmed','send_failed','expired','missing_email','not_sent'] as const;
export type EmailFilter = typeof emailFilters[number];
const state = z.enum(['queued','sent','confirmed','send_failed','expired','missing_email','not_sent','revoked','unavailable']);
const instant = z.string().datetime({offset:true}).nullable();
export const emailDeliverySchema = z.object({
  items:z.array(z.object({deliveryId:z.uuid(),appointmentId:z.uuid(),version:z.number().int().positive(),
    pickingName:z.string(),customerName:z.string(),recipient:z.string().nullable(),startsAt:z.string(),endsAt:z.string(),state,
    attempts:z.number().int().nonnegative(),createdAt:instant,sentAt:instant,nextRetryAt:instant,expiresAt:instant,
    canResend:z.boolean(),retriesExhausted:z.boolean(),
    failureCode:z.enum(['authorization_required','configuration','recipient_not_allowed','rate_limited','provider_unavailable','delivery_failed']).nullable(),
  })),total:z.number().int().nonnegative(),page:z.number().int().positive(),pageSize:z.literal(10),
  summary:z.array(z.object({state,count:z.number().int().nonnegative()})),
  transport:z.object({configured:z.boolean(),mode:z.enum(['gmail_api','smtp','local']).nullable(),authorizationRequired:z.boolean()}),
});
export type EmailDeliveryData = z.infer<typeof emailDeliverySchema>;
