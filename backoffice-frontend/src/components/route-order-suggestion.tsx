'use client';

import { useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { apiRequest, errorMessage } from '@/lib/api';
import { routePreviewSchema, routeSuggestionSchema, type RouteDraftInput, type RoutePreview, type RouteSuggestion } from '@/lib/route-drafts';
import { formatDateTime } from '@/lib/time';
import { RouteFindingsDisclosure } from './route-findings-disclosure';
import { Card } from './ui/card';
import { Button } from './ui/button';
import { Notice } from './ui';

export type RouteComparison = { inputKey: string; revision: number; previewFingerprint?: string; result: RouteSuggestion };

type RouteTimeline = RoutePreview['timeline'];
type RouteFinding = NonNullable<RoutePreview['feasibility']>['findings'][number];

function hasStopTimes({ eta, waitMinutes, workEndAt }: RouteTimeline['stops'][number]) {
  return eta !== null || waitMinutes !== null || workEndAt !== null;
}

function hasTripTimes({ returnAt, travelMinutes, totalMinutes }: RouteTimeline) {
  return returnAt !== null || travelMinutes !== null || totalMinutes !== null;
}

function hasSchedule({ timeline }: RoutePreview) {
  return hasTripTimes(timeline) || timeline.stops.some(hasStopTimes);
}

function findingKey({ code, severity, message, deliveryId, resourceId, startsAt, endsAt }: RouteFinding) {
  return JSON.stringify([code, severity, message, deliveryId, resourceId, startsAt, endsAt]);
}

function comparisonFindings(result: RouteSuggestion, preview: RoutePreview | undefined) {
  const seen = new Set((preview?.feasibility?.findings ?? []).map(findingKey));
  const findings = [...(result.current.feasibility?.findings ?? []), ...(result.suggested?.feasibility?.findings ?? [])];
  return findings.filter((finding) => {
    const key = findingKey(finding);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function RouteOrderSuggestion({ input, revision, preview, previewStale, pointName, onApply, onComparison }: {
  input: RouteDraftInput | null; revision: number; preview?: RoutePreview; previewStale: boolean;
  pointName: (id: string) => string; onApply: (ids: string[]) => void;
  onComparison?: (comparison: RouteComparison) => void;
}) {
  const t = useTranslations('routeChecks');
  const routes = useTranslations('routes');
  const locale = useLocale();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const [record, setRecord] = useState<{ key: string; result: RouteSuggestion } | null>(null);
  const [undo, setUndo] = useState<{ ids: string[]; appliedIds: string[] } | null>(null);
  const key = JSON.stringify([input, revision, preview?.feasibility?.fingerprint]);
  const currentKey = useRef(key);
  useEffect(() => { currentKey.current = key; }, [key]);
  const stale = previewStale || record?.key !== key;
  async function suggest() {
    if (!input || pending) return;
    setPending(true); setFailure(null);
    try {
      const result = await apiRequest('/routes/suggest-order', routeSuggestionSchema, { method: 'POST', body: JSON.stringify({ ...input, objective: 'travel_minutes' }) });
      setRecord({ key, result });
      if (currentKey.current === key) onComparison?.({ inputKey: JSON.stringify(input), revision, previewFingerprint: preview?.feasibility?.fingerprint, result });
    } catch (error: unknown) { setFailure(error); } finally { setPending(false); }
  }
  async function apply() {
    if (!input || !record?.result.suggested || stale || pending) return;
    setPending(true); setFailure(null);
    try {
      const fresh = await apiRequest('/routes/preview', routePreviewSchema, { method: 'POST', body: JSON.stringify(input) });
      if (currentKey.current !== key || !fresh.feasibility || fresh.feasibility.fingerprint !== record.result.current.feasibility?.fingerprint) {
        setRecord(null); toast.error(t('suggestionStale')); return;
      }
      const ids = record.result.deliveryIds;
      if (ids.length !== input.stops.length || new Set(ids).size !== ids.length || !ids.every((id) => input.stops.some((stop) => stop.deliveryId === id))) throw new Error(t('suggestionStale'));
      setUndo({ ids: input.stops.map((stop) => stop.deliveryId), appliedIds: ids });
      onApply(ids); setRecord(null); toast.success(t('applied'));
    } catch (error: unknown) { setFailure(error); } finally { setPending(false); }
  }
  const canUndo = undo && input && undo.appliedIds.length === input.stops.length && undo.appliedIds.every((id, index) => input.stops[index]?.deliveryId === id);
  const result = record?.result;
  const currentHasSchedule = result ? hasSchedule(result.current) : false;
  const suggested = result?.suggested;
  const proposedHasSchedule = suggested ? hasSchedule(suggested) : false;
  const hasComparisonSchedule = currentHasSchedule || proposedHasSchedule;
  const hasRoadComparison = result ? result.current.road?.status === 'ready' && (!result.suggested || result.suggested.road?.status === 'ready') : preview?.road?.status === 'ready';
  return <Card className="grid gap-3 p-4 sm:p-5"><h2 className="text-base font-semibold">{t('comparison')}</h2><p className="text-xs text-muted-foreground">{t('objective')}</p>
    <div className="flex flex-wrap gap-2"><Button type="button" disabled={!input || input.stops.length < 2 || pending || previewStale} onClick={() => { void suggest(); }}>{t(pending ? 'proposing' : 'suggest')}</Button>{canUndo ? <Button type="button" variant="outline" disabled={pending} onClick={() => { onApply(undo.ids); setUndo(null); setRecord(null); toast.success(t('undone')); }}>{t('undo')}</Button> : null}</div>
    {failure ? <Notice tone="error">{errorMessage(failure, locale)}</Notice> : null}
    {result ? <>
      <Notice>{!stale && result.status === 'insufficient_data' && !hasComparisonSchedule
        ? routes('scheduleNotCalculated')
        : t(stale ? 'suggestionStale' : result.status)}</Notice>
      {hasComparisonSchedule ? <>
        <p className="text-xs text-muted-foreground">{t('orders', { count: result.evaluatedOrders })}{result.travelMinutesSaved !== null ? ` · ${t('saved', { minutes: result.travelMinutesSaved })}` : ''}</p>
        <div className={currentHasSchedule && proposedHasSchedule ? 'grid gap-3 2xl:grid-cols-2' : 'grid gap-3'}>
          {currentHasSchedule ? <OrderColumn label={t('current')} preview={result.current} pointName={pointName} /> : null}
          {suggested && proposedHasSchedule ? <OrderColumn label={t('proposed')} preview={suggested} pointName={pointName} /> : null}
        </div>
      </> : null}
      <RouteFindingsDisclosure findings={comparisonFindings(result, preview)} stopIds={input?.stops.map(({ deliveryId }) => deliveryId)} />
      {suggested ? <Button type="button" disabled={stale || pending || result.status !== 'suggested'} onClick={() => { void apply(); }}>{t('apply')}</Button> : null}
    </> : null}
    {hasComparisonSchedule ? <p className="text-xs text-muted-foreground">{t(hasRoadComparison ? 'roadEstimated' : 'estimated')}</p> : null}
  </Card>;
}

function OrderColumn({ label, preview, pointName }: { label: string; preview: RoutePreview; pointName: (id: string) => string }) {
  const t = useTranslations('routeChecks');
  const locale = useLocale();
  const { timeline } = preview;
  const timedStops = timeline.stops.map((stop, index) => ({ stop, position: index + 1 })).filter(({ stop }) => hasStopTimes(stop));
  return <section className="min-w-0 rounded-md border p-3">
    <h3 className="font-semibold">{label}</h3>
    <p className="mt-1 text-xs">{t(preview.feasibility?.status ?? 'insufficient_data')}</p>
    {timedStops.length ? <ol className="my-3 grid gap-3">{timedStops.map(({ stop, position }) => (
      <li key={stop.deliveryId} value={position} className="text-xs">
        <strong className="break-words">{position}. {pointName(stop.deliveryId)}</strong>
        <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-2 font-mono">
          {stop.eta !== null ? <><dt>{t('eta')}</dt><dd>{formatDateTime(stop.eta, locale)}</dd></> : null}
          {stop.waitMinutes !== null ? <><dt>{t('wait')}</dt><dd>{stop.waitMinutes} min</dd></> : null}
          {stop.workEndAt !== null ? <><dt>{t('finish')}</dt><dd>{formatDateTime(stop.workEndAt, locale)}</dd></> : null}
        </dl>
      </li>
    ))}</ol> : null}
    {hasTripTimes(timeline) ? <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-2 border-t pt-2 text-xs">
      {timeline.returnAt !== null ? <><dt>{t('return')}</dt><dd>{formatDateTime(timeline.returnAt, locale)}</dd></> : null}
      {timeline.travelMinutes !== null ? <><dt>{t('travel')}</dt><dd>{timeline.travelMinutes} min</dd></> : null}
      {timeline.totalMinutes !== null ? <><dt>{t('total')}</dt><dd>{timeline.totalMinutes} min</dd></> : null}
    </dl> : null}
  </section>;
}
