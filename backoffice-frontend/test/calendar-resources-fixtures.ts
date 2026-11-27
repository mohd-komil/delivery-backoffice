import type { CalendarResourceRow, ResourceCalendar, ResourceCalendarEvent } from '../src/lib/calendar-resources';

export const resourcePersonId = '85000000-0000-4000-8000-000000000001';
export const resourceVisitId = '85000000-0000-4000-8000-000000000002';
export const resourceRouteId = '85000000-0000-4000-8000-000000000003';
export const resourceDay = '2026-11-18';
export const resourceFrom = '2026-11-17T23:00:00.000Z';
export const resourceTo = '2026-11-18T23:00:00.000Z';

export function resourceVisit(overrides: Partial<Extract<ResourceCalendarEvent, { type: 'visit' }>> = {}): Extract<ResourceCalendarEvent, { type: 'visit' }> {
  return { id: 'visit:one', type: 'visit', startsAt: '2026-11-18T09:00:00Z', endsAt: '2026-11-18T10:00:00Z',
    appointmentId: resourceVisitId, deliveryId: '85000000-0000-4000-8000-000000000004', pickingName: 'DEMO/RESOURCE/ONE',
    customerName: 'Synthetic customer', crewNames: ['Saved visit team'], status: 'booked', routeId: resourceRouteId,
    confirmationState: 'awaitingCustomerConfirmation', occupiesResource: false,
    busyFrom: '2026-11-18T09:00:00Z', busyUntil: '2026-11-18T10:00:00Z', ...overrides };
}
export function resourceRoute(overrides: Partial<Extract<ResourceCalendarEvent, { type: 'route' }>> = {}): Extract<ResourceCalendarEvent, { type: 'route' }> {
  return { id: 'route:one', type: 'route', startsAt: '2026-11-18T07:00:00Z', endsAt: null,
    routeId: resourceRouteId, draftId: resourceRouteId, routeName: 'Synthetic Sicily round', status: 'returning',
    plannedReturnAt: '2026-11-18T13:00:00Z', actualReturnAt: null, bufferMinutes: 15,
    returnOverdue: true, occupiesUntilActualReturn: true, ...overrides };
}
export function resourceRow(events: ResourceCalendarEvent[] = [
  { id: 'shift:one', type: 'shift', startsAt: '2026-11-18T06:00:00Z', endsAt: '2026-11-18T17:00:00Z' },
  { id: 'break:one', type: 'break', startsAt: '2026-11-18T11:00:00Z', endsAt: '2026-11-18T11:30:00Z' },
  resourceRoute(), resourceVisit(),
]): CalendarResourceRow {
  return { id: resourcePersonId, kind: 'person', name: 'Synthetic Matteo', enabled: true, operationalStatus: null, crewNames: ['Current directory team'], plate: null, events };
}
export function resourceData(resources: CalendarResourceRow[] = [resourceRow()]): ResourceCalendar {
  return { from: resourceFrom, to: resourceTo, asOf: '2026-11-18T14:00:00.000Z', page: 1, pageSize: 10, total: resources.length, resources };
}
