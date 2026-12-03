import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { appointmentSchema, type Appointment, type Delivery, type DeliveryDetail, type LineService } from '../src/lib/contracts';
import { deliveryDrawerSummary } from '../src/lib/delivery-drawer';
import { detailFixture, user } from './refresh-fixtures';

const day = '2026-11-10';
const reviewedAt = `${day}T08:00:00Z`;

function visitFixture(detail: DeliveryDetail, overrides: Partial<Appointment> = {}): Appointment {
  const sourceItem = detail.delivery.source.items[0];
  assert.ok(sourceItem);
  return appointmentSchema.parse({
    id: randomUUID(),
    startsAt: `${day}T09:00:00Z`,
    endsAt: `${day}T10:00:00Z`,
    status: 'booked',
    cancellationReason: null,
    returnRequestId: null,
    assignments: [],
    results: [],
    workScope: {
      revision: 1,
      sourceFingerprint: 'a'.repeat(64),
      confirmedAt: reviewedAt,
      confirmedBy: user,
      lines: [{ sourceItem, sourceLineId: sourceItem.sourceLineId, service: 'delivery_only',
        deliveryMilli: 1000, installationMilli: 0, collectionMilli: 0 }],
    },
    ...overrides,
  });
}

function crewAssignment(staffed: boolean): Appointment['assignments'][number] {
  return {
    id: randomUUID(),
    crewId: randomUUID(),
    crewName: 'DEMO Crew',
    people: staffed ? [{ id: randomUUID(), name: 'DEMO participant', external: false }] : [],
    tasks: [],
  };
}

function returnRequest(previous: Appointment): Delivery['returnRequests'][number] {
  return {
    id: randomUUID(),
    originAppointmentId: previous.id,
    reason: 'Finishing work',
    remainingWork: 'Deliver the remaining product',
    notes: null,
    photoIds: [],
    issueIds: [],
    status: 'requested',
    appointmentId: null,
    createdAt: previous.endsAt,
    resolvedAt: null,
    resolution: null,
  };
}

function firstLine(detail: DeliveryDetail): LineService {
  const line = detail.lineServices?.[0];
  assert.ok(line);
  return line;
}

void test('an inbox delivery without a visit offers to book one', () => {
  const summary = deliveryDrawerSummary(detailFixture());
  assert.deepEqual(summary.action, { kind: 'book' });
  assert.equal(summary.visit, undefined);
  assert.equal(summary.confirmation, null);
});

void test('booking a return retains the exact requested return and skips planned returns', () => {
  const detail = detailFixture();
  const previous = visitFixture(detail, { status: 'completed' });
  const request = returnRequest(previous);
  const planned = { ...returnRequest(previous), status: 'planned' as const, appointmentId: randomUUID() };
  detail.delivery.appointments = [previous];
  detail.delivery.returnRequests = [planned, request];

  const summary = deliveryDrawerSummary(detail);
  assert.deepEqual(summary.action, { kind: 'book', request });
  assert.equal(summary.request, request);
});

void test('the earliest booked visit needs assignment when its crew has no people', () => {
  const detail = detailFixture();
  const early = visitFixture(detail, { assignments: [crewAssignment(false)] });
  const late = visitFixture(detail, { startsAt: `${day}T11:00:00Z`, endsAt: `${day}T12:00:00Z` });
  detail.delivery.appointments = [late, early];

  const summary = deliveryDrawerSummary(detail);
  assert.equal(summary.visit, early);
  assert.deepEqual(summary.action, { kind: 'assign', visit: early });
  assert.equal(summary.confirmation, null);
});

void test('staffed visits prompt for customer confirmation and confirmed visits can open', () => {
  const detail = detailFixture();
  const visit = visitFixture(detail, { assignments: [crewAssignment(true)] });
  detail.delivery.appointments = [visit];

  const pending = deliveryDrawerSummary(detail);
  assert.deepEqual(pending.action, { kind: 'confirm', visit });
  assert.equal(pending.confirmation, 'awaitingCustomerConfirmation');

  const confirmed = { ...visit, customerConfirmation: { confirmedAt: reviewedAt, confirmedBy: user } };
  detail.delivery.appointments = [confirmed];

  const ready = deliveryDrawerSummary(detail);
  assert.deepEqual(ready.action, { kind: 'visit', visit: confirmed });
  assert.equal(ready.confirmation, 'customerConfirmed');
});

void test('an active visit takes priority over an earlier booking and a requested return', () => {
  const detail = detailFixture();
  const booked = visitFixture(detail);
  const active = visitFixture(detail, { status: 'in_progress', startsAt: `${day}T11:00:00Z`, endsAt: `${day}T12:00:00Z` });
  detail.delivery.appointments = [booked, active];
  detail.delivery.returnRequests = [returnRequest(visitFixture(detail, { status: 'completed' }))];

  const summary = deliveryDrawerSummary(detail);
  assert.deepEqual(summary.action, { kind: 'visit', visit: active });
  assert.equal(summary.visit, active);
  assert.equal(summary.confirmation, null);
});

