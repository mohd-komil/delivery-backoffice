import { ApiError } from './api';
import { routeDraftInputSchema, routeWorkMinutes, type RouteDraftInput, type RouteJob, type RoutePreview } from './route-drafts';

export const dayWorkCheckLimit = 5;

export type DayWorkReason = 'alreadyAdded' | 'reserved' | 'workReview' | 'missingLocation' | 'missingDuration'
  | 'notChecked' | 'routeConflict' | 'noReturn' | 'lateReturn' | 'changed' | 'unchecked';
export type DayWorkFinding = NonNullable<RoutePreview['feasibility']>['findings'][number];
export type DayWorkProposal = {
  included: RouteJob[];
  omitted: Array<{ job: RouteJob; reason: DayWorkReason; finding?: DayWorkFinding }>;
  preview: RoutePreview | null;
};

const stopsSchema = routeDraftInputSchema.shape.stops;

export function dayWorkStop(job: RouteJob) {
  return {
    deliveryId: job.deliveryId,
    workMinutes: routeWorkMinutes(job),
    workDurationSource: 'remaining_estimate',
    workFingerprint: job.workFingerprint,
  } as const satisfies RouteDraftInput['stops'][number];
}

function eligibilityReason(job: RouteJob): DayWorkReason | null {
  if (job.planningStatus === 'booked' || job.planningStatus === 'confirmed' || job.appointmentId || job.workBasis === 'appointment') return 'reserved';
  if (job.planningStatus === 'unavailable' || job.workReviewReason) return 'workReview';
  if (job.hasAvailableRemaining === false) return 'reserved';
  if (!job.remaining.some(({ deliveryMilli, installationMilli, collectionMilli }) => deliveryMilli > 0 || installationMilli > 0 || collectionMilli > 0)) return 'workReview';
  if (!job.point) return 'missingLocation';
  if (!job.workFingerprint) return 'unchecked';
  const minutes = routeWorkMinutes(job);
  if (minutes === null || !stopsSchema.element.shape.workMinutes.safeParse(minutes).success) return 'missingDuration';
  return null;
}

function currentWorkReason(job: RouteJob, latest: RouteJob | undefined): DayWorkReason | null {
  if (!latest || latest.workFingerprint !== job.workFingerprint) return 'changed';
  return eligibilityReason(latest);
}

/** Check nearby jobs in the order offered by the area search. This only uses route previews. */
export async function suggestDayWork(base: RouteDraftInput, candidates: readonly RouteJob[], returnBy: string,
  check: (input: RouteDraftInput, signal: AbortSignal) => Promise<RoutePreview>, signal: AbortSignal): Promise<DayWorkProposal> {
  signal.throwIfAborted();
  const departure = Date.parse(base.departAt);
  const deadline = Date.parse(returnBy);
  if (!Number.isFinite(departure) || !Number.isFinite(deadline) || deadline <= departure) {
    throw new RangeError('Latest return must be after departure.');
  }
  const proposal: DayWorkProposal = { included: [], omitted: [], preview: null };
  const seen = new Set<string>();
  const selected = new Set(base.stops.map(({ deliveryId }) => deliveryId));
  const stops = [...base.stops];
  let checks = 0;
  for (const job of candidates) {
    signal.throwIfAborted();
    if (seen.has(job.deliveryId)) continue;
    seen.add(job.deliveryId);
    const reason = selected.has(job.deliveryId) ? 'alreadyAdded' : eligibilityReason(job);
    if (reason) { proposal.omitted.push({ job, reason }); continue; }
    const stop = dayWorkStop(job);
    const nextStops = [...stops, stop];
    if (checks >= dayWorkCheckLimit || !stopsSchema.safeParse(nextStops).success) {
      proposal.omitted.push({ job, reason: 'notChecked' });
      continue;
    }
    checks += 1;
    let preview: RoutePreview;
    try {
      preview = await check({ ...base, stops: nextStops }, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof ApiError) || (error.status !== 404 && error.status !== 409)) throw error;
      proposal.omitted.push({ job, reason: 'changed' });
      continue;
    }
    signal.throwIfAborted();
    const feasibility = preview.feasibility;
    if (!feasibility) { proposal.omitted.push({ job, reason: 'unchecked' }); continue; }
    const changed = feasibility.findings.find(({ code, deliveryId }) => code === 'work_changed_or_unreviewed' && deliveryId === job.deliveryId);
    const previousWorkChanged = feasibility.findings.some(({ code, deliveryId }) => code === 'work_changed_or_unreviewed' && deliveryId !== job.deliveryId);
    const latestJobs = new Map(preview.jobs.map((latest) => [latest.deliveryId, latest]));
    if (previousWorkChanged || proposal.included.some((previous) => currentWorkReason(previous, latestJobs.get(previous.deliveryId)))) {
      throw new ApiError(409, 'Work on the current draft changed. Refresh the draft before suggesting more stops.', 'DAY_WORK_STALE');
    }
    const currentReason = changed ? 'changed' : currentWorkReason(job, latestJobs.get(job.deliveryId));
    if (currentReason) {
      proposal.omitted.push({ job, reason: currentReason, finding: changed });
      continue;
    }
    const conflict = feasibility.findings.find(({ severity }) => severity === 'conflict');
    if (conflict || feasibility.status === 'conflict') {
      proposal.omitted.push({ job, reason: 'routeConflict', finding: conflict });
      continue;
    }
    const returnAt = preview.timeline.returnAt === null ? NaN : Date.parse(preview.timeline.returnAt);
    if (!Number.isFinite(returnAt) || returnAt < departure) { proposal.omitted.push({ job, reason: 'noReturn' }); continue; }
    if (returnAt > deadline) { proposal.omitted.push({ job, reason: 'lateReturn' }); continue; }
    proposal.included.push(job);
    proposal.preview = preview;
    selected.add(job.deliveryId);
    stops.push(stop);
  }
  return proposal;
}
