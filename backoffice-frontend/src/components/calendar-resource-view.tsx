'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { useLocale, useTranslations } from 'next-intl';
import { apiRequest, errorMessage } from '@/lib/api';
import type { CalendarMode } from '@/lib/calendar-period';
import { defaultResourceCalendarPreferences, resourceCalendarQuery, resourceCalendarSchema, resourceDaySummary, type ResourceCalendar, type ResourceCalendarPreferences, type ResourceCalendarVisit } from '@/lib/calendar-resources';
import { formatDateTime } from '@/lib/time';
import { formatLocale } from '@/i18n/config';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Empty, Notice, Pending } from './ui';
import { CalendarResourceBoard, ResourceCalendarLegend, ResourceEventCard } from './calendar-resource-board';

export function CalendarResourceView({ from, to, days, mode, refreshKey, active = true, focusDay, selectedAppointmentId, onOpenVisit, onOpenRoute, preferences, onPreferencesChange }: {
  from: string; to: string; days: readonly string[]; mode: CalendarMode; refreshKey: string | number; active?: boolean;
  focusDay?: string;
  selectedAppointmentId?: string | null; onOpenVisit: (visit: ResourceCalendarVisit) => void; onOpenRoute?: (draftId: string) => void;
  preferences?: ResourceCalendarPreferences; onPreferencesChange?: (preferences: ResourceCalendarPreferences) => void;
}) {
  const t = useTranslations('calendarResources');
  const locale = useLocale();
  const reducedMotion = useReducedMotion();
  const id = useId();
  const [localPreferences, setLocalPreferences] = useState(defaultResourceCalendarPreferences);
  const filters = preferences ?? localPreferences;
  function updateFilters(next: ResourceCalendarPreferences) {
    if (preferences && onPreferencesChange) onPreferencesChange(next);
    else setLocalPreferences(next);
  }
  const [searchDraft, setSearchDraft] = useState({ saved: filters.search, value: filters.search });
  if (searchDraft.saved !== filters.search) setSearchDraft({ saved: filters.search, value: filters.search });
  const [selection, setSelection] = useState<{ resourceId: string; day: string } | null>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const dayTrigger = useRef<HTMLButtonElement>(null);
  useEffect(() => { detailHeading.current?.focus(); }, [selection?.resourceId, selection?.day]);
  function closeDayDetails() {
    setSelection(null);
    if (dayTrigger.current?.isConnected && !dayTrigger.current.disabled) dayTrigger.current.focus({ preventScroll: true });
  }
  const [revision, setRevision] = useState(0);
  const [activation, setActivation] = useState({ active, revision: 0 });
  if (activation.active !== active) setActivation({ active, revision: activation.revision + 1 });
  const query = resourceCalendarQuery(from, to, filters);
  const requestKey = `${query}/${refreshKey}/${revision}/${activation.revision}`;
  const [loaded, setLoaded] = useState<{ key: string; kind: ResourceCalendarPreferences['kind']; data: ResourceCalendar } | null>(null);
  const [failure, setFailure] = useState<{ key: string; cause: unknown } | null>(null);
  const data = loaded?.kind === filters.kind && Date.parse(loaded.data.from) === Date.parse(from) && Date.parse(loaded.data.to) === Date.parse(to) ? loaded.data : null;
  const currentFailure = failure?.key === requestKey ? failure : null;
  const loading = loaded?.key !== requestKey && currentFailure === null;
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void apiRequest(`/calendar/resources?${query}`, resourceCalendarSchema, { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return;
      if (Date.parse(result.from) !== Date.parse(from) || Date.parse(result.to) !== Date.parse(to) || result.resources.some(({ kind }) => kind !== filters.kind)) {
        setFailure({ key: requestKey, cause: new Error('The resource calendar returned a different period') });
        return;
      }
      setLoaded({ key: requestKey, kind: filters.kind, data: result }); setFailure(null);
      if (result.page !== filters.page) {
        const next = { ...filters, page: result.page };
        if (preferences && onPreferencesChange) onPreferencesChange(next);
        else setLocalPreferences(next);
      }
    }, (cause: unknown) => { if (!controller.signal.aborted) setFailure({ key: requestKey, cause }); });
    return () => controller.abort();
  }, [active, query, requestKey, from, to, filters, preferences, onPreferencesChange]);
  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); updateFilters({ ...filters, search: searchDraft.value.trim(), page: 1 });
  }
  const selectedResource = selection && data ? data.resources.find(({ id }) => id === selection.resourceId) : null;
  const selectedDay = selection && days.includes(selection.day) ? selection.day : null;
  const selectedSummary = selectedResource && selectedDay ? resourceDaySummary(selectedResource, selectedDay) : null;
  const dateLabel = selectedDay ? new Intl.DateTimeFormat(formatLocale(locale), { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${selectedDay}T12:00Z`)) : '';
  return <motion.section aria-label={t('title')} initial={reducedMotion ? false : { opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.15 }} className="space-y-4">
    <div className="rounded-xl border border-border bg-card p-4 shadow-sm sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-sm font-semibold">{t('title')}</h2><p className="mt-1 max-w-3xl text-xs leading-relaxed text-muted-foreground">{t('subtitle')}</p></div>
        <div role="group" aria-label={t('resourceType')} className="flex gap-2">{(['person', 'vehicle'] as const).map((kind) => <Button key={kind} type="button" size="sm" variant={filters.kind === kind ? 'default' : 'outline'} aria-pressed={filters.kind === kind}
          onClick={() => { updateFilters({ ...filters, kind, page: 1 }); setSelection(null); }}>{t(kind === 'person' ? 'people' : 'vehicles')}</Button>)}</div></div>
      <form onSubmit={submitSearch} className="mt-4 flex flex-wrap items-end gap-3">
        <div className="min-w-48 flex-1"><label htmlFor={`${id}-search`} className="mb-1.5 block text-xs font-medium">{t('search')}</label><Input id={`${id}-search`} type="search" value={searchDraft.value} maxLength={200} placeholder={t('searchPlaceholder')} onChange={(event) => setSearchDraft({ saved: filters.search, value: event.target.value })} /></div>
        <Button type="submit" variant="outline" className="h-10">{t('apply')}</Button>
        <label className="flex min-h-10 items-center gap-2 rounded-md border border-border px-3 text-xs"><Input type="checkbox" checked={filters.busyOnly} onChange={(event) => updateFilters({ ...filters, busyOnly: event.target.checked, page: 1 })} />{t('withBookings')}</label>
      </form>
      <div className="mt-4 border-t border-border pt-3"><ResourceCalendarLegend /></div>
      <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">{t('returnHelp')} {t('noDoubleCount')}</p>
      <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">{t(mode === 'day' ? 'dayHelp' : 'monthHelp')}</p>
    </div>
    <div aria-live="polite" role="status" className="min-h-5 text-xs text-muted-foreground">{loading && data ? t('refreshing') : data ? t('asOf', { time: formatDateTime(data.asOf, locale) }) : ''}</div>
    {currentFailure ? <Notice tone="error">{t('unavailable')} {errorMessage(currentFailure.cause, locale)} {data ? t('previousData') : null} <Button type="button" variant="outline" size="sm" onClick={() => setRevision((value) => value + 1)}>{t('retry')}</Button></Notice> : null}
    {!data && loading ? <Pending>{t('loading')}</Pending> : null}
    {loaded ? <div hidden={data === null}><CalendarResourceBoard data={loaded.data} days={days} mode={mode} focusDay={focusDay} active={active && data !== null} selectedAppointmentId={selectedAppointmentId} loading={loading}
      onPageChange={(page) => updateFilters({ ...filters, page })} onInspectDay={(resourceId, day, trigger) => { dayTrigger.current = trigger; setSelection({ resourceId, day }); }} onOpenVisit={onOpenVisit} onOpenRoute={onOpenRoute} /></div> : null}
    {selection && selectedDay && selectedResource && selectedSummary ? <section aria-label={t('dayDetails', { name: selectedResource.name, date: dateLabel })} className="rounded-xl border border-info-foreground/30 bg-card p-4 shadow-sm sm:p-5">
      <div className="mb-4 flex items-start justify-between gap-3"><div><h3 ref={detailHeading} tabIndex={-1} className="rounded-sm text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring">{t('dayDetails', { name: selectedResource.name, date: dateLabel })}</h3>
        {selectedResource.kind === 'person' && !selectedSummary.hasShift ? <p className="mt-2 text-xs text-warning-foreground">? {t('unknownShift')}</p> : null}</div><Button type="button" variant="ghost" size="icon" aria-label={t('closeDay')} onClick={closeDayDetails}>×</Button></div>
      {selectedSummary.events.length ? <div className="grid items-start gap-3 md:grid-cols-2">{selectedSummary.events.map((event) => <ResourceEventCard key={event.id} event={event} loading={loading} selectedAppointmentId={selectedAppointmentId} onOpenVisit={onOpenVisit} onOpenRoute={onOpenRoute} />)}</div> : <Empty title={t('noEntries')}>{t('noEntriesHelp')}</Empty>}
    </section> : selection && data ? <Notice>{t('selectionGone')}</Notice> : null}
  </motion.section>;
}
