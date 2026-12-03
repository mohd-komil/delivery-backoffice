'use client';

import { Combobox } from './ui/combobox';


import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { motion, MotionConfig } from 'motion/react';
import { apiRequest, errorMessage } from '@/lib/api';
import { nearbyRadiusSchema, parseRoutePin, routeJobsSchema, routeJobHasStoredPoint, routeStopRequiresAppointment, type RouteJob, type RoutePinFields, type RoutePreview } from '@/lib/route-drafts';
import type { EntranceReviewData } from '@/lib/delivery-entrance';
import { formatDateTime } from '@/lib/time';
import { Field, Notice } from './ui';
import { EntranceReviewAction } from './entrance-review-action';
import { GeocodingAttribution } from './delivery-geocoding';
import { DemoPointLabel } from './demo-point-label';
import { WorkEstimateProvenance } from './delivery-work-time';
import { Button } from './ui/button';
import { Card } from './ui/card';
import { Input } from './ui/input';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { RouteWindowFields } from './route-planning-controls';
import { RouteDayWorkSuggestion, type DayWorkDraft } from './route-day-work-suggestion';
import type { RouteWindow } from '@/lib/route-drafts';

type StopField = { deliveryId: string; appointmentId?: string; workMinutes: string; workDurationSource?: 'manual' | 'remaining_estimate' | 'unknown'; workFingerprint?: string; customerWindow?: RouteWindow; pin?: RoutePinFields };

function stopDuration({ workDurationSource, workMinutes }: StopField, job?: RouteJob) {
  return workDurationSource === 'remaining_estimate' ? job?.suggestedWorkMinutes ?? '' : workMinutes;
}

function stopWorkMatches({ appointmentId }: StopField, job?: RouteJob) {
  return (job?.appointmentId ?? undefined) === appointmentId;
}

function stopWorkChanged({ workFingerprint }: StopField, job?: RouteJob) {
  return !!job?.workFingerprint && workFingerprint !== job.workFingerprint;
}

