'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useState, type SetStateAction } from 'react';
import { apiRequest, errorMessage } from '@/lib/api';
import { calendarFilterCatalogSchema, calendarSchema, type CalendarEntry, type CalendarFilterCatalog, type DeliveryFocus, type DeliveryTab } from '@/lib/contracts';
import { calendarDay, formatDateTime } from '@/lib/time';
import { calendarPeriodDays, calendarPeriodRange, DEFAULT_CALENDAR_MODE, type CalendarMode } from '@/lib/calendar-period';
import { visitConfirmationState } from '@/lib/visit-confirmation';
import { calendarFilterOptions, changeCalendarGeography, filterCalendarEntries, type CalendarFilters as CalendarFilterValues } from '@/lib/calendar-filters';
import { readCalendarContext, writeCalendarContext, type CalendarContext } from '@/lib/calendar-context';
import { Empty, Pending } from './ui';
import { CalendarTimeGrid } from './calendar-time-grid';
import { CalendarMonthGrid } from './calendar-month-grid';
import { CalendarControls } from './calendar-controls';
import { CalendarFilters } from './calendar-filters';
import { PageHeadingTitle } from './page-help';
import { VisitConfirmationBadge } from './visit-confirmation-badge';
import { DataTable } from './ui/data-table';
import { Button } from './ui/button';
import { CalendarAgenda } from './calendar-agenda';
import { CalendarResourceView } from './calendar-resource-view';
import { defaultResourceCalendarPreferences, type ResourceCalendarPreferences } from '@/lib/calendar-resources';

const emptyCatalog: CalendarFilterCatalog = { destinations: [], crews: [] };

