import { z } from 'zod';
import { IdSchema, InstantSchema } from '../domain/model';

export const ResourceCalendarQuerySchema = z.object({
  from: InstantSchema, to: InstantSchema,
  kind: z.enum(['person', 'vehicle']).default('person'),
  page: z.coerce.number().int().positive().max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
  search: z.string().trim().max(200).default(''),
  busyOnly: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
}).strict().refine(({ from, to }) => {
  const duration = Date.parse(to) - Date.parse(from);
  // A 42-cell Rome month crossing autumn DST lasts 42 days plus one hour.
  return duration > 0 && duration <= 43 * 86400000;
}, 'Choose a positive resource calendar period of up to 43 elapsed days');

const interval = { id: z.string().min(1).max(200), startsAt: InstantSchema, endsAt: InstantSchema.nullable() };
export const ResourceCalendarVisitSchema = z.object({
  ...interval, type: z.literal('visit'), appointmentId: IdSchema, deliveryId: IdSchema,
  pickingName: z.string(), customerName: z.string(), crewNames: z.array(z.string()),
  status: z.enum(['booked', 'in_progress', 'completed', 'failed']), routeId: IdSchema.nullable(),
  confirmationState: z.enum(['awaitingCustomerConfirmation', 'customerConfirmed']).nullable(),
  occupiesResource: z.boolean(), busyFrom: InstantSchema, busyUntil: InstantSchema,
}).strict();
export const ResourceCalendarRouteSchema = z.object({
  ...interval, type: z.literal('route'), routeId: IdSchema, draftId: IdSchema, routeName: z.string(),
  status: z.enum(['published', 'in_progress', 'returning', 'returned', 'closed']),
  plannedReturnAt: InstantSchema, actualReturnAt: InstantSchema.nullable(),
  bufferMinutes: z.number().int().min(0).max(240), returnOverdue: z.boolean(), occupiesUntilActualReturn: z.boolean(),
}).strict();
export const ResourceCalendarAvailabilitySchema = z.object({
  ...interval, type: z.enum(['shift', 'break', 'absence']), endsAt: InstantSchema,
}).strict();
export const ResourceCalendarEventSchema = z.union([ResourceCalendarVisitSchema, ResourceCalendarRouteSchema, ResourceCalendarAvailabilitySchema]);
export type ResourceCalendarEvent = z.infer<typeof ResourceCalendarEventSchema>;
export const ResourceCalendarRowSchema = z.object({
  id: IdSchema, kind: z.enum(['person', 'vehicle']), name: z.string(), enabled: z.boolean(),
  crewNames: z.array(z.string()), plate: z.string().nullable(),
  operationalStatus: z.enum(['available', 'maintenance', 'out_of_service']).nullable(),
  events: z.array(ResourceCalendarEventSchema).max(10000),
}).strict();
export const ResourceCalendarSchema = z.object({
  from: InstantSchema, to: InstantSchema, asOf: InstantSchema,
  page: z.number().int().positive(), pageSize: z.number().int().positive(), total: z.number().int().nonnegative(),
  resources: z.array(ResourceCalendarRowSchema).max(50),
}).strict();
export type ResourceCalendar = z.infer<typeof ResourceCalendarSchema>;