export function RouteStops({ stops, jobs, selectedId, onSelect, onMove, onRemove, onReorder, headerAction }: {
  stops: readonly StopField[];
  jobs: ReadonlyMap<string, RouteJob>;
  selectedId?: string;
  onSelect: (id: string) => void;
  onMove: (index: number, direction: -1 | 1) => void;
  onRemove: (id: string) => void;
  onReorder?: (fromId: string, toId: string) => void;
  headerAction?: ReactNode;
}) {
  const t = useTranslations('routes');
  const checks = useTranslations('routeChecks');
  const listId = useId();
  const dragging = useRef<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const canReorder = !!onReorder && stops.length > 1;

  function warning(stop: StopField, job: RouteJob | undefined, duration: number) {
    if (job && !stopWorkMatches(stop, job)) return t('updatingWork');
    if (job?.workReviewReason || job?.planningStatus === 'unavailable' || routeStopRequiresAppointment(job, stop.appointmentId)) {
      return t('scopeNeedsReview');
    }
    if (stopWorkChanged(stop, job)) return checks('workChanged');
    if (!Number.isFinite(duration) || duration <= 0) return t('reviewDuration');
    if (stop.pin && stop.pin.addressKey !== job?.addressKey) return t('staleCoordinates');
    if (job && !job.point && !stop.pin) return t('selectedMissingPoint');
    return null;
  }

  return <Card className="grid min-w-0 gap-2 p-3">
    <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-base font-semibold">{t('stops')}</h2>{headerAction}</div>
    {stops.length === 0 ? <p className="text-sm text-muted-foreground">{t('emptyStops')}</p> : <MotionConfig reducedMotion="user">
      <ol aria-label={t('stops')} className="grid min-w-0 gap-1.5 @min-[46rem]:max-h-[max(14rem,calc(100dvh-10rem))] @min-[46rem]:overflow-y-auto @min-[46rem]:overscroll-contain @min-[46rem]:p-0.5">
        {stops.map((stop, index) => {
          const { deliveryId } = stop;
          const job = jobs.get(deliveryId);
          const name = job?.customerName || job?.pickingName || t('unknownStop');
          const address = [job?.address, job?.city].filter(Boolean).join(', ') || t('missingAddress');
          const reference = job?.pickingName && job.pickingName !== name ? `${address} · ${job.pickingName}` : address;
          const rowId = `${listId}-${deliveryId}`;
          const minutes = Number(stopDuration(stop, job));
          const notice = warning(stop, job, minutes);
          const selected = selectedId === deliveryId;
          return <motion.li layout="position" initial={false} transition={{ duration: 0.15 }} key={deliveryId} data-route-stop-row={deliveryId}
            className={`min-w-0 rounded-md border p-1 ${selected ? 'border-info-foreground/30 bg-info/50' : 'border-border'} ${dropTarget === deliveryId ? 'ring-2 ring-ring' : ''}`}
            onDragOver={(event) => {
              if (!canReorder || !dragging.current || dragging.current === deliveryId) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = 'move';
              setDropTarget(deliveryId);
            }}
            onDrop={(event) => {
              if (!canReorder || !dragging.current) return;
              event.preventDefault();
              const from = dragging.current;
              dragging.current = null;
              setDropTarget(null);
              if (from !== deliveryId && event.dataTransfer.getData('text/plain') === from) onReorder?.(from, deliveryId);
            }}>
            <div className="flex min-w-0 items-center gap-1">
              {canReorder ? <Button type="button" size="icon" variant="ghost" className="hidden size-7 min-h-7 shrink-0 cursor-grab active:cursor-grabbing sm:inline-flex"
                aria-label={t('dragStop', { name })} title={t('reorderHelp')} draggable
                onDragStart={(event) => {
                  dragging.current = deliveryId;
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('text/plain', deliveryId);
                }}
                onDragEnd={() => { dragging.current = null; setDropTarget(null); }}><span aria-hidden="true">⠿</span></Button> : null}
              <button type="button" data-route-stop-select={deliveryId} aria-pressed={selected} aria-label={t('builderSelectedStop', { name })}
                aria-describedby={`${rowId}-address ${rowId}-duration${notice ? ` ${rowId}-notice` : ''}`} onClick={() => onSelect(deliveryId)}
                className="grid min-h-11 min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-2 rounded-md px-1 py-1 text-left hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring">
                <span className={`grid size-6 shrink-0 place-items-center rounded-full border font-mono text-xs ${selected ? 'border-info-foreground bg-info-foreground text-background' : 'border-border bg-card'}`}>{index + 1}</span>
                <span className="grid min-w-0 gap-0.5">
                  <strong className="truncate text-sm font-medium leading-4" title={name}>{name}</strong>
                  <span id={`${rowId}-address`} className="truncate text-xs text-muted-foreground" title={reference}>{reference}</span>
                  {notice ? <span id={`${rowId}-notice`} className="truncate text-xs text-warning-foreground" title={notice}>{notice}</span> : null}
                </span>
                <span id={`${rowId}-duration`} className="text-right font-mono text-xs tabular-nums text-muted-foreground">{Number.isFinite(minutes) && minutes > 0 ? t('minutes', { count: minutes }) : '—'}</span>
              </button>
              <div className="flex shrink-0 gap-0.5">
                <Button type="button" size="icon" variant="ghost" className="size-8 min-h-8" title={t('moveUp')} disabled={index === 0} onClick={() => onMove(index, -1)}>
                  <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M8 13V3m-4 4 4-4 4 4" /></svg><span className="sr-only">{t('moveUp')}</span>
                </Button>
                <Button type="button" size="icon" variant="ghost" className="size-8 min-h-8" title={t('moveDown')} disabled={index === stops.length - 1} onClick={() => onMove(index, 1)}>
                  <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M8 3v10m-4-4 4 4 4-4" /></svg><span className="sr-only">{t('moveDown')}</span>
                </Button>
                <Button type="button" size="icon" variant="ghost" className="size-8 min-h-8 text-destructive" title={t('remove')} onClick={() => onRemove(deliveryId)}>
                  <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M3 4h10M6 4V2.5h4V4M4.5 4l.5 9.5h6l.5-9.5M7 6.5v4.5m2-4.5v4.5" /></svg><span className="sr-only">{t('remove')}</span>
                </Button>
              </div>
            </div>
          </motion.li>;
        })}
      </ol>
    </MotionConfig>}
  </Card>;
}

