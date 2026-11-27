import { z } from 'zod';
import { IdSchema, InstantSchema } from '../domain/model';

export const VisitEmailStateSchema = z.object({
  state: z.enum(['disabled','not_assigned','missing_email','queued','sent','send_failed','expired','confirmed','unavailable']),
  recipient: z.string().email().nullable(), sentAt: InstantSchema.nullable(), expiresAt: InstantSchema.nullable(),
  confirmedAt: InstantSchema.nullable(), canResend: z.boolean(), nextRetryAt: InstantSchema.nullable(), error: z.string().nullable(),
}).strict();
export const ResendVisitEmailSchema = z.object({ version: z.number().int().positive(), requestId: IdSchema.toLowerCase() }).strict();
export const VisitEmailTokenInputSchema = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{86}$/) }).strict();
export const PublicVisitConfirmationSchema = z.object({
  status: z.enum(['pending','confirmed','expired','invalid','unavailable']),
  visit: z.object({ pickingName: z.string(), startsAt: InstantSchema, endsAt: InstantSchema, timeZone: z.literal('Europe/Rome') }).strict().nullable(),
}).strict();
export type PublicVisitConfirmation = z.infer<typeof PublicVisitConfirmationSchema>;
export const VisitEmailCrewSchema = z.array(z.object({ name: z.string(), participants: z.array(z.string()) }).strict()).max(30);
