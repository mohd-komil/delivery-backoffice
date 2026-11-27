import type { CrewRoute } from './route-contracts';

export function visitAwaitingCustomerConfirmation(visit: Pick<CrewRoute['stops'][number], 'status' | 'confirmationStatus'>): boolean {
  return visit.status === 'booked' && visit.confirmationStatus === 'awaiting_customer_confirmation';
}

export function routeAwaitingCustomerConfirmation(route: Pick<CrewRoute, 'status' | 'stops'>): boolean {
  return (route.status === 'published' || route.status === 'in_progress') && route.stops.some((stop) => !stop.skipped && visitAwaitingCustomerConfirmation(stop));
}