export function RouteStopDetails({ stop, job, position, stopCount, onMoveToPosition, onDuration, onAppointment, onCoordinate, onEntranceSaved, onWindow, onDurationSource, onReview }: {
  stop: StopField;
  job?: RouteJob;
  position: number;
  stopCount: number;
  onMoveToPosition: (position: number) => void;
  onDuration: (id: string, minutes: string) => void;
  onAppointment: (id: string, appointmentId: string) => void;
  onCoordinate: (id: string, axis: 'latitude' | 'longitude', value: string) => void;
  onEntranceSaved: (id: string, value: EntranceReviewData) => void;
  onWindow: (id: string, value: RouteWindow) => void;
  onDurationSource: (id: string, value: 'manual' | 'remaining_estimate' | 'unknown') => void;
  onReview: (id: string) => void;
}) {
  const t = useTranslations('routes');
  const locale = useLocale();
  const entranceText = useTranslations('entranceReview');
  const checkText = useTranslations('routeChecks');
  const workText = useTranslations('workPlan');
  const [movePosition, setMovePosition] = useState<number | null>(null);
  const { deliveryId, appointmentId, workMinutes, workDurationSource, customerWindow, pin } = stop;
  const appointments = job?.appointmentOptions ?? [];
  const workMatches = stopWorkMatches(stop, job);
  const stale = !!pin && pin.addressKey !== job?.addressKey;
  const currentPin = stale ? undefined : pin;
  const invalid = !parseRoutePin(currentPin).success;

  return <Card key={deliveryId} data-route-editor-stop={deliveryId}
    className="grid min-w-0 gap-3 p-4 sm:p-5 [&_.field]:min-w-0 [&_[data-slot=combobox]]:max-w-full [&_[role=combobox]]:min-w-0">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-base font-semibold">{t('builderStopDetails')}</h2>
      {stopCount > 1 ? <Popover open={movePosition !== null} onOpenChange={(open) => setMovePosition(open ? position : null)}>
        <PopoverTrigger asChild>
          <Button type="button" size="sm" variant="outline">{t('builderMoveToPosition')}</Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="grid w-56 gap-2 p-3 [&_.field]:my-0">
          <Field label={t('builderPosition')}>
            <select aria-label={t('builderPosition')} value={movePosition ?? position} onChange={(event) => setMovePosition(Number(event.currentTarget.value))}>
              {Array.from({ length: stopCount }, (_, index) => index + 1).map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          </Field>
          <Button type="button" size="sm" disabled={movePosition === null || movePosition === position} onClick={() => {
            if (movePosition !== null) onMoveToPosition(movePosition);
            setMovePosition(null);
          }}>{t('builderMoveApply')}</Button>
        </PopoverContent>
      </Popover> : null}
    </div>
    <div className="grid min-w-0 items-start gap-3 sm:grid-cols-2 [&_.field]:my-0">
      <Field label={t('duration')}><Input className="w-28" type="number" min={1} max={1440} step={1} value={stopDuration(stop, job)} onChange={(event) => onDuration(deliveryId, event.target.value)} /></Field>
      <Field label={checkText('durationSource')}><Combobox value={workDurationSource ?? (workMinutes ? 'manual' : 'unknown')} onChange={(event) => { const source = event.target.value; if (source === 'manual' || source === 'remaining_estimate' || source === 'unknown') onDurationSource(deliveryId, source); }}>{(['remaining_estimate', 'manual', 'unknown'] as const).map((source) => <option key={source} value={source}>{checkText(source)}</option>)}</Combobox></Field>
    </div>
    <div className="min-w-0 border-b border-border pb-3">{job ? <JobSummary job={job} /> : <p className="text-sm font-medium">{t('unknownStop')}</p>}</div>
    {job ? <>
      <Field label={t('workSelection')}><Combobox aria-label={t('workSelection')} data-route-work-choice value={appointmentId ?? ''} onChange={(event) => onAppointment(deliveryId, event.target.value)}>
        <option value="" disabled={job.hasAvailableRemaining === false}>{t('availableWork')}</option>
        {appointmentId && !appointments.some(({ id }) => id === appointmentId) ? <option value={appointmentId} disabled>{t('unavailableAppointment')}</option> : null}
        {appointments.map((appointment) => <option key={appointment.id} value={appointment.id} disabled={appointment.needsReview}>
          {t('appointmentWorkOption', { start: formatDateTime(appointment.startsAt, locale), end: formatDateTime(appointment.endsAt, locale) })}
          {appointment.needsReview ? ` · ${t('scopeNeedsReview')}` : ''}
        </option>)}
      </Combobox></Field>
      <p className="text-xs text-muted-foreground">{t('workSelectionHelp')}</p>
      {!workMatches ? <p role="status" className="text-xs text-muted-foreground">{t('updatingWork')}</p> : <JobRemaining job={job} />}
      {job.workReviewReason ? <Notice>{job.workReviewReason === 'prior_work_review' ? workText('prior_work_review') : t(job.workReviewReason === 'stock_pending' ? 'stockPendingHelp' : 'reviewWorkHelp')}</Notice> : null}
      {routeStopRequiresAppointment(job, appointmentId) ? <Notice>{t('chooseAppointmentWork')}</Notice> : null}
    </> : null}
    {job?.suggestedWorkMinutes === null ? <p className="rounded-md border border-warning-foreground/25 bg-warning px-3 py-2 text-xs text-warning-foreground"><strong>{t('reviewDuration')}</strong> {t('reviewDurationHelp')}</p> : null}
    {job?.addressKey ? <div className="flex flex-wrap items-center gap-2">
      <EntranceReviewAction deliveryId={deliveryId} onSaved={(value) => onEntranceSaved(deliveryId, value)} />
      {job.demoLabel ? <DemoPointLabel label={job.demoLabel} showHelp /> : job.entranceConfirmed ? <span className="badge success">{entranceText('saved')}</span> : null}
    </div> : null}
    {job?.geocoding && !job.demoLabel ? <div className="space-y-1 text-xs text-muted-foreground"><GeocodingAttribution /><p className="[overflow-wrap:anywhere]">{job.geocoding.attribution}</p></div> : null}
    {job?.addressKey && !routeJobHasStoredPoint(job) ? <details className="text-xs">
      <summary className="cursor-pointer text-muted-foreground">{t('stopCoordinates')}</summary>
      <div className="mt-2 grid gap-2">
        <p className="text-muted-foreground">{t('coordinateHelp')}</p>
        {stale ? <Notice>{t('staleCoordinates')}</Notice> : null}
        <div className="grid grid-cols-2 gap-2">
          <Field label={t('latitude')}><Input inputMode="decimal" maxLength={20} value={currentPin?.latitude ?? ''} placeholder={job.point ? String(job.point.latitude) : undefined} aria-invalid={invalid || undefined} onChange={(event) => onCoordinate(deliveryId, 'latitude', event.target.value)} /></Field>
          <Field label={t('longitude')}><Input inputMode="decimal" maxLength={20} value={currentPin?.longitude ?? ''} placeholder={job.point ? String(job.point.longitude) : undefined} aria-invalid={invalid || undefined} onChange={(event) => onCoordinate(deliveryId, 'longitude', event.target.value)} /></Field>
        </div>
        {invalid ? <p role="status" className="text-destructive">{t('invalidCoordinates')}</p> : null}
      </div>
    </details> : null}
    {stopWorkChanged(stop, job) ? <div className="grid gap-2"><p className="text-xs text-warning-foreground">{checkText('workChanged')}</p><Button type="button" variant="outline" size="sm" disabled={!workMatches} onClick={() => onReview(deliveryId)}>{checkText('review')}</Button></div> : null}
    <RouteWindowFields value={customerWindow} initialWindow={appointments.find(({ id }) => id === appointmentId)} onChange={(value) => onWindow(deliveryId, value)} />
  </Card>;
}

export function JobSummary({ job }: { job: RouteJob }) {
  const t = useTranslations('routes');
  const f = useFormatter();
  return <>
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <strong className="text-sm font-medium">{job.customerName || job.pickingName}</strong>
      <span className={job.planningStatus === 'unavailable' ? 'badge danger' : job.planningStatus === 'confirmed' ? 'badge success' : 'badge neutral'}>{t(job.planningStatus)}</span>
    </div>
    <p className="mt-1 break-words text-xs text-muted-foreground">{[job.address, job.city].filter(Boolean).join(', ') || t('missingAddress')}</p>
    <p className="mt-1 break-words font-mono text-xs text-muted-foreground">{[job.pickingName, ...job.orderNames].join(' · ')}</p>
    {job.distanceKm !== null ? <p className="mt-1 text-xs text-muted-foreground">{t('distance', { km: f.number(job.distanceKm, { maximumFractionDigits: 1 }) })}</p> : null}
    {job.remainingWorkEstimate ? <WorkEstimateProvenance basis={job.remainingWorkEstimate.basis} estimate={job.remainingWorkEstimate} /> : null}
  </>;
}

export function JobRemaining({ job }: { job: RouteJob }) {
  const t = useTranslations('routes');
  const f = useFormatter();
  return job.remaining.length ? <details className="text-xs">
    <summary className="cursor-pointer text-muted-foreground">{t(job.workBasis === 'appointment' ? 'plannedWork' : 'remaining', { count: job.remaining.length })}</summary>
    <ul className="mt-2 grid gap-2 border-l border-border pl-3">{job.remaining.map((line) => {
      const amounts = [
        { label: t('deliveryWork'), quantity: line.deliveryMilli },
        { label: t('installationWork'), quantity: line.installationMilli },
        { label: t('collectionWork'), quantity: line.collectionMilli },
      ];
      return <li key={line.sourceLineId} className="grid gap-0.5">
        <p className="break-words font-medium">{line.productName}</p>
        <p className="break-words font-mono text-muted-foreground">{line.orderName ? `${line.orderName} · ` : ''}{t('sourceLine', { id: line.sourceLineId })}</p>
        <p className="break-words text-muted-foreground">{amounts.filter(({ quantity }) => quantity > 0).map(({ label, quantity }) => t('quantity', { label, quantity: f.number(quantity / 1000, { maximumFractionDigits: 3 }), uom: line.uom })).join(' · ')}</p>
      </li>;
    })}</ul>
  </details> : null;
}

export function NearbyWork({ jobs, revision, selectedIds, onAdd, dayWork, defaultAnchor }: {
  jobs: RouteJob[]; revision: number; selectedIds: string[]; onAdd: (jobs: readonly RouteJob[]) => void; dayWork?: DayWorkDraft; defaultAnchor?: RouteJob;
}) {
  const t = useTranslations('routes');
  const locale = useLocale();
  const searchInput = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState('');
  const [manualAnchor, setManualAnchor] = useState<RouteJob | null>(null);
  const [showAllJobs, setShowAllJobs] = useState(false);
  const [radius, setRadius] = useState('10');
  const [limit, setLimit] = useState(6);
  const [selection, setSelection] = useState<{ scope: string; ids: string[] } | null>(null);
  const [lastAdded, setLastAdded] = useState<{ kind: 'single'; id: string; name: string } | { kind: 'batch'; ids: string[] } | null>(null);
  const [result, setResult] = useState<{ query: string; revision: number; jobs: RouteJob[]; hasCoordinates?: boolean | null; error?: unknown } | null>(null);
  const anchorJobs = new Map([...(manualAnchor ? [manualAnchor] : []), ...jobs, ...(result?.jobs ?? []), ...(defaultAnchor ? [defaultAnchor] : [])]
    .map((job) => [job.deliveryId, job]));
  const preferred = manualAnchor ?? defaultAnchor;
  const preferredAnchor = preferred ? anchorJobs.get(preferred.deliveryId) ?? preferred : undefined;
  const anchor = showAllJobs ? undefined : preferredAnchor;
  const anchorId = anchor?.deliveryId ?? '';
  const parsedRadius = nearbyRadiusSchema.safeParse(radius);
  const validRadius = !anchorId || parsedRadius.success;
  const params = new URLSearchParams();
  if (search.trim()) params.set('search', search.trim());
  if (anchorId) {
    params.set('anchorId', anchorId);
    if (parsedRadius.success) params.set('radiusKm', String(parsedRadius.data));
  }
  const query = validRadius ? params.toString() : '';

  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void apiRequest(`/routes/jobs?${query}`, routeJobsSchema, { signal: controller.signal }).then(
        (value) => { if (!controller.signal.aborted) setResult({ query, revision, jobs: value.jobs, hasCoordinates: value.anchorHasCoordinates }); },
        (error: unknown) => {
          if (!controller.signal.aborted) setResult((previous) => ({ query, revision, jobs: previous?.query === query ? previous.jobs : [], error }));
        },
      );
    }, 180);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [query, revision]);

  const searching = !!query && (result?.query !== query || result.revision !== revision);
  const offered = !validRadius ? [] : query ? result?.jobs ?? [] : jobs;
  const choices = [...new Map(offered.map((job) => [job.deliveryId, job])).values()];
  const visibleJobs = choices.slice(0, limit);
  const current = result?.query === query && result.revision === revision ? result : null;
  const routeIds = new Set(selectedIds);
  const remainingSlots = Math.max(0, 30 - routeIds.size);
  const scope = JSON.stringify([validRadius, query, revision]);
  if (selection && selection.scope !== scope) setSelection(null);
  const chosenIds = new Set(selection?.scope === scope ? selection.ids : []);
  const batchJobs = visibleJobs.filter((job) => chosenIds.has(job.deliveryId) && canAdd(job)).slice(0, remainingSlots);
  const batchIds = new Set(batchJobs.map(({ deliveryId }) => deliveryId));

  function canAdd(job: RouteJob) {
    return validRadius && !searching && !current?.error && remainingSlots > 0 && !routeIds.has(job.deliveryId) && job.planningStatus !== 'unavailable';
  }

  function addSelected() {
    if (!batchJobs.length) return;
    onAdd(batchJobs);
    setSelection(null);
    setLastAdded({ kind: 'batch', ids: [...batchIds] });
    searchInput.current?.focus({ preventScroll: true });
  }

  function changeAreaMode(all: boolean) {
    setShowAllJobs(all);
    setLimit(6);
  }

  function addButton(job: RouteJob, label: string) {
    const alreadyAdded = routeIds.has(job.deliveryId);
    return <Button type="button" size="sm" variant="outline" data-nearby-add={job.deliveryId}
      disabled={!canAdd(job)}
      onClick={({ currentTarget }) => {
        const scopeWillChange = !showAllJobs && !preferredAnchor && !!job.point;
        const buttons = Array.from(currentTarget.closest('[data-nearby-work]')?.querySelectorAll<HTMLButtonElement>('[data-nearby-add]:enabled') ?? []);
        const next = scopeWillChange || remainingSlots <= 1 ? undefined
          : buttons.slice(buttons.indexOf(currentTarget) + 1).find((candidate) => candidate.dataset.nearbyAdd !== job.deliveryId);
        onAdd([job]);
        if (chosenIds.has(job.deliveryId)) setSelection({ scope, ids: [...batchIds].filter((id) => id !== job.deliveryId) });
        setLastAdded({ kind: 'single', id: job.deliveryId, name: job.pickingName });
        (next ?? searchInput.current)?.focus({ preventScroll: true });
      }}>{alreadyAdded ? t('added') : label}</Button>;
  }

  return <Card data-nearby-work className="grid min-w-0 gap-3 p-3">
    <Field label={t('search')}><Input ref={searchInput} type="search" value={search} maxLength={100} onChange={(event) => {
      const value = event.target.value;
      setSearch(value);
      setLimit(6);
      if (!preferredAnchor && value.trim()) setShowAllJobs(true);
    }} onKeyDown={(event) => { if (event.key === 'Enter') event.preventDefault(); }} /></Field>
    <div className="flex flex-wrap gap-2">
      {preferredAnchor ? <Button type="button" size="sm" variant="outline" className="h-auto min-h-8 whitespace-normal aria-pressed:border-ring aria-pressed:bg-accent"
        aria-pressed={!!anchor} onClick={() => changeAreaMode(false)}>{t('nearbyAround', { name: preferredAnchor.pickingName })}</Button> : null}
      <Button type="button" size="sm" variant="outline" className="aria-pressed:border-ring aria-pressed:bg-accent" aria-pressed={!anchor} onClick={() => changeAreaMode(true)}>{t('nearbyAll')}</Button>
    </div>
    <details className="min-w-0 rounded-md border border-border p-3">
      <summary className="cursor-pointer rounded text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">{t('nearbyFilters')}</summary>
      <p className="mt-2 text-xs text-muted-foreground">{t('nearbyHelp')}</p>
      <div className="mt-2 grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_6rem]">
        <Field label={t('anchor')}><Combobox value={anchorId} onChange={(event) => {
          const selected = anchorJobs.get(event.target.value);
          if (selected) setManualAnchor(selected);
          changeAreaMode(!selected);
        }}>
          <option value="">{t('anyLocation')}</option>
          {[...anchorJobs.values()].map((job) => <option key={job.deliveryId} value={job.deliveryId}>{job.customerName} · {job.pickingName}</option>)}
        </Combobox></Field>
        <Field label={t('radius')}><Input inputMode="decimal" value={radius} aria-invalid={!validRadius || undefined}
          disabled={!anchorId} onChange={(event) => { setRadius(event.target.value); setLimit(6); }} /></Field>
      </div>
    </details>
    {dayWork ? <RouteDayWorkSuggestion draft={dayWork} anchor={anchor ?? dayWork.anchor}
      radiusKm={parsedRadius.success ? parsedRadius.data : undefined} search={search} revision={revision} /> : null}
    {anchor && !routeIds.has(anchor.deliveryId) ? <div className="grid gap-2 rounded-md border border-border bg-muted/45 p-3">
      <p className="text-xs font-medium text-muted-foreground">{t('anchor')}</p>
      <JobSummary job={anchor} /><JobRemaining job={anchor} />
      <div>{addButton(anchor, t('addAnchor'))}</div>
    </div> : null}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="grid gap-1 text-xs text-muted-foreground" role="status">
        <span>{searching ? t('searching') : t('matches', { count: choices.length })}</span>
        {lastAdded?.kind === 'single' && routeIds.has(lastAdded.id) ? <span>{t('nearbyAddedStatus', { name: lastAdded.name, count: routeIds.size })}</span> : null}
        {lastAdded?.kind === 'batch' && lastAdded.ids.every((id) => routeIds.has(id)) ? <span>{t('nearbyAddedBatch', { count: lastAdded.ids.length, total: routeIds.size })}</span> : null}
      </div>
      <Button type="button" size="sm" disabled={!batchJobs.length} onClick={addSelected}>{t('nearbyAddSelected', { count: batchJobs.length })}</Button>
    </div>
    {current?.error ? <Notice tone="error">{errorMessage(current.error, locale)}</Notice> : null}
    {anchor && current?.hasCoordinates === false ? <Notice>{t('missingCoordinates')}</Notice> : null}
    {!validRadius ? <Notice>{t('invalidRadius')}</Notice> : null}
    {choices.length ? <ul className="grid gap-2" aria-busy={searching}>
      {visibleJobs.map((job) => {
        const checked = batchIds.has(job.deliveryId);
        return <li key={job.deliveryId} className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-2 rounded-md border border-border p-3">
          <label className="grid size-8 cursor-pointer place-items-center has-disabled:cursor-not-allowed">
            <Input type="checkbox" className="focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
              aria-label={t('nearbySelectPick', { name: [job.pickingName, job.customerName].filter(Boolean).join(' · ') })}
              checked={checked} disabled={!canAdd(job) || (!checked && batchJobs.length >= remainingSlots)}
              onChange={(event) => {
                const ids = [...batchIds].filter((id) => id !== job.deliveryId);
                if (event.currentTarget.checked) ids.push(job.deliveryId);
                setSelection({ scope, ids });
              }} />
          </label>
          <div className="grid min-w-0 gap-2">
            <JobSummary job={job} /><JobRemaining job={job} />
            <div>{addButton(job, t('addStop'))}</div>
          </div>
        </li>;
      })}
    </ul> : !searching && !current?.error ? <p className="text-sm text-muted-foreground">{t('noMatches')}</p> : null}
    {choices.length > limit ? <div><Button type="button" variant="ghost" size="sm" onClick={() => setLimit((value) => value + 6)}>{t('showMore')}</Button></div> : null}
  </Card>;
}

