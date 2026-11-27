import { z } from 'zod';
import { calendarDayBounds } from './time';

// Browser HTTP validation stays independent from the backend runtime package.
const id = z.uuid();
const instant = z.iso.datetime({ offset: true });
const interval = { id: z.string().min(1).max(200), startsAt: instant, endsAt: instant.nullable() };
const visit = z.object({
  ...interval, type: z.literal('visit'), appointmentId: id, deliveryId: id,
  pickingName: z.string(), customerName: z.string(), crewNames: z.array(z.string()), status: z.enum(['booked', 'in_progress', 'completed', 'failed']),
  routeId: id.nullable(), confirmationState: z.enum(['awaitingCustomerConfirmation', 'customerConfirmed']).nullable(),
  occupiesResource: z.boolean(), busyFrom: instant, busyUntil: instant,
}).strict();
const route = z.object({
  ...interval, type: z.literal('route'), routeId: id, draftId: id, routeName: z.string(),
  status: z.enum(['published', 'in_progress', 'returning', 'returned', 'closed']),
  plannedReturnAt: instant, actualReturnAt: instant.nullable(), bufferMinutes: z.number().int().min(0).max(240),
  returnOverdue: z.boolean(), occupiesUntilActualReturn: z.boolean(),
}).strict();
const availability = z.object({ ...interval, type: z.enum(['shift', 'break', 'absence']), endsAt: instant }).strict();
export const resourceCalendarEventSchema = z.union([visit, route, availability]);
export type ResourceCalendarEvent = z.infer<typeof resourceCalendarEventSchema>;
export type ResourceCalendarVisit = z.infer<typeof visit>;
export const resourceCalendarRowSchema = z.object({
  id, kind: z.enum(['person', 'vehicle']), name: z.string(), enabled: z.boolean(),
  operationalStatus: z.enum(['available', 'maintenance', 'out_of_service']).nullable(),
  crewNames: z.array(z.string()), plate: z.string().nullable(), events: z.array(resourceCalendarEventSchema).max(10000),
}).strict();
export type CalendarResourceRow = z.infer<typeof resourceCalendarRowSchema>;
export const resourceCalendarSchema = z.object({
  from: instant, to: instant, asOf: instant,
  page: z.number().int().positive(), pageSize: z.number().int().positive(), total: z.number().int().nonnegative(),
  resources: z.array(resourceCalendarRowSchema).max(50),
}).strict();
export type ResourceCalendar = z.infer<typeof resourceCalendarSchema>;
export const resourceCalendarPreferencesSchema = z.object({
  kind: z.enum(['person', 'vehicle']), search: z.string().max(200), busyOnly: z.boolean(), page: z.number().int().positive().max(100000),
}).strict();
export type ResourceCalendarPreferences = z.infer<typeof resourceCalendarPreferencesSchema>;
export const defaultResourceCalendarPreferences: ResourceCalendarPreferences = { kind: 'person', search: '', busyOnly: false, page: 1 };

export function resourceCalendarQuery(from: string, to: string, preferences: ResourceCalendarPreferences): string {
  return new URLSearchParams({ from, to, kind: preferences.kind, page: String(preferences.page), pageSize: '10',
    search: preferences.search.trim(), busyOnly: String(preferences.busyOnly) }).toString();
}

/** Clip a server interval to actual Rome midnights, including 23/25-hour days. */
export function resourceIntervalOnDay(startsAt: string, endsAt: string | null, day: string) {
  return clipResourceInterval(startsAt, endsAt, calendarDayBounds(day));
}

function clipResourceInterval(startsAt: string, endsAt: string | null, bounds: ReturnType<typeof calendarDayBounds>) {
  const start = Math.max(bounds.start, Date.parse(startsAt));
  const end = Math.min(bounds.end, endsAt === null ? bounds.end : Date.parse(endsAt));
  return end > start ? { start, end, left: (start - bounds.start) / (bounds.end - bounds.start) * 100,
    width: (end - start) / (bounds.end - bounds.start) * 100 } : null;
}

export function resourceEventsOnDay(events: readonly ResourceCalendarEvent[], day: string): ResourceCalendarEvent[] {
  const bounds = calendarDayBounds(day);
  return events.filter((event) => clipResourceInterval(event.startsAt, event.endsAt, bounds) !== null ||
    (event.type === 'visit' && event.occupiesResource && clipResourceInterval(event.busyFrom, event.busyUntil, bounds) !== null))
    .toSorted((left, right) => Date.parse(left.startsAt) - Date.parse(right.startsAt) || left.id.localeCompare(right.id));
}

export function resourceReservationInterval(event: ResourceCalendarEvent) {
  if (event.type === 'route') return { startsAt: event.startsAt, endsAt: event.endsAt };
  if (event.type === 'visit' && event.occupiesResource) return { startsAt: event.busyFrom, endsAt: event.busyUntil };
  return null;
}

/** Display summary only: server scheduling remains authoritative. Route child visits are not added twice. */
export function resourceDaySummary(resource: CalendarResourceRow, day: string) {
  const events = resourceEventsOnDay(resource.events, day);
  const bounds = calendarDayBounds(day);
  const intervals = resource.events.flatMap((event) => {
    const reservation = resourceReservationInterval(event);
    const clipped = reservation ? clipResourceInterval(reservation.startsAt, reservation.endsAt, bounds) : null;
    return clipped ? [{ start: clipped.start, end: clipped.end }] : [];
  }).sort((left, right) => left.start - right.start || left.end - right.end);
  let occupied = 0;
  let unionStart: number | null = null;
  let unionEnd = 0;
  for (const interval of intervals) {
    if (unionStart === null) { unionStart = interval.start; unionEnd = interval.end; }
    else if (interval.start <= unionEnd) unionEnd = Math.max(unionEnd, interval.end);
    else { occupied += unionEnd - unionStart; unionStart = interval.start; unionEnd = interval.end; }
  }
  if (unionStart !== null) occupied += unionEnd - unionStart;
  return { events, reservedMinutes: occupied / 60000,
    visitCount: events.filter((event) => event.type === 'visit').length,
    hasShift: events.some((event) => event.type === 'shift'),
    breakCount: events.filter((event) => event.type === 'break').length,
    absenceCount: events.filter((event) => event.type === 'absence').length,
    awaitingReturn: events.some((event) => event.type === 'route' && event.occupiesUntilActualReturn),
    overdueReturn: events.some((event) => event.type === 'route' && event.returnOverdue),
  };
}
