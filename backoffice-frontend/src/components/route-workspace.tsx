'use client';

import { useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { RouteJob, RoutePreview } from '@/lib/route-drafts';
import type { RouteCanvasPoint } from '@/lib/route-leaflet-map';
import { RouteWorkspaceMap } from './route-workspace-map';
import { JobRemaining } from './route-planning-panels';
import { Button } from './ui/button';
import { Card } from './ui/card';
import { GeocodingAttribution } from './delivery-geocoding';
import { DemoPointLabel } from './demo-point-label';
import { RouteFindingsDisclosure } from './route-findings-disclosure';

export function RouteWorkspace({ name, resources, points, jobs, preview, stale, proposed, canCompare, onProposed, selectedKey, onSelect, onMove, onReorder, onOpenDelivery, readOnly = false, roadLoading = false, routeVersion, showStopList = true }: {
  name: string; resources: string; points: RouteCanvasPoint[]; jobs: ReadonlyMap<string, RouteJob>; preview?: RoutePreview; stale: boolean;
  proposed: boolean; canCompare: boolean; onProposed?: (value: boolean) => void; selectedKey: string; onSelect: (key: string) => void;
  onMove?: (index: number, direction: -1 | 1) => void; onReorder?: (fromId: string, toId: string) => void; onOpenDelivery?: (id: string) => void; readOnly?: boolean; roadLoading?: boolean; routeVersion?: number; showStopList?: boolean;
}) {
  const t = useTranslations('routes');
  const check = useTranslations('routeChecks');
  const entrance = useTranslations('entranceReview');
  const locale = useLocale();
  const drag = useRef<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const timeline = preview?.timeline;
  const selected = points.find(({ key }) => key === selectedKey);
  const selectedJob = jobs.get(selectedKey);
  const time = (value: string | null | undefined) => value && !stale ? new Intl.DateTimeFormat(locale, { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(value)) : null;
  const minutes = (value: number | null | undefined) => value !== null && value !== undefined && !stale ? t('minutes', { count: value }) : null;
  const stops = points.filter(({ kind }) => kind === 'stop');
  const selectedSchedule = timeline?.stops.find(({ deliveryId }) => deliveryId === selectedKey);
  const summary = [
    { label: t('departure'), value: time(timeline?.departAt) },
    { label: t('estimatedTravel'), value: minutes(timeline?.travelMinutes) },
    { label: t('onsite'), value: minutes(timeline?.workMinutes) },
    { label: t('estimatedReturn'), value: time(timeline?.returnAt) },
  ].filter(({ value }) => showStopList || value !== null);
  const selectedTimes = selectedSchedule ? [
    { label: check('eta'), value: time(selectedSchedule.eta) },
    { label: check('finish'), value: time(selectedSchedule.workEndAt) },
  ].filter(({ value }) => showStopList || value !== null).map(({ label, value }) => `${label} ${value ?? '—'}`).join(' · ') : '';
  const findings = stale ? [] : preview?.feasibility?.findings ?? [];
  const editable = !readOnly && !proposed && !!onMove && !!onReorder;

  return <Card className="mb-5 min-w-0 overflow-hidden" data-route-workspace>
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-4 sm:px-5">
      <div className="min-w-0"><h2 className="break-words text-lg font-semibold tracking-tight">{name || t('unsavedDraft')}</h2><p className="mt-1 break-words text-xs text-muted-foreground">{resources} · Europe/Rome</p></div>
      {!readOnly ? <div role="group" aria-label={check('comparison')} className="flex rounded-md border border-border bg-muted/40 p-1">
        <Button type="button" size="sm" variant={proposed ? 'ghost' : 'default'} aria-pressed={!proposed} onClick={() => onProposed?.(false)}>{check('current')}</Button>
        <Button type="button" size="sm" variant={proposed ? 'default' : 'ghost'} disabled={!canCompare} aria-pressed={proposed} onClick={() => onProposed?.(true)}>{check('proposed')}</Button>
      </div> : null}
    </div>
    {summary.length > 0 ? <dl className="grid grid-cols-2 border-b border-border sm:grid-cols-4">
      {summary.map(({ label, value }) => <div key={label} className="border-r border-border px-4 py-3 last:border-r-0"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1 font-mono text-base font-semibold tabular-nums">{value ?? '—'}</dd></div>)}
    </dl> : null}
    {!showStopList && proposed ? <p className="border-b border-border px-4 py-2 text-xs text-muted-foreground">{t('proposedPreviewHelp')}</p> : null}
    {showStopList && stale && preview ? <p role="status" className="border-b border-border bg-warning px-4 py-2 text-xs text-warning-foreground">{t('previousTimeline')}</p> : null}
    <div className={showStopList ? "grid min-w-0 xl:grid-cols-[minmax(0,1.6fr)_minmax(20rem,1fr)]" : "min-w-0"}>
      <div className={showStopList ? "min-w-0 border-b border-border xl:border-r xl:border-b-0" : "min-w-0"}><RouteWorkspaceMap points={points} selectedKey={selectedKey} onSelect={onSelect} road={stale ? null : preview?.road} roadLoading={roadLoading} routeVersion={routeVersion} compact={!showStopList} />
        <section className="grid min-h-24 gap-2 border-t border-border px-4 py-3" aria-label={t('selectedStop')}>
          {selected ? <><div className="flex flex-wrap items-start justify-between gap-2"><div className="min-w-0"><h3 className="break-words text-sm font-semibold">{selectedJob?.customerName || selected.label}</h3>
            {selectedJob || showStopList ? <p className="mt-1 break-words text-xs text-muted-foreground">{selectedJob ? [selectedJob.address, selectedJob.city, selectedJob.pickingName].filter(Boolean).join(' · ') : selected.label}</p> : null}</div>
            {selectedJob && onOpenDelivery ? <Button type="button" variant="outline" size="sm" onClick={() => onOpenDelivery(selectedJob.deliveryId)}>{t('openDelivery')}</Button> : null}</div>
            {selectedTimes ? <p className="font-mono text-xs text-muted-foreground">{selectedTimes}</p> : null}
            {selectedJob ? <JobRemaining job={selectedJob} /> : null}
            {selected.point && selectedJob && (showStopList || !selectedJob.demoLabel) ? selectedJob.demoLabel ? <DemoPointLabel label={selectedJob.demoLabel} showHelp /> : <p className="text-xs text-muted-foreground">{entrance(selectedJob.entranceConfirmed ? 'saved' : 'suggestionReference')}</p> : null}
            {selectedJob?.geocoding && !selectedJob.demoLabel ? <div className="grid gap-1 text-xs text-muted-foreground"><GeocodingAttribution /><p>{selectedJob.geocoding.attribution}</p></div> : null}
            {!selected.point ? <p className="text-xs text-warning-foreground">{t('selectedMissingPoint')}</p> : null}</> : <p className="text-xs text-muted-foreground">{t('selectStopHint')}</p>}
        </section>
      </div>
      {showStopList ? <section className="min-w-0" aria-label={t('stopSchedule')}>
        <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3"><h3 className="text-sm font-semibold">{t('stopSchedule')}</h3><span className="text-xs text-muted-foreground">{check('eta')} / {check('finish')}</span></div>
        {!readOnly ? <p className="border-b border-border px-4 py-2 text-xs text-muted-foreground">{t(proposed ? 'proposedPreviewHelp' : 'reorderHelp')}</p> : null}
        <ol className="max-h-[660px] overflow-y-auto overscroll-contain" aria-label={t('stops')}>
          {points.map((point) => {
            const job = jobs.get(point.key);
            const index = stops.findIndex(({ key }) => key === point.key);
            const stop = timeline?.stops.find(({ deliveryId }) => deliveryId === point.key);
            const active = point.key === selectedKey;
            return <li key={point.key} data-route-stop-key={point.key} className={`border-b border-border last:border-0 ${active ? 'bg-info' : ''} ${over === point.key ? 'ring-2 ring-inset ring-ring' : ''}`}
              onDragOver={(event) => { if (drag.current && point.kind === 'stop' && editable) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setOver(point.key); } }}
              onDrop={(event) => { event.preventDefault(); const from = drag.current; drag.current = null; setOver(null); if (from && point.kind === 'stop' && editable && event.dataTransfer.getData('text/plain') === from) onReorder?.(from, point.key); }}>
              <div className="flex min-w-0 items-stretch gap-1 px-2 py-1">
                {point.kind === 'stop' && editable ? <button type="button" draggable aria-label={t('dragStop', { name: job?.customerName || point.label })}
                  title={t('reorderHelp')} className="min-h-11 min-w-11 shrink-0 cursor-grab rounded-md text-muted-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
                  onDragStart={(event) => { drag.current = point.key; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', point.key); }}
                  onDragEnd={() => { drag.current = null; setOver(null); }}>⠿</button> : <span className="min-w-9" />}
                <button type="button" aria-pressed={active} aria-label={t('selectStop', { name: job?.customerName || point.label })} onClick={() => onSelect(point.key)} className="flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-md px-1 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring">
                  <span className={`grid size-7 shrink-0 place-items-center border font-mono text-xs ${point.kind === 'stop' ? 'rounded-full' : 'rounded-md'} ${active ? 'border-info-foreground bg-info-foreground text-background' : 'border-border bg-card text-foreground'}`}>{point.badge}</span>
                  <span className="min-w-0 flex-1"><strong className="block break-words text-sm font-medium">{point.kind === 'stop' ? job?.customerName || point.label : t(point.kind === 'start' ? 'start' : 'returnWarehouse')}</strong>
                    {point.kind === 'stop' && point.progress && point.progress !== 'pending' ? <span className="mt-0.5 block text-xs text-muted-foreground">{t(point.progress === 'next' ? 'roadNextStop' : 'roadStopReported')}</span> : null}
                    <span className="mt-0.5 block break-words text-xs text-muted-foreground">{point.kind === 'stop' ? `${job?.pickingName ?? point.label} · ${minutes(stop?.workMinutes) ?? '—'}` : point.label}</span>
                    <DemoPointLabel label={job?.demoLabel ?? point.demoLabel} /></span>
                  <span className="shrink-0 text-right font-mono text-xs tabular-nums"><span className="block">{time(point.kind === 'start' ? timeline?.departAt : point.kind === 'return' ? timeline?.returnAt : stop?.eta) ?? '—'}</span>{stop ? <span className="mt-1 block text-muted-foreground">{time(stop.workEndAt) ?? '—'}</span> : null}</span>
                </button>
              </div>
              {point.kind === 'stop' && editable ? <div className="flex flex-wrap justify-end gap-1 px-3 pb-2"><Button type="button" size="sm" variant="ghost" className="min-h-11" disabled={index === 0} onClick={() => onMove?.(index, -1)}>{t('moveUp')}</Button><Button type="button" size="sm" variant="ghost" className="min-h-11" disabled={index === stops.length - 1} onClick={() => onMove?.(index, 1)}>{t('moveDown')}</Button></div> : null}
            </li>;
          })}
        </ol>
        {!stops.length ? <p className="p-4 text-sm text-muted-foreground">{t('emptyStops')}</p> : null}
      </section> : null}
    </div>
    {findings.length > 0 ? showStopList
      ? <div className="grid gap-1 border-t border-border bg-warning px-4 py-3 text-xs text-warning-foreground" role="status">{findings.slice(0, 4).map((finding, index) => <p key={`${finding.code}-${index}`}>⚠ {finding.message}</p>)}</div>
      : <div className="border-t border-border px-4 py-3"><RouteFindingsDisclosure findings={findings} stopIds={stops.map(({ key }) => key)} /></div> : null}
  </Card>;
}
