import type { Appointment, Delivery, DeliveryDetail } from './contracts';
import { visitConfirmationState } from './visit-confirmation';
import { visitWorkReviewReason, workLineBlocked, workOperations } from './visit-work';

export type DeliveryDrawerAction =
  | { kind: 'book'; request?: Delivery['returnRequests'][number] }
  | { kind: 'visit' | 'assign' | 'confirm' | 'reviewVisit'; visit: Appointment }
  | { kind: 'issue'; issue?: Delivery['issues'][number] }
  | { kind: 'source' | 'work' | 'history' | 'completion' };

export function deliveryDrawerSummary(detail: DeliveryDetail) {
  const { delivery, lineServices } = detail;
  const byStart = (left: Appointment, right: Appointment) => Date.parse(left.startsAt) - Date.parse(right.startsAt);
  const active = delivery.appointments.filter(({ status }) => status === 'in_progress').sort(byStart)[0];
  const booked = delivery.appointments.filter(({ status }) => status === 'booked').sort(byStart)[0];
  const visit = delivery.completedAt ? undefined : active ?? booked;
  const staffed = visit?.assignments.some(({ people }) => people.length > 0) ?? false;
  const confirmation = visit ? visitConfirmationState(visit, staffed) : null;
  const openIssues = delivery.issues.filter(({ status }) => status === 'open');
  const holds = delivery.workHolds?.filter(({ release }) => !release) ?? [];
  const relatedIssue = openIssues.find(({ id }) => holds.some(({ issueId }) => issueId === id));
  const request = delivery.returnRequests.find(({ status }) => status === 'requested');
  const remaining = lineServices?.filter((line) => workOperations.some(({ remaining }) => line[remaining] > 0)) ?? [];
  const canBook = !lineServices || lineServices.some((line) =>
    !workLineBlocked(line, false) && workOperations.some(({ available }) => line[available] > 0));
  const progress = workOperations.flatMap((operation) => {
    const lines = lineServices?.filter((line) => line[operation.total] > 0) ?? [];
    if (lines.length === 0) return [];
    return [{ operation: operation.label, total: lines.length, done: lines.filter((line) => line[operation.remaining] === 0).length }];
  });
  const planning = detail.appointmentPlanning?.find(({ appointmentId }) => appointmentId === visit?.id);
  const action = nextAction();

  function nextAction(): DeliveryDrawerAction {
    if (delivery.completedAt) return { kind: 'history' };
    if (delivery.sourceReview) return { kind: 'source' };
    if (visit?.status === 'in_progress') return { kind: 'visit', visit };
    if (visit) {
      const review = visitWorkReviewReason(visit.workScope, planning);
      if (visit.lineWorkReviewRequired || (planning?.canEdit && lineServices && review && review !== 'stock_pending')) {
        return { kind: 'reviewVisit', visit };
      }
      if (!staffed) return { kind: 'assign', visit };
      if (confirmation === 'awaitingCustomerConfirmation') return { kind: 'confirm', visit };
      return { kind: 'visit', visit };
    }
    if (detail.priorWork?.reviewRequired) return { kind: 'work' };
    if (canBook && request) return { kind: 'book', request };
    if (!canBook && holds.length) return { kind: 'issue', issue: relatedIssue };
    if (detail.views.includes('issues') && openIssues.length > 0) return { kind: 'issue', issue: openIssues[0] };
    if (detail.progress === 'awaiting_closure') return { kind: 'completion' };
    if (canBook) return { kind: 'book' };
    return { kind: 'work' };
  }

  return { action, confirmation, openIssues, progress, remaining, request, visit };
}