void test('a source review precedes visit actions and a closed delivery opens its history', () => {
  const detail = detailFixture();
  detail.delivery.appointments = [visitFixture(detail, { status: 'in_progress' })];
  detail.delivery.sourceReview = true;
  assert.deepEqual(deliveryDrawerSummary(detail).action, { kind: 'source' });

  detail.delivery.completedAt = `${day}T12:00:00Z`;
  detail.progress = 'completed';
  const completed = deliveryDrawerSummary(detail);
  assert.deepEqual(completed.action, { kind: 'history' });
  assert.equal(completed.visit, undefined);
  assert.equal(completed.confirmation, null);
});

void test('a booked visit with outdated work opens review before confirmation', () => {
  const detail = detailFixture();
  const visit = visitFixture(detail, { assignments: [crewAssignment(true)] });
  detail.delivery.appointments = [visit];
  detail.appointmentPlanning = [{ appointmentId: visit.id, canEdit: true, reviewReason: 'work_changed' }];

  assert.deepEqual(deliveryDrawerSummary(detail).action, { kind: 'reviewVisit', visit });
});

void test('prior or otherwise blocked work opens review before booking', () => {
  const detail = detailFixture();
  const request = returnRequest(visitFixture(detail, { status: 'completed' }));
  detail.delivery.returnRequests = [request];
  detail.priorWork = { reviewRequired: true, lines: [] };
  assert.deepEqual(deliveryDrawerSummary(detail).action, { kind: 'work' });

  delete detail.priorWork;
  detail.lineServices = [{ ...firstLine(detail), planningBlockedReason: 'unknown_service', service: null }];
  assert.deepEqual(deliveryDrawerSummary(detail).action, { kind: 'work' });
});

void test('blocked damaged work points to the issue on the unreleased hold', () => {
  const detail = detailFixture();
  const line = firstLine(detail);
  detail.lineServices = [{ ...line, planningBlockedReason: 'damage_hold', availableDeliveryMilli: 0 }];
  const other: Delivery['issues'][number] = {
    id: randomUUID(), type: 'damage', description: 'Separate damage', itemIds: [line.sourceLineId], photoIds: [],
    notes: null, status: 'open', createdAt: reviewedAt, authorId: user.id, authorName: user.name, source: 'operator',
    resolution: null, resolvedAt: null, resolvedBy: null,
  };
  const related = { ...other, id: randomUUID(), description: 'Damage blocking this work' };
  const resolved = { ...other, id: randomUUID(), status: 'resolved' as const };
  detail.delivery.issues = [other, resolved, related];
  detail.delivery.workHolds = [
    { id: randomUUID(), sourceLineId: line.sourceLineId, issueId: other.id, reason: 'damage',
      createdAt: reviewedAt, createdBy: user,
      release: { at: reviewedAt, by: user, note: 'Replacement ready' } },
    { id: randomUUID(), sourceLineId: line.sourceLineId, issueId: related.id, reason: 'damage',
      createdAt: reviewedAt, createdBy: user },
  ];

  const summary = deliveryDrawerSummary(detail);
  assert.deepEqual(summary.action, { kind: 'issue', issue: related });
  assert.deepEqual(summary.openIssues, [other, related]);
});

void test('ready-to-close work prompts for delivery completion', () => {
  const detail = detailFixture();
  detail.progress = 'awaiting_closure';
  detail.lineServices = [{ ...firstLine(detail), deliveredMilli: 1000, remainingDeliveryMilli: 0, availableDeliveryMilli: 0 }];

  assert.deepEqual(deliveryDrawerSummary(detail).action, { kind: 'completion' });
});

void test('progress counts completed product lines by operation and lists each unfinished line once', () => {
  const detail = detailFixture();
  const line = firstLine(detail);
  detail.lineServices = [
    { ...line, service: 'delivery_installation', totalDeliveryMilli: 4000, deliveredMilli: 3000,
      totalInstallationMilli: 3000, installedMilli: 2000, remainingInstallationMilli: 1000, availableInstallationMilli: 1000 },
    { ...line, sourceLineId: 20, deliveredMilli: 1000, remainingDeliveryMilli: 0, availableDeliveryMilli: 0 },
    { ...line, sourceLineId: 30, service: 'installation_only', totalDeliveryMilli: 0, remainingDeliveryMilli: 0,
      availableDeliveryMilli: 0, totalInstallationMilli: 1000, installedMilli: 1000 },
    { ...line, sourceLineId: 40, service: 'collection_only', totalDeliveryMilli: 0, remainingDeliveryMilli: 0,
      availableDeliveryMilli: 0, totalCollectionMilli: 2000, remainingCollectionMilli: 2000, availableCollectionMilli: 2000 },
  ];

  const summary = deliveryDrawerSummary(detail);
  assert.deepEqual(summary.progress, [
    { operation: 'delivery', done: 1, total: 2 },
    { operation: 'installation', done: 1, total: 2 },
    { operation: 'collection', done: 0, total: 1 },
  ]);
  assert.deepEqual(summary.remaining.map(({ sourceLineId }) => sourceLineId), [10, 40]);
});
