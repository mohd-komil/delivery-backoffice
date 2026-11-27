'use client';

import { motion, useReducedMotion } from 'motion/react';
import { useLocale, useTranslations } from 'next-intl';
import { formatLocale } from '@/i18n/config';
import type { CalendarEntry } from '@/lib/contracts';
import { calendarDayBounds, formatDateTime } from '@/lib/time';
import { visitConfirmationState } from '@/lib/visit-confirmation';
import { Empty } from './ui';
import { Button } from './ui/button';
import { DataTable } from './ui/data-table';
import { DetailIcon } from './delivery-detail-presentation';
import { VisitConfirmationBadge } from './visit-confirmation-badge';

export function CalendarDayPanel({ day, entries, selectedAppointmentId, onSelect, onClose, loading = false }: {
  day: string; entries: readonly CalendarEntry[]; selectedAppointmentId: string | null;
  onSelect: (appointmentId: string) => void; onClose: () => void; loading?: boolean;
}) {
  const t = useTranslations('calendarWorkspace');
  const calendarText = useTranslations('calendar');
  const locale = useLocale();
  const reducedMotion = useReducedMotion();
  const bounds = calendarDayBounds(day);
  const visits = entries.filter(({ appointment }) => Date.parse(appointment.startsAt) < bounds.end && Date.parse(appointment.endsAt) > bounds.start)
    .toSorted((left, right) => Date.parse(left.appointment.startsAt) - Date.parse(right.appointment.startsAt) || left.appointment.id.localeCompare(right.appointment.id));
  const date = new Intl.DateTimeFormat(formatLocale(locale), { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${day}T12:00:00Z`));
  return <motion.aside aria-label={t('dayPanelTitle', { date })} initial={reducedMotion ? false : { opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.16 }}
    className="min-w-0 rounded-xl border border-border bg-card p-4 shadow-sm sm:p-5">
    <div className="mb-4 flex items-start justify-between gap-3"><div><p className="mb-1 flex items-center gap-2 text-xs font-medium text-muted-foreground"><DetailIcon name="calendar" className="size-4 text-info-foreground" />{t('visitsCount', { count: visits.length })}</p><h2 className="text-sm font-semibold">{t('dayPanelTitle', { date })}</h2></div><Button type="button" variant="ghost" size="icon" aria-label={t('closeDay')} onClick={onClose}>×</Button></div>
    <DataTable caption={t('dayVisits')} resetKey={day} className="table-fixed [&_td]:px-2 [&_th]:px-2"
      header={<tr><th scope="col">{t('dayVisits')}</th></tr>} rows={visits.map((entry) => {
        const selected = entry.appointment.id === selectedAppointmentId;
        return <tr key={entry.appointment.id} data-appointment-id={entry.appointment.id}><td className="whitespace-normal">
          <button type="button" disabled={loading} aria-pressed={selected} onClick={() => onSelect(entry.appointment.id)}
            className={`w-full rounded-lg border p-3 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 ${selected ? 'border-info-foreground/50 bg-info text-info-foreground' : 'border-border bg-background hover:bg-accent'}`}>
            <span className="block font-mono text-[11px] tabular-nums">{formatDateTime(entry.appointment.startsAt, locale)} → {formatDateTime(entry.appointment.endsAt, locale)}</span>
            <strong className="mt-1 block text-sm">{entry.pickingName}</strong><span className="mt-1 block text-xs">{entry.customerName}</span>
            <span className="mt-1 block text-[11px] text-muted-foreground">{entry.appointment.assignments.map(({ crewName }) => crewName).join(' · ') || calendarText('notStaffed')}</span>
            <span className="mt-2 flex flex-wrap gap-1"><span className="badge neutral">{calendarText(entry.appointment.status)}</span><VisitConfirmationBadge state={visitConfirmationState(entry.appointment, entry.appointment.assignments.length > 0)} /></span>
          </button>
        </td></tr>;
      })} emptyRow={<tr><td><Empty title={t('emptyDay')}>{t('emptyDayHelp')}</Empty></td></tr>} />
  </motion.aside>;
}
