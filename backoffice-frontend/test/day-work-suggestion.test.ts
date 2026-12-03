import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError } from '../src/lib/api';
import { dayWorkStop, suggestDayWork, type DayWorkFinding } from '../src/lib/day-work-suggestion';
import { routeDraftInputSchema, routeJobSchema, routePreviewSchema, type RouteDraftInput, type RouteJob } from '../src/lib/route-drafts';

const depart = '2026-11-15T08:00:00.000Z';
const deadline = '2026-11-15T12:00:00.000Z';
const soon = '2026-11-15T11:00:00.000Z';

function id(index: number) {
  return `50000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

function job(index: number, patch: Partial<RouteJob> = {}): RouteJob {
  return routeJobSchema.parse({
    deliveryId: id(index), pickingName: `DEMO/${index}`, orderNames: [], customerName: 'Demo',
    address: 'Example address', city: 'Messina', point: { latitude: 38, longitude: 15 }, distanceKm: index,
    suggestedWorkMinutes: 25, planningStatus: 'unplanned', workFingerprint: String(index).padStart(64, '0'),
    remaining: [{ sourceLineId: 1, orderName: null, productName: 'Demo item', uom: 'unit', deliveryMilli: 1000, installationMilli: 0, collectionMilli: 0 }],
    ...patch,
  });
}

const draft = routeDraftInputSchema.parse({
  name: 'Day proposal demo', departAt: depart, crewId: id(90), vehicleId: id(91),
  startPointId: 'warehouse', endPointId: 'warehouse', useLocalEstimates: true,
  stops: [{ deliveryId: id(1), workMinutes: 21, workDurationSource: 'manual', customerWindow: { kind: 'unrestricted' }, workFingerprint: 'a'.repeat(64) }],
  manualEstimates: [{ fromPointId: 'warehouse', toPointId: id(1), minutes: 8 }],
  planning: { participantIds: [id(92)], participantAvailability: [], vehicleAvailability: null, transferBufferMinutes: 15 },
});

function preview(jobs: RouteJob[], returnAt: string | null = soon, findings: DayWorkFinding[] = []) {
  return routePreviewSchema.parse({
    jobs, pointContexts: [], warnings: [],
    feasibility: {
      status: findings.some(({ severity }) => severity === 'conflict') ? 'conflict' : findings.length ? 'insufficient_data' : 'feasible_estimate',
      checkedAt: depart, fingerprint: 'route-fingerprint', findings, workDurations: [],
    },
    timeline: { departAt: depart, startPointId: 'warehouse', endPointId: 'warehouse', returnDepartAt: depart, returnAt, stops: [],
      returnTravelMinutes: 20, returnTravelSource: 'local_demo', travelMinutes: 50, workMinutes: 25, waitingMinutes: 0, totalMinutes: 75 },
  });
}

void test('adds only compatible nearby work in order, preserving existing route settings and unresolved checks', async () => {
  const first = job(2);
  const conflict = job(3);
  const late = job(4);
  const noReturn = job(5);
  const final = job(6);
  const unresolved: DayWorkFinding = { severity: 'unknown', code: 'customer_window_unknown', message: 'Confirm the window' };
  const busy: DayWorkFinding = { severity: 'conflict', code: 'resource_busy', message: 'Crew is busy' };
  const before = structuredClone(draft);
  const requested: RouteDraftInput[] = [];
  const signal = new AbortController().signal;
  const proposal = await suggestDayWork(draft, [first, conflict, late, noReturn, final], deadline, async (input, previewSignal) => {
    assert.equal(previewSignal, signal);
    requested.push(input);
    switch (input.stops.at(-1)?.deliveryId) {
      case first.deliveryId: return preview([first], soon, [unresolved]);
      case conflict.deliveryId: return preview([first, conflict], soon, [busy]);
      case late.deliveryId: return preview([first, late], '2026-11-15T12:01:00.000Z');
      case noReturn.deliveryId: return preview([first, noReturn], null);
      case final.deliveryId: return preview([first, final], deadline, [unresolved]);
      default: assert.fail('Unexpected candidate');
    }
  }, signal);

  assert.deepEqual(draft, before);
  assert.deepEqual(requested.at(-1), { ...before, stops: [
    ...before.stops,
    { deliveryId: first.deliveryId, workMinutes: 25, workDurationSource: 'remaining_estimate', workFingerprint: first.workFingerprint },
    { deliveryId: final.deliveryId, workMinutes: 25, workDurationSource: 'remaining_estimate', workFingerprint: final.workFingerprint },
  ] });
  assert.deepEqual(proposal.included, [first, final]);
  assert.deepEqual(proposal.omitted, [{ job: conflict, reason: 'routeConflict', finding: busy }, { job: late, reason: 'lateReturn' }, { job: noReturn, reason: 'noReturn' }]);
  assert.equal(proposal.preview?.timeline.returnAt, deadline);
  assert.deepEqual(proposal.preview?.feasibility?.findings, [unresolved]);
});

void test('filters unusable work, deduplicates results and checks at most five eligible jobs', async () => {
  const candidates = [job(1), job(2, { planningStatus: 'confirmed' }), job(3, { hasAvailableRemaining: false }),
    job(4, { workReviewReason: 'unknown_service' }), job(5, { point: null }), job(6, { suggestedWorkMinutes: 1441 }),
    job(7, { workFingerprint: undefined }), job(8, { remaining: [] })];
  const eligible = Array.from({ length: 7 }, (_, index) => job(index + 10));
  const checked: string[] = [];
  const proposal = await suggestDayWork(draft, [...candidates, ...eligible, ...eligible], deadline, async (input) => {
    const selected = eligible.filter(({ deliveryId }) => input.stops.some((stop) => stop.deliveryId === deliveryId));
    const latest = selected.at(-1);
    assert.ok(latest);
    checked.push(latest.deliveryId);
    return preview(selected);
  }, new AbortController().signal);
  assert.deepEqual(checked, [id(10), id(11), id(12), id(13), id(14)]);
  assert.deepEqual(proposal.included, eligible.slice(0, 5));
  assert.deepEqual(proposal.omitted.map(({ reason }) => reason), [
    'alreadyAdded', 'reserved', 'reserved', 'workReview', 'missingLocation', 'missingDuration', 'unchecked', 'workReview', 'notChecked', 'notChecked',
  ]);

  const full = { ...draft, stops: Array.from({ length: 30 }, (_, index) => dayWorkStop(job(index + 100))) };
  const result = await suggestDayWork(full, [job(9)], deadline, async () => assert.fail('Full draft should not be checked'), new AbortController().signal);
  assert.deepEqual(result, { included: [], omitted: [{ job: job(9), reason: 'notChecked' }], preview: null });
});

void test('omits obsolete or unchecked previews and allows later candidates to be considered', async () => {
  const disappeared = job(2);
  const stale = job(3);
  const unreviewed = job(4);
  const unchecked = job(5);
  const later = job(6);
  const changed: DayWorkFinding = { severity: 'unknown', code: 'work_changed_or_unreviewed', message: 'Work changed', deliveryId: unreviewed.deliveryId };
  const proposal = await suggestDayWork(draft, [disappeared, stale, unreviewed, unchecked, later], deadline, async (input) => {
    switch (input.stops.at(-1)?.deliveryId) {
      case disappeared.deliveryId: throw new ApiError(404, 'Not found');
      case stale.deliveryId: return preview([{ ...stale, workFingerprint: 'b'.repeat(64) }]);
      case unreviewed.deliveryId: return preview([unreviewed], soon, [changed]);
      case unchecked.deliveryId: return { ...preview([unchecked]), feasibility: undefined };
      case later.deliveryId: return preview([later]);
      default: assert.fail('Unexpected candidate');
    }
  }, new AbortController().signal);
  assert.deepEqual(proposal.included, [later]);
  assert.deepEqual(proposal.omitted, [
    { job: disappeared, reason: 'changed' }, { job: stale, reason: 'changed', finding: undefined },
    { job: unreviewed, reason: 'changed', finding: changed }, { job: unchecked, reason: 'unchecked' },
  ]);
});

void test('rechecks candidate reservations and invalidates a proposal when earlier work changes', async () => {
  const recentlyBooked = job(2);
  const first = job(3);
  const next = job(4);
  const checkSignal = new AbortController().signal;
  const blocked = await suggestDayWork(draft, [recentlyBooked], deadline, async () =>
    preview([{ ...recentlyBooked, planningStatus: 'booked' }]), checkSignal);
  assert.deepEqual(blocked.included, []);
  assert.equal(blocked.omitted[0]?.reason, 'reserved');

  for (const changedId of [draft.stops[0]?.deliveryId, first.deliveryId]) {
    const finding: DayWorkFinding = { severity: 'unknown', code: 'work_changed_or_unreviewed', message: 'Work changed', deliveryId: changedId };
    await assert.rejects(suggestDayWork(draft, [first, next], deadline, async (input) =>
      input.stops.at(-1)?.deliveryId === first.deliveryId ? preview([first]) : preview([first, next], soon, [finding]), checkSignal),
      (error: unknown) => error instanceof ApiError && error.status === 409 && error.code === 'DAY_WORK_STALE' && /Refresh the draft/.test(error.message));
  }
});

void test('cancellation stops further previews and unexpected errors reach the caller', async () => {
  const controller = new AbortController();
  const candidate = job(2);
  let checks = 0;
  await assert.rejects(suggestDayWork(draft, [candidate, job(3)], deadline, async () => {
    checks += 1;
    controller.abort();
    return preview([candidate]);
  }, controller.signal), { name: 'AbortError' });
  assert.equal(checks, 1);
  const error = new ApiError(503, 'Unavailable');
  await assert.rejects(suggestDayWork(draft, [candidate], deadline, async () => { throw error; }, new AbortController().signal), error);
});
