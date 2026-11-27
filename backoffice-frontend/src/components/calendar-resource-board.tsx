'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useLayoutEffect, useRef, type MouseEvent } from 'react';
import { formatLocale } from '@/i18n/config';
import type { CalendarMode } from '@/lib/calendar-period';
import { calendarDay, calendarDayBounds, calendarHours, formatDateTime } from '@/lib/time';
import { resourceDaySummary, resourceIntervalOnDay, resourceReservationInterval, type CalendarResourceRow, type ResourceCalendar, type ResourceCalendarEvent, type ResourceCalendarVisit } from '@/lib/calendar-resources';
import { Button } from './ui/button';
import { DataTable } from './ui/data-table';
import { VisitConfirmationBadge } from './visit-confirmation-badge';
import { Empty } from './ui';

const eventStyles = {
  visit: 'border-border bg-muted/50 text-foreground',
  route: 'border-info-foreground/40 bg-info/40 text-info-foreground',
  shift: 'border-success-foreground/40 bg-success/40 text-success-foreground',
  break: 'border-warning-foreground/40 bg-warning/50 text-warning-foreground',
  absence: 'border-destructive/40 bg-destructive/10 text-destructive',
};
const eventIcons = { visit: '◫', route: '↪', shift: '◷', break: 'Ⅱ', absence: '⊘' };

function useLabels() {
  const locale = useLocale();
  const language = formatLocale(locale);
  const time = new Intl.DateTimeFormat(language, { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const date = new Intl.DateTimeFormat(language, { timeZone: 'UTC', day: '2-digit', month: 'short' });
  const weekday = new Intl.DateTimeFormat(language, { timeZone: 'UTC', weekday: 'short' });
  const dayLabel = (day: string) => date.format(new Date(`${day}T12:00Z`));
  return { locale, time, date, weekday, dayLabel };
}

export function CalendarResourceBoard({ data, days, mode, focusDay, active = true, selectedAppointmentId, loading, onPageChange, onInspectDay, onOpenVisit, onOpenRoute }: {
  data: ResourceCalendar; days: readonly string[]; mode: CalendarMode; selectedAppointmentId?: string | null; loading: boolean;
  focusDay?: string; active?: boolean;
  onPageChange: (page: number) => void; onInspectDay: (resourceId: string, day: string, trigger: HTMLButtonElement) => void;
  onOpenVisit: (visit: ResourceCalendarVisit) => void; onOpenRoute?: (draftId: string) => void;
}) {
  const t = useTranslations('calendarResources');
  const { weekday, dayLabel } = useLabels();
  const dayMode = mode === 'day';
  const host = useRef<HTMLDivElement>(null);
  const positionedRange = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!active) return;
    const range = `${data.from}/${data.to}/${mode}/${focusDay ?? ''}`;
    if (positionedRange.current === range) return;
    const targetDay = days.includes(focusDay ?? '') ? focusDay : days[0];
    const column = Array.from(host.current?.querySelectorAll('[data-resource-column-day]') ?? []).find((element) => element.getAttribute('data-resource-column-day') === targetDay);
    const scroll = host.current?.querySelector('.calendar-resource-board');
    const firstColumn = host.current?.querySelector('thead th');
    if (column instanceof HTMLElement && scroll instanceof HTMLElement && firstColumn instanceof HTMLElement) {
      scroll.scrollLeft = Math.max(0, column.offsetLeft - firstColumn.offsetWidth - 24);
      positionedRange.current = range;
    }
  }, [data.from, data.to, mode, days, focusDay, active]);
  return <div ref={host}><DataTable caption={t('resources')} containerClassName="calendar-resource-board relative max-h-[72vh] rounded-xl border border-border bg-card [&_thead]:sticky [&_thead]:top-0 [&_thead]:z-20 [&_thead]:bg-card"
    className="[&_td]:align-top [&_th]:align-top" pagination={{ page: data.page, pageSize: data.pageSize, total: data.total, disabled: loading, onPageChange }}
    header={<tr><th scope="col" className="sticky left-0 z-30 min-w-[180px] max-w-[220px] border-r border-border bg-card">{t('resources')}</th>{days.map((day) => <th key={day} data-resource-column-day={day} scope="col" style={{ minWidth: dayMode ? 660 : mode === 'week' ? 170 : 96 }} className="border-l border-border bg-card"><span className="block">{weekday.format(new Date(`${day}T12:00Z`))}</span><span className="mt-1 block font-mono text-xs normal-case tracking-normal">{dayLabel(day)}</span></th>)}</tr>}
    rows={data.resources.map((resource) => <tr key={resource.id} data-resource-id={resource.id}>
      <th scope="row" className="sticky left-0 z-10 min-w-[180px] max-w-[220px] whitespace-normal border-r border-border bg-card font-normal normal-case tracking-normal">
        <strong className="block text-sm font-semibold [overflow-wrap:anywhere]">{resource.name}</strong>
        {resource.plate ? <span className="mt-1 block font-mono text-xs">{resource.plate}</span> : null}
        {resource.crewNames.length ? <span className="mt-1 block text-xs text-muted-foreground">{resource.crewNames.join(' · ')}</span> : null}
        {!resource.enabled ? <span className="badge warning mt-2">{t('disabled')}</span> : null}
        {resource.operationalStatus === 'maintenance' || resource.operationalStatus === 'out_of_service' ? <span className="badge warning mt-2">{t(resource.operationalStatus === 'maintenance' ? 'maintenance' : 'outOfService')}</span> : null}
        <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">{t('availableUnknown')}</p>
      </th>
      {days.map((day) => <td key={day} className="border-l border-border !p-2" data-resource-day={day}>
        <ResourceDayCell resource={resource} day={day} mode={mode} loading={loading} selectedAppointmentId={selectedAppointmentId}
          onInspect={(trigger) => onInspectDay(resource.id, day, trigger)} onOpenVisit={onOpenVisit} onOpenRoute={onOpenRoute} />
      </td>)}
    </tr>)}
    emptyRow={<tr><td colSpan={days.length + 1}><Empty title={t('empty')}>{t('emptyHelp')}</Empty></td></tr>} /></div>;
}