function preferences() {
  try { return typeof window === 'undefined' ? null : window.localStorage; }
  catch { return null; }
}
function defaultContext(): CalendarContext {
  return { anchor: calendarDay(new Date().toISOString()), mode: DEFAULT_CALENDAR_MODE, layout: 'grid', filters: { customerName: '' },
    selectedDay: null, selectedAppointmentId: null, agendaPage: 1, gridScrollLeft: 0, gridScrollTop: 0 };
}
export function Calendar({ refreshKey, onOpen, onOpenRoute, userId, active = true }: { refreshKey: number; onOpen: (id: string, tab?: DeliveryTab, focus?: DeliveryFocus) => void; onOpenRoute?: (draftId: string) => void; userId?: string; active?: boolean }) {
  const t = useTranslations('calendar');
  const workspaceText = useTranslations('calendarWorkspace');
  const resourceText = useTranslations('calendarResources');
  const locale = useLocale();
  // Backoffice mounts this component after its client-side session check.
  const [context, setContext] = useState(() => readCalendarContext(preferences(), userId, defaultContext()));
  const { mode, anchor, filters, layout, selectedAppointmentId } = context;
  const [resourcesOpened, setResourcesOpened] = useState(layout === 'resources');
  const updateResourcePreferences = useCallback((resources: ResourceCalendarPreferences) => setContext((current) => ({ ...current, resources })), []);
  const [entries, setEntries] = useState<CalendarEntry[] | null>(null);
  const gridHost = useRef<HTMLDivElement>(null);
  const [catalog, setCatalog] = useState<CalendarFilterCatalog | null>(null);
  const [catalogFailure, setCatalogFailure] = useState<{ cause: unknown } | null>(null);
  const [settledCatalogRequest, setSettledCatalogRequest] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ cause: unknown } | null>(null);
  const [revision, setRevision] = useState(0);
  const [settledRequest, setSettledRequest] = useState<string | null>(null);
  const [activation, setActivation] = useState({ active, revision: 0 });
  if (activation.active !== active) setActivation({ active, revision: activation.revision + 1 });
  const days = calendarPeriodDays(anchor, mode);
  const { from, to } = calendarPeriodRange(days);
  const requestKey = `${from}/${to}/${refreshKey}/${revision}/${activation.revision}`;
  const catalogRequestKey = `${refreshKey}/${revision}/${activation.revision}`;
  const catalogLoading = settledCatalogRequest !== catalogRequestKey;
  const loading = settledRequest !== requestKey || catalogLoading;
  const error = failure ? errorMessage(failure.cause, locale) : null;
  function refreshCalendar() { setRevision((value) => value + 1); }
  function currentGridScroll() {
    const grid = gridHost.current?.querySelector('.calendar-month-scroll, .calendar-scroll');
    return grid instanceof HTMLElement ? { gridScrollLeft: Math.round(grid.scrollLeft), gridScrollTop: Math.round(grid.scrollTop) }
      : { gridScrollLeft: context.gridScrollLeft, gridScrollTop: context.gridScrollTop };
  }
  function resetView() {
    const grid = gridHost.current?.querySelector('.calendar-month-scroll, .calendar-scroll');
    if (grid instanceof HTMLElement) { grid.scrollLeft = 0; grid.scrollTop = 0; }
    setContext(defaultContext());
  }
  useEffect(() => {
    const grid = gridHost.current?.querySelector('.calendar-month-scroll, .calendar-scroll');
    if (layout === 'grid' && grid instanceof HTMLElement) {
      grid.scrollLeft = context.gridScrollLeft; grid.scrollTop = context.gridScrollTop;
    }
  }, [anchor, mode, layout, context.gridScrollLeft, context.gridScrollTop]);
  useEffect(() => {
    const grid = gridHost.current?.querySelector('.calendar-month-scroll, .calendar-scroll');
    const scroll = layout === 'grid' && grid instanceof HTMLElement
      ? { gridScrollLeft: Math.round(grid.scrollLeft), gridScrollTop: Math.round(grid.scrollTop) } : {};
    writeCalendarContext(preferences(), userId, { ...context, ...scroll });
  }, [context, userId, layout]);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ from, to });
    void apiRequest(`/calendar?${query}`, calendarSchema, { signal: controller.signal }).then(
      (result) => { if (!controller.signal.aborted) { setEntries(result); setFailure(null); setSettledRequest(requestKey); } },
      (cause: unknown) => { if (!controller.signal.aborted) { setFailure({ cause }); setSettledRequest(requestKey); } },
    );
    return () => controller.abort();
  }, [from, to, requestKey, active]);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void apiRequest('/calendar/filter-options', calendarFilterCatalogSchema, { signal: controller.signal }).then(
      (result) => { if (!controller.signal.aborted) { setCatalog(result); setCatalogFailure(null); setSettledCatalogRequest(catalogRequestKey); } },
      (cause: unknown) => { if (!controller.signal.aborted) { setCatalogFailure({ cause }); setSettledCatalogRequest(catalogRequestKey); } },
    );
    return () => controller.abort();
  }, [catalogRequestKey, active]);
  const periodEntries = entries?.filter((entry) => entry.appointment.status !== 'cancelled' && Date.parse(entry.appointment.startsAt) < Date.parse(to) && Date.parse(entry.appointment.endsAt) > Date.parse(from)) ?? [];
  const visible = filterCalendarEntries(periodEntries, filters)
    .map((entry) => ({ ...entry, confirmationState: visitConfirmationState(entry.appointment, entry.appointment.assignments.length > 0) }));
  const options = calendarFilterOptions(catalog ?? emptyCatalog, filters);
  const activeFilters = filters.city !== undefined || filters.province !== undefined || filters.postalCode !== undefined || filters.crewId !== undefined || filters.customerName.trim().length > 0;
  const agendaPage = Math.min(context.agendaPage, Math.max(1, Math.ceil(visible.length / 10)));
  if (entries && !loading && context.agendaPage !== agendaPage) setContext({ ...context, agendaPage });
  function setFilters(next: SetStateAction<CalendarFilterValues>) {
    setContext((current) => ({ ...current, filters: typeof next === 'function' ? next(current.filters) : next, agendaPage: 1, selectedAppointmentId: null }));
  }
  function setAnchor(next: string) {
    setContext((current) => ({ ...current, anchor: next, selectedDay: null, selectedAppointmentId: null, agendaPage: 1, gridScrollLeft: 0, gridScrollTop: 0 }));
  }
  function setMode(next: CalendarMode) {
    setContext((current) => ({ ...current, mode: next, selectedDay: null, agendaPage: 1, gridScrollLeft: 0, gridScrollTop: 0 }));
  }
  function selectVisit(appointmentId: string) {
    const entry = visible.find(({ appointment }) => appointment.id === appointmentId);
    if (entry) openVisit(entry.deliveryId, appointmentId, entry.appointment.status);
  }
  function openVisit(deliveryId: string, appointmentId: string, status: CalendarEntry['appointment']['status']) {
    setContext((current) => ({ ...current, selectedAppointmentId: appointmentId, selectedDay: null }));
    onOpen(deliveryId, status === 'booked' ? 'visits' : 'history', { appointmentId, sourceLineId: null, issueId: null });
  }
  const blocks = visible.map((entry) => ({
    id: entry.appointment.id,
    deliveryId: entry.deliveryId,
    appointmentId: entry.appointment.id,
    startsAt: entry.appointment.startsAt,
    endsAt: entry.appointment.endsAt,
    status: entry.appointment.status,
    confirmationState: entry.confirmationState,
    title: entry.pickingName,
    subtitle: entry.customerName,
    detail: entry.appointment.assignments.map((assignment) => {
      const tasks = assignment.tasks.map((task) => task.title).join(', ');
      return tasks ? `${assignment.crewName} · ${tasks}` : assignment.crewName;
    }).join('; ') || t('noCrewAssigned'),
  }));
  function chooseDay(day: string) {
    setContext((current) => ({ ...current, anchor: day, mode: 'day', selectedDay: null, selectedAppointmentId: null,
      agendaPage: 1, gridScrollLeft: 0, gridScrollTop: 0 }));
  }

  return <div translate="no">
    <div className="page-heading"><div>
      <p className="eyebrow">{t('resourcePlanning')}</p>
      <PageHeadingTitle title={t('calendarTitle')} topic="calendar" />
      <p className="subtitle">{t('calendarSubtitle')}</p>
    </div></div>
    <CalendarControls anchor={anchor} mode={mode} onAnchorChange={setAnchor} onModeChange={setMode} onRefresh={refreshCalendar} refreshing={loading} idPrefix="calendar" refreshLabel={t('refresh')} />
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-3 shadow-sm">
      <div role="group" aria-label={workspaceText('layoutLabel')} className="flex gap-2">
        {(['grid', 'agenda', 'resources'] as const).map((value) => <Button key={value} type="button" size="sm" variant={layout === value ? 'default' : 'outline'} aria-pressed={layout === value}
          onClick={() => { const scroll = layout === 'grid' ? currentGridScroll() : {}; if (value === 'resources') setResourcesOpened(true); setContext((current) => ({ ...current, ...scroll, layout: value })); }}>{value === 'resources' ? resourceText('resources') : workspaceText(value === 'grid' ? 'gridView' : 'agendaView')}</Button>)}
      </div>
      <div className="flex flex-wrap items-center gap-3"><p className="text-xs text-muted-foreground">{workspaceText(userId ? 'savedContextHint' : 'panelHint')}</p><Button type="button" size="sm" variant="ghost" onClick={resetView}>{workspaceText('resetContext')}</Button></div>
    </div>
    {layout !== 'resources' ? <CalendarFilters filters={filters} options={options} shown={visible.length} total={periodEntries.length} onChange={setFilters}
      available={catalog !== null} loading={catalogLoading} error={catalogFailure ? errorMessage(catalogFailure.cause, locale) : null} onRetry={refreshCalendar}
      onGeographyChange={(key, value) => setFilters((current) => changeCalendarGeography(catalogLoading || catalogFailure ? emptyCatalog : catalog ?? emptyCatalog, current, key, value))} /> : null}
    <div className="mb-3 flex h-10 items-center gap-3 text-xs" aria-live="polite" role="status">
      {error && !loading ? <>
        <span className="max-h-10 flex-1 overflow-y-auto text-destructive">{error} {entries ? t('previousBookings') : ''}</span>
        <button className="text-button" onClick={refreshCalendar}>{t('retry')}</button>
      </> : <span className="text-muted-foreground">{loading && entries ? t('refreshingBookings') : ''}</span>}
    </div>
    {!entries && loading ? <Pending>{t('loadingBookings')}</Pending> : null}
    <div className="calendar-legend" hidden={layout === 'resources'}>
      <span><i className="legend-dot booked" />{t('legendBooked')}</span>
      <span><i className="legend-dot in_progress" />{t('legendInProgress')}</span>
      <span><i className="legend-dot completed" />{t('legendCompleted')}</span>
      <span className="muted">{t('concurrentVisits')}</span>
    </div>
    <div className="min-w-0">
    <div ref={gridHost} hidden={layout !== 'grid'} onScrollCapture={(event) => {
      const target = event.target;
      if (target instanceof HTMLElement && target.matches('.calendar-month-scroll, .calendar-scroll')) {
        writeCalendarContext(preferences(), userId, { ...context, gridScrollLeft: Math.round(target.scrollLeft), gridScrollTop: Math.round(target.scrollTop) });
      }
    }}>
      {mode === 'month' ? <CalendarMonthGrid anchor={anchor} days={days} entries={blocks} onOpen={(_, appointmentId) => selectVisit(appointmentId)} onChooseDay={chooseDay}
        selectedAppointmentId={selectedAppointmentId} caption={workspaceText('monthPreviewCaption')} />
        : <CalendarTimeGrid days={days} entries={blocks} selectedAppointmentId={selectedAppointmentId} onOpen={(_, appointmentId) => selectVisit(appointmentId)} />}
    </div>
    {layout === 'agenda' ? <CalendarAgenda entries={visible} selectedAppointmentId={selectedAppointmentId} onSelect={selectVisit} loading={loading} resetKey={`${mode}/${from}/${to}/${JSON.stringify(filters)}`}
      page={agendaPage} onPageChange={(agendaPage) => setContext((current) => ({ ...current, agendaPage }))} /> : null}
    {resourcesOpened ? <div hidden={layout !== 'resources'}><CalendarResourceView from={from} to={to} days={days} mode={mode} focusDay={anchor}
      refreshKey={`${refreshKey}:${revision}:${activation.revision}`} active={active && layout === 'resources'} selectedAppointmentId={selectedAppointmentId}
      preferences={context.resources ?? defaultResourceCalendarPreferences} onPreferencesChange={updateResourcePreferences}
      onOpenVisit={(visit) => openVisit(visit.deliveryId, visit.appointmentId, visit.status)} onOpenRoute={onOpenRoute} /></div> : null}
    <section className="section-gap" hidden={layout !== 'grid'}>
      <div className="section-title"><h2>{t('appointmentsInView')}</h2><span className="badge neutral">{visible.length}</span></div>
      {visible.length === 0 ? <Empty title={t(activeFilters ? 'noMatchingAppointments' : 'noAppointments')}>{t(activeFilters ? 'filterEmptyHelp' : 'bookNextVisit')}</Empty> : (
        <DataTable
          caption={t('appointmentsInView')}
          containerClassName="table-wrap relative"
          className="min-w-[720px]"
          resetKey={`${mode}/${from}/${to}/${JSON.stringify(filters)}`}
          header={<tr><th scope="col">{t('delivery')}</th><th scope="col">{t('customer')}</th><th scope="col">{t('appointment')}</th><th scope="col">{t('crews')}</th><th scope="col">{t('status')}</th></tr>}
          rows={visible.map((entry) => (
              <tr key={entry.appointment.id}>
                <td><button className="reference" aria-pressed={entry.appointment.id === selectedAppointmentId} onClick={() => selectVisit(entry.appointment.id)}>{entry.pickingName}</button></td>
                <td>{entry.customerName}</td>
                <td>{formatDateTime(entry.appointment.startsAt, locale)}<span className="cell-sub">{t('until', { time: formatDateTime(entry.appointment.endsAt, locale) })}</span></td>
                <td>{entry.appointment.assignments.map((assignment) => assignment.crewName).join(', ') || t('notStaffed')}</td>
                <td><div className="flex flex-wrap items-start gap-1">
                  <span className="badge neutral">{t(entry.appointment.status)}</span>
                  <VisitConfirmationBadge state={entry.confirmationState} />
                </div></td>
              </tr>
            ))}
        />
      )}
    </section>
    </div>
  </div>;
}