const roadMessages = {
  ready: 'roadReady',
  unconfigured: 'roadNotConfigured',
  missing_coordinates: 'roadMissingCoordinates',
  too_many_stops: 'roadTooManyStops',
  unavailable: 'roadUnavailable',
  no_route: 'roadNoRoute', snap_too_far: 'roadSnapTooFar',
} as const;

export function RouteTimeline({ preview, pointName, stale, loading, roadLoading, roadStatus, onRoadRetry, error, compact = false }: {
  preview?: RoutePreview;
  pointName: (id: string) => string;
  stale: boolean;
  loading: boolean;
  roadLoading: boolean;
  roadStatus?: keyof typeof roadMessages;
  onRoadRetry: () => void;
  error: unknown;
  compact?: boolean;
}) {
  const t = useTranslations('routes');
  const locale = useLocale();
  const timeline = preview?.timeline;
  const showValue = (value: string | number | null) => !compact || value !== null;
  const time = (instant: string | null) => instant ? formatDateTime(instant, locale) : '—';
  const minutes = (count: number | null) => count === null ? '—' : t('minutes', { count });
  const travel = (count: number | null, source: 'demo' | 'local_demo' | 'manual' | 'google' | 'osrm' | null) => {
    if (source === 'google') return <>{minutes(count)} · <span translate="no" className="whitespace-nowrap">{t('roadAttribution')}</span></>;
    if (source === 'osrm') return `${minutes(count)} · OSRM / OpenStreetMap`;
    if (source) return `${minutes(count)} · ${t(source === 'manual' ? 'manualEstimate' : source === 'local_demo' ? 'localDemo' : 'demo')}`;
    return count === null ? t('unknownTravel') : minutes(count);
  };

  const stops = timeline?.stops.map((stop, index) => ({ stop, position: index + 1 })).filter(({ stop }) => !compact
    || stop.eta !== null || stop.workEndAt !== null || stop.travelMinutes !== null || stop.waitMinutes !== null) ?? [];
  const hasReturn = timeline && (showValue(timeline.returnAt) || showValue(timeline.returnDepartAt) || showValue(timeline.returnTravelMinutes));
  const hasSchedule = timeline && (stops.length > 0 || hasReturn || timeline.totalMinutes !== null);
  const errorNotice = error ? <Notice tone="error">{errorMessage(error, locale)}</Notice> : null;
  const content = <div className="grid min-w-0 gap-4" aria-busy={loading} data-route-timeline>
    {!compact ? <div><h2 className="text-base font-semibold">{t('timeline')}</h2><p className="mt-1 text-xs text-muted-foreground">{t('estimateHelp')}</p></div> : null}
    {!compact ? errorNotice : null}
    {(!compact || loading || roadStatus) ? <div className="flex min-h-4 flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <p role="status">{loading ? t(roadLoading ? 'roadLoading' : 'calculating') : roadStatus ? t(roadMessages[roadStatus]) : null}</p>
      {!loading && roadStatus === 'unavailable' ? <Button type="button" size="sm" variant="outline" onClick={onRoadRetry}>{t('roadRetry')}</Button> : null}
    </div> : null}
    {timeline ? <>
      {stale && preview ? <p role="status" className="rounded-md border border-warning-foreground/25 bg-warning px-3 py-2 text-xs text-warning-foreground">{t('previousTimeline')}</p> : null}
      {timeline.totalMinutes === null && !stale && !compact ? <Notice>{t('missingLegHelp')}</Notice> : null}
      {!stale && preview?.warnings.length ? <Notice><ul className="grid gap-2 text-xs">{preview.warnings.map((warning) => <li key={JSON.stringify([warning.fromPointId, warning.toPointId])}>
        <p className="break-words font-medium">{pointName(warning.fromPointId)} → {pointName(warning.toPointId)}</p>
        <p>{t(warning.code === 'manual_estimate_stale' ? 'manualStale' : 'manualUnverified')}</p>
      </li>)}</ul></Notice> : null}
      {!compact || hasSchedule ? <><div className="grid gap-3 rounded-md border border-info-foreground/30 bg-info p-3 sm:grid-cols-2">
        <div><p className="text-xs font-medium text-info-foreground">{t('departure')}</p><p className="mt-1 break-words text-xs">{pointName(timeline.startPointId)}</p><time dateTime={timeline.departAt} className="mt-1 block font-mono text-sm font-medium tabular-nums">{time(timeline.departAt)}</time></div>
        {showValue(timeline.returnAt) ? <div><p className="text-xs font-medium text-info-foreground">{t('estimatedReturn')}</p><p className="mt-1 break-words text-xs">{pointName(timeline.endPointId)}</p><time dateTime={timeline.returnAt ?? undefined} className="mt-1 block font-mono text-sm font-medium tabular-nums">{time(timeline.returnAt)}</time></div> : null}
      </div>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[
          { label: t('total'), value: timeline.totalMinutes },
          { label: t('travel'), value: timeline.travelMinutes },
          { label: t('onsite'), value: timeline.workMinutes },
          { label: t('waiting'), value: timeline.waitingMinutes },
        ].filter(({ value }) => showValue(value)).map(({ label, value }) => <div key={label} className="rounded-md border border-border p-2">
          <dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1 font-mono text-sm font-medium tabular-nums">{minutes(value)}</dd>
        </div>)}
      </dl>
      {!compact ? <p className="text-xs text-muted-foreground">{t('totalFormula')}</p> : null}
      {stops.length ? <ol className="grid gap-2">{stops.map(({ stop, position }) => <li key={stop.deliveryId} value={position} className="grid gap-1 rounded-md border border-border p-3">
        <div className="flex flex-wrap items-center gap-2"><strong className="text-sm font-medium">{position}. {pointName(stop.deliveryId)}</strong>{stop.late ? <span className="badge danger">{t('late')}</span> : null}</div>
        <p className="break-words text-xs text-muted-foreground">{t('travelFrom', { name: pointName(stop.fromPointId) })}</p>
        <dl className="grid gap-1 text-xs sm:grid-cols-[auto_minmax(0,1fr)]">
          {showValue(stop.travelStartAt) ? <><dt className="text-muted-foreground">{t('legDeparture')}</dt><dd className="font-mono tabular-nums">{time(stop.travelStartAt)}</dd></> : null}
          {showValue(stop.travelMinutes) ? <><dt className="text-muted-foreground">{t('travel')}</dt><dd>{travel(stop.travelMinutes, stop.travelSource)}</dd></> : null}
          {showValue(stop.eta) ? <><dt className="text-muted-foreground">{t('eta')}</dt><dd className="font-mono tabular-nums">{time(stop.eta)}</dd></> : null}
          {showValue(stop.workMinutes) ? <><dt className="text-muted-foreground">{t('onsite')}</dt><dd>{minutes(stop.workMinutes)}</dd></> : null}
          {showValue(stop.workStartAt) ? <><dt className="text-muted-foreground">{t('workStarts')}</dt><dd className="font-mono tabular-nums">{time(stop.workStartAt)}</dd></> : null}
          {showValue(stop.workEndAt) ? <><dt className="text-muted-foreground">{t('workEnds')}</dt><dd className="font-mono tabular-nums">{time(stop.workEndAt)}</dd></> : null}
          {stop.waitMinutes !== null && (compact || stop.waitMinutes > 0) ? <><dt className="text-muted-foreground">{t('waiting')}</dt><dd>{minutes(stop.waitMinutes)}</dd></> : null}
          {stop.windowStatus === 'confirmed' && showValue(stop.windowStart) && showValue(stop.windowEnd) ? <><dt className="text-muted-foreground">{t('confirmedWindow')}</dt><dd>{time(stop.windowStart)} → {time(stop.windowEnd)}</dd></> : null}
        </dl>
        {!compact && stop.windowStatus === 'ambiguous' ? <p className="mt-1 text-xs text-warning-foreground">{t('ambiguousWindow')}</p> : null}
      </li>)}</ol> : null}
      {hasReturn ? <div className="rounded-md border border-border p-3">
        <p className="text-xs font-medium text-muted-foreground">{t('returnLeg')}</p>
        {showValue(timeline.returnDepartAt) ? <p className="mt-1 text-xs">{t('lastWorkEnds')} · <time dateTime={timeline.returnDepartAt ?? undefined} className="font-mono tabular-nums">{time(timeline.returnDepartAt)}</time></p> : null}
        {showValue(timeline.returnTravelMinutes) ? <p className="mt-1 text-xs text-muted-foreground">{travel(timeline.returnTravelMinutes, timeline.returnTravelSource)}</p> : null}
        {showValue(timeline.returnAt) ? <p className="mt-1 break-words text-sm font-medium">{pointName(timeline.endPointId)} · <time dateTime={timeline.returnAt ?? undefined} className="font-mono tabular-nums">{time(timeline.returnAt)}</time></p> : null}
      </div> : null}</> : null}
      {!compact ? <p className="text-xs text-muted-foreground">{t('windowHelp')}</p> : null}
    </> : !compact && !loading && !error ? <p className="text-sm text-muted-foreground">{t('emptyTimeline')}</p> : null}
  </div>;
  if (!compact) return <Card className="min-w-0 border-info-foreground/30 p-4 sm:p-5">{content}</Card>;

  return <>
    {errorNotice}
    {hasSchedule || (preview?.warnings.length && !stale) ? <details className="rounded-lg border border-border bg-card p-4">
      <summary className="cursor-pointer rounded-sm text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">{t('timeline')}</summary>
      <div className="mt-3">{content}</div>
    </details> : null}
  </>;
}