function ResourceDayCell({ resource, day, mode, loading, selectedAppointmentId, onInspect, onOpenVisit, onOpenRoute }: {
  resource: CalendarResourceRow; day: string; mode: CalendarMode; loading: boolean; selectedAppointmentId?: string | null;
  onInspect: (trigger: HTMLButtonElement) => void; onOpenVisit: (visit: ResourceCalendarVisit) => void; onOpenRoute?: (id: string) => void;
}) {
  const t = useTranslations('calendarResources');
  const { locale, dayLabel } = useLabels();
  const summary = resourceDaySummary(resource, day);
  const reservedHours = new Intl.NumberFormat(formatLocale(locale), { maximumFractionDigits: 1 }).format(summary.reservedMinutes / 60);
  const warning = summary.overdueReturn || summary.absenceCount > 0;
  return <div className="space-y-2">
    <button type="button" className={`w-full rounded-md border px-2 py-2 text-left text-xs outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring ${warning ? 'border-warning-foreground/50 bg-warning/30' : 'border-border bg-muted/20'}`}
      disabled={loading} aria-label={t('inspectDay', { name: resource.name, date: dayLabel(day) })} onClick={(event) => onInspect(event.currentTarget)}>
      <span className="block font-mono font-medium tabular-nums">{summary.reservedMinutes > 0 ? `${t('busy')} · ${t('hours', { hours: reservedHours })}` : t(summary.events.length ? 'recorded' : 'noEntries')}</span>
      {summary.visitCount > 0 ? <span className="mt-1 block text-muted-foreground">{t('visits', { count: summary.visitCount })}</span> : null}
      {resource.kind === 'person' ? <span className={`mt-1 block ${summary.hasShift ? 'text-success-foreground' : 'text-muted-foreground'}`}>{summary.hasShift ? `◷ ${t('shift')}` : `? ${t('unknownShift')}`}</span> : null}
      {summary.breakCount > 0 ? <span className="mt-1 block text-warning-foreground">Ⅱ {t('break')} · {summary.breakCount}</span> : null}
      {summary.absenceCount > 0 ? <span className="mt-1 block text-destructive">⊘ {t('absence')}</span> : null}
      {summary.awaitingReturn ? <span className="mt-1 block text-warning-foreground">↪ {t(summary.overdueReturn ? 'overdueReturn' : 'awaitingReturn')}</span> : null}
    </button>
    {mode === 'month' ? null : <>
      {mode === 'day' ? <div className="relative mb-2 h-5 border-b border-border text-[10px] text-muted-foreground" aria-hidden="true">
        {calendarHours(day, locale).filter((_, index) => index % 4 === 0).map((tick) => <span key={tick.minute} className="absolute font-mono" style={{ left: `${tick.minute / calendarDayBounds(day).minutes * 100}%` }}>{tick.label}</span>)}
      </div> : null}
      {summary.events.slice(0, mode === 'day' ? summary.events.length : 3).map((event) => {
        const reservation = resourceReservationInterval(event);
        const interval = mode === 'day' ? resourceIntervalOnDay(reservation?.startsAt ?? event.startsAt, reservation?.endsAt ?? event.endsAt, day) : null;
        return <div key={event.id}>
          <ResourceEventCard event={event} selectedAppointmentId={selectedAppointmentId} loading={loading} compact onOpenVisit={onOpenVisit} onOpenRoute={onOpenRoute} onInspect={onInspect} />
          {interval ? <div className="relative mt-1 h-2 rounded-sm bg-muted/40" aria-hidden="true"><span className={`pointer-events-none absolute inset-y-0 rounded-sm border ${eventStyles[event.type]}`} style={{ left: `${interval.left}%`, width: `${interval.width}%` }} /></div> : null}
        </div>;
      })}
      {summary.events.length > 3 && mode === 'week' ? <Button type="button" variant="ghost" size="sm" className="w-full" disabled={loading} onClick={(event) => onInspect(event.currentTarget)}>{t('inspectDay', { name: resource.name, date: dayLabel(day) })}</Button> : null}
    </>}
  </div>;
}

