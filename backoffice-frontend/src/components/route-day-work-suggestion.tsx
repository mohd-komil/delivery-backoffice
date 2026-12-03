'use client';

import { useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { apiRequest, ApiError, errorMessage } from '@/lib/api';
import { suggestDayWork, type DayWorkProposal } from '@/lib/day-work-suggestion';
import { routeJobsSchema, routePreviewSchema, type RouteDraftInput, type RouteJob } from '@/lib/route-drafts';
import { bookingTimeOptions, calendarDay, formatDateTime } from '@/lib/time';
import { RouteFeasibility } from './route-planning-controls';
import { Field, Notice } from './ui';
import { Button } from './ui/button';
import { Input } from './ui/input';

export type DayWorkDraft = {
  input: RouteDraftInput | null;
  anchor?: RouteJob;
  onApply: (jobs: readonly RouteJob[]) => void;
};

export function RouteDayWorkSuggestion({ draft, anchor, radiusKm, search, revision }: {
  draft: DayWorkDraft;
  anchor?: RouteJob;
  radiusKm?: number;
  search: string;
  revision: number;
}) {
  const t = useTranslations('routeDayWork');
  const [cutoff, setCutoff] = useState('');
  const input = draft.input;
  const options = input && cutoff ? bookingTimeOptions(calendarDay(input.departAt) + 'T' + cutoff) : [];
  const first = options[0];
  const returnBy = input && options.length === 1 && first && Date.parse(first.value) > Date.parse(input.departAt) ? first.value : null;
  const ready = input?.crewId && input.vehicleId && input.stops.length < 30 && anchor && radiusKm !== undefined;
  const query = ready ? new URLSearchParams({
    anchorId: anchor.deliveryId, radiusKm: String(radiusKm),
    ...(search.trim() ? { search: search.trim() } : {}),
  }).toString() : null;

  return <details className="grid min-w-0 rounded-md border border-info-foreground/30 bg-info/35 p-3">
    <summary className="cursor-pointer rounded text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">{t('title')}</summary>
    <div className="mt-3 grid gap-3">
      <p className="text-xs text-muted-foreground">{t('intro')}</p>
      {anchor ? <p className="break-words text-xs font-medium">{t('anchor', { picking: anchor.pickingName })}</p> : null}
      {!ready ? <p className="text-xs text-muted-foreground">{t('setup')}</p> : <>
        <Field label={t('returnBy')}>
          <Input type="time" value={cutoff}
            onChange={(event) => setCutoff(event.target.value)} aria-invalid={Boolean(cutoff && !returnBy) || undefined}
            onKeyDown={(event) => { if (event.key === 'Enter') event.preventDefault(); }} />
        </Field>
        {cutoff && !returnBy ? <p className="text-xs text-warning-foreground" role="status">{t('returnInvalid')}</p> : null}
      </>}
      {ready && query ? <DayWorkCheck key={JSON.stringify([input, returnBy, query, revision])}
        base={input} returnBy={returnBy} jobsQuery={query} onApply={draft.onApply} /> : null}
    </div>
  </details>;
}

type CheckState = { kind: 'searching' } | { kind: 'noCoordinates' } | { kind: 'error'; error: unknown }
  | { kind: 'ready'; proposal: DayWorkProposal };

function DayWorkCheck({ base, returnBy, jobsQuery, onApply }: {
  base: RouteDraftInput;
  returnBy: string | null;
  jobsQuery: string;
  onApply: DayWorkDraft['onApply'];
}) {
  const t = useTranslations('routeDayWork');
  const locale = useLocale();
  const controller = useRef<AbortController | null>(null);
  const [state, setState] = useState<CheckState | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  async function check() {
    if (!returnBy || controller.current) return;
    const pending = new AbortController();
    controller.current = pending;
    const { signal } = pending;
    setState({ kind: 'searching' });
    try {
      const nearby = await apiRequest('/routes/jobs?' + jobsQuery, routeJobsSchema, { signal });
      if (signal.aborted) return;
      if (nearby.anchorHasCoordinates !== true) { setState({ kind: 'noCoordinates' }); return; }
      const proposal = await suggestDayWork(base, nearby.jobs, returnBy,
        (input, checkSignal) => apiRequest('/routes/preview', routePreviewSchema, {
          method: 'POST', body: JSON.stringify(input), signal: checkSignal,
        }), signal);
      if (!signal.aborted) setState({ kind: 'ready', proposal });
    } catch (error: unknown) {
      if (!signal.aborted) setState({ kind: 'error', error });
    } finally {
      if (controller.current === pending) controller.current = null;
    }
  }

  return <div className="grid gap-3" aria-busy={state?.kind === 'searching'}>
    <div><Button type="button" size="sm" variant="outline" disabled={!returnBy || state?.kind === 'searching'} onClick={() => { void check(); }}>
      {t(state?.kind === 'searching' ? 'checking' : 'suggest')}
    </Button></div>
    {state?.kind === 'noCoordinates' ? <Notice>{t('noCoordinates')}</Notice> : null}
    {state?.kind === 'error' ? <Notice tone="error">{state.error instanceof ApiError && state.error.code === 'DAY_WORK_STALE' ? t('stale') : errorMessage(state.error, locale)}</Notice> : null}
    {state?.kind === 'ready' ? <DayWorkReview proposal={state.proposal} onApply={onApply} /> : null}
  </div>;
}

function DayWorkReview({ proposal, onApply }: { proposal: DayWorkProposal; onApply: DayWorkDraft['onApply'] }) {
  const t = useTranslations('routeDayWork');
  const routes = useTranslations('routes');
  const checkText = useTranslations('routeChecks');
  const locale = useLocale();
  const { included, omitted, preview } = proposal;
  const timeline = preview?.timeline;
  const minute = (count: number | null) => count === null ? '—' : routes('minutes', { count });
  const pointName = (id: string) => preview?.jobs.find((job) => job.deliveryId === id)?.pickingName ?? routes('unknownStop');

  return <div className="grid gap-3">
    {included.length ? <>
      <div className="grid gap-2 rounded-md border border-border bg-background p-3 text-xs" role="status">
        <p className="font-medium">{t('included')}</p>
        <ol className="grid gap-1">
          {included.map((job) => {
            const stop = timeline?.stops.find(({ deliveryId }) => deliveryId === job.deliveryId);
            return <li key={job.deliveryId} className="flex flex-wrap gap-x-2 gap-y-1">
              <strong>{job.pickingName}</strong>
              {stop?.workStartAt ? <time dateTime={stop.workStartAt}>{formatDateTime(stop.workStartAt, locale)}</time> : null}
              {stop ? <span className="text-muted-foreground">{minute(stop.workMinutes)}</span> : null}
            </li>;
          })}
        </ol>
        {timeline?.returnAt ? <p className="font-medium">{t('returnAt', { time: formatDateTime(timeline.returnAt, locale) })}</p> : null}
        {timeline ? <p>{t('totals', { travel: minute(timeline.travelMinutes), work: minute(timeline.workMinutes) })}</p> : null}
      </div>
      <p className="text-xs text-muted-foreground">{t('review')}</p>
      {preview?.feasibility?.findings.length ? <details className="grid gap-2 text-xs">
        <summary className="cursor-pointer rounded font-medium focus-visible:outline-2 focus-visible:outline-ring">{checkText('title')}</summary>
        <div className="mt-2"><RouteFeasibility preview={preview} stale={false} pointName={pointName} /></div>
      </details> : null}
      <div><Button type="button" size="sm" onClick={() => { onApply(included); toast.success(t('applied')); }}>{t('apply', { count: included.length })}</Button></div>
    </> : <p className="text-sm text-muted-foreground" role="status">{t(omitted.length ? 'noFit' : 'empty')}</p>}
    {omitted.length ? <details className="text-xs">
      <summary className="cursor-pointer rounded font-medium focus-visible:outline-2 focus-visible:outline-ring">{t('omitted', { count: omitted.length })}</summary>
      <ul className="mt-2 grid max-h-60 gap-2 overflow-auto">
        {omitted.map(({ job, reason, finding }) => <li key={job.deliveryId} className="rounded border border-border bg-background p-2">
          <strong>{job.pickingName}</strong>
          <p>{t(`reasons.${reason}`)}</p>
          {finding ? <p className="mt-1 text-muted-foreground">{finding.message}</p> : null}
        </li>)}
      </ul>
    </details> : null}
  </div>;
}
