import { z } from 'zod';
import type { CalendarFilters } from './calendar-filters';
import { calendarPeriodDays } from './calendar-period';
import { resourceCalendarPreferencesSchema } from './calendar-resources';

const storedDate = z.string().length(10).refine((value) => {
  try { calendarPeriodDays(value, 'day'); return true; }
  catch { return false; }
}, 'Use a valid calendar date');
const geography = z.string().min(1).max(200).nullable().optional();
const calendarFilters = z.object({
  city: geography, province: geography, postalCode: geography,
  crewId: z.uuid().nullable().optional(), crewName: z.string().max(2000).nullable().optional(),
  customerName: z.string().max(250),
}).strict() satisfies z.ZodType<CalendarFilters>;
const scrollOffset = z.number().int().min(0).max(10_000_000).default(0);

/** UI preferences only. Fetched deliveries, participant profiles and session values do not belong here. */
export const calendarContextSchema = z.object({
  anchor: storedDate, mode: z.enum(['day', 'week', 'month']), layout: z.enum(['grid', 'agenda', 'resources']),
  resources: resourceCalendarPreferencesSchema.optional(),
  filters: calendarFilters,
  selectedDay: storedDate.nullable(), selectedAppointmentId: z.uuid().nullable(),
  agendaPage: z.number().int().positive().max(100_000),
  gridScrollLeft: scrollOffset, gridScrollTop: scrollOffset,
}).strict();
export type CalendarContext = z.infer<typeof calendarContextSchema>;

const operatorIdSchema = z.uuid().toLowerCase();
const envelopeSchema = z.object({ version: z.literal(1), operatorId: operatorIdSchema, context: calendarContextSchema }).strict();
const maximumStoredLength = 8192;

function storageIdentity(operatorId: string | undefined) {
  const parsed = operatorIdSchema.safeParse(operatorId);
  return parsed.success ? { id: parsed.data, key: `delivery-backoffice:calendar:v1:${parsed.data}` } : null;
}

/** Read after the client is ready; obtaining window.localStorage itself may also need a caller's try/catch. */
export function readCalendarContext(storage: Pick<Storage, 'getItem'> | null | undefined, operatorId: string | undefined, fallback: CalendarContext): CalendarContext {
  try {
    const identity = storageIdentity(operatorId);
    if (!storage || !identity) return fallback;
    const raw: unknown = storage.getItem(identity.key);
    if (typeof raw !== 'string' || raw.length > maximumStoredLength) return fallback;
    const value: unknown = JSON.parse(raw);
    const parsed = envelopeSchema.safeParse(value);
    return parsed.success && parsed.data.operatorId === identity.id ? parsed.data.context : fallback;
  } catch { return fallback; }
}

/** Failed storage is a lost preference, never a reason to block calendar work. */
export function writeCalendarContext(storage: Pick<Storage, 'setItem'> | null | undefined, operatorId: string | undefined, context: CalendarContext): boolean {
  try {
    const identity = storageIdentity(operatorId);
    const parsed = calendarContextSchema.safeParse(context);
    if (!storage || !identity || !parsed.success) return false;
    const value = JSON.stringify({ version: 1, operatorId: identity.id, context: parsed.data });
    if (value.length > maximumStoredLength) return false;
    storage.setItem(identity.key, value);
    return true;
  } catch { return false; }
}