export function ResourceEventCard({ event, selectedAppointmentId, loading, compact = false, onOpenVisit, onOpenRoute, onInspect }: {
  event: ResourceCalendarEvent; selectedAppointmentId?: string | null; loading: boolean; compact?: boolean;
  onOpenVisit: (visit: ResourceCalendarVisit) => void; onOpenRoute?: (id: string) => void; onInspect?: (trigger: HTMLButtonElement) => void;
}) {
  const t = useTranslations('calendarResources');
  const calendarText = useTranslations('calendar');
  const { locale, time, dayLabel } = useLabels();
  const selected = event.type === 'visit' && selectedAppointmentId === event.appointmentId;
  const end = event.endsAt === null ? t('openEnd') : `${calendarDay(event.startsAt) !== calendarDay(event.endsAt) ? `${dayLabel(calendarDay(event.endsAt))} ` : ''}${time.format(new Date(event.endsAt))}`;
  const title = event.type === 'visit' ? event.pickingName : event.type === 'route' ? event.routeName : t(event.type);
  const actionLabel = event.type === 'visit' ? t('inspectVisit', { picking: event.pickingName }) : event.type === 'route' ? t('openRoute') : undefined;
  const handleClick = (click: MouseEvent<HTMLButtonElement>) => {
    if (event.type === 'visit') onOpenVisit(event);
    else if (event.type === 'route') onOpenRoute?.(event.draftId);
    else onInspect?.(click.currentTarget);
  };
  const header = <><span className="block text-[10px] font-medium">{eventIcons[event.type]} {t(event.type)}</span><strong className="mt-0.5 block text-xs font-semibold [overflow-wrap:anywhere]">{title}</strong><span className="mt-1 block font-mono text-[10px] tabular-nums">{time.format(new Date(event.startsAt))} → {end}</span></>;
  const className = `relative block w-full rounded-lg border p-2 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring ${eventStyles[event.type]} ${selected ? 'ring-2 ring-ring ring-offset-1' : ''}`;
  const actionable = event.type === 'visit' || event.type === 'route' || onInspect !== undefined;
  return <article data-resource-event-id={event.id} data-resource-event-type={event.type} className={compact ? '' : 'rounded-lg border border-border bg-card p-3'}>
    {actionable ? <button type="button" className={className} aria-label={actionLabel} aria-pressed={event.type === 'visit' ? selected : undefined}
      title={`${title} · ${formatDateTime(event.startsAt, locale)} → ${event.endsAt ? formatDateTime(event.endsAt, locale) : t('openEnd')}`}
      disabled={loading || (event.type === 'route' && !onOpenRoute)} onClick={handleClick}>{header}</button> : <div className={className}>{header}</div>}
    {!compact ? <div className="mt-3 space-y-2 text-xs leading-relaxed">
      <p className="font-mono text-[11px] tabular-nums">{formatDateTime(event.startsAt, locale)} → {event.endsAt ? formatDateTime(event.endsAt, locale) : t('openEnd')}</p>
      {event.type === 'visit' ? <><p>{event.customerName} · {calendarText(event.status)}</p>{event.crewNames.length ? <p>{event.crewNames.join(' · ')}</p> : null}<VisitConfirmationBadge state={event.confirmationState} />{event.routeId ? <p className="text-info-foreground">{t('routeChild')}</p> : event.occupiesResource && (event.busyFrom !== event.startsAt || event.busyUntil !== event.endsAt) ? <p>{t('busy')}: {formatDateTime(event.busyFrom, locale)} → {formatDateTime(event.busyUntil, locale)}</p> : null}</> : null}
      {event.type === 'route' ? <><p>{t('plannedReturn')}: <span className="font-mono">{formatDateTime(event.plannedReturnAt, locale)}</span></p>{event.actualReturnAt ? <p>{t('actualReturn')}: <span className="font-mono">{formatDateTime(event.actualReturnAt, locale)}</span></p> : <p className={event.returnOverdue ? 'font-semibold text-warning-foreground' : 'text-muted-foreground'}>{t(event.occupiesUntilActualReturn ? event.returnOverdue ? 'overdueReturn' : 'awaitingReturn' : 'plannedReservation')}</p>}<p>{t('buffer', { minutes: event.bufferMinutes })}</p><p className="text-muted-foreground">{t('returnHelp')}</p>{!onOpenRoute ? <p className="text-muted-foreground">{t('routeUnavailable')}</p> : null}</> : null}
    </div> : event.type === 'route' && event.occupiesUntilActualReturn ? <span className="mt-1 block text-[10px] font-medium text-warning-foreground">{t(event.returnOverdue ? 'overdueReturn' : 'awaitingReturn')}</span> : null}
  </article>;
}

export function ResourceCalendarLegend() {
  const t = useTranslations('calendarResources');
  return <div role="group" aria-label={t('legend')} className="flex flex-wrap gap-2 text-[11px]">
    {(['visit', 'route', 'shift', 'break', 'absence'] as const).map((type) => <span key={type} className={`rounded-md border px-2 py-1 ${eventStyles[type]}`}>{eventIcons[type]} {t(type)}</span>)}
  </div>;
}
