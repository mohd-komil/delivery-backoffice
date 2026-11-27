'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { CalendarEntry } from '@/lib/contracts';
import { formatDateTime } from '@/lib/time';
import { visitConfirmationState } from '@/lib/visit-confirmation';
import { Empty } from './ui';
import { DataTable } from './ui/data-table';
import { VisitConfirmationBadge } from './visit-confirmation-badge';

export function CalendarAgenda({ entries, selectedAppointmentId, onSelect, resetKey, loading = false, page, onPageChange }: {
  entries: readonly CalendarEntry[]; selectedAppointmentId?: string | null; onSelect: (appointmentId: string) => void;
  resetKey: string; loading?: boolean; page?: number; onPageChange?: (page: number) => void;
}) {
  const t = useTranslations('calendarWorkspace');
  const calendarText = useTranslations('calendar');
  const locale = useLocale();
  const sorted = entries.toSorted((left, right) => Date.parse(left.appointment.startsAt) - Date.parse(right.appointment.startsAt) || left.appointment.id.localeCompare(right.appointment.id));
  const controlled = page !== undefined && onPageChange !== undefined;
  const currentPage = Math.min(Math.max(1, page ?? 1), Math.max(1, Math.ceil(sorted.length / 10)));
  const visible = controlled ? sorted.slice((currentPage - 1) * 10, currentPage * 10) : sorted;
  return <DataTable caption={t('agenda')} resetKey={resetKey} containerClassName="calendar-agenda-region" className="table-fixed [&_td]:align-top [&_th]:align-top"
    pagination={controlled ? { page: currentPage, pageSize: 10, total: sorted.length, onPageChange, disabled: loading } : undefined}
    header={<tr><th scope="col" className="w-[25%]">{t('agendaTime')}</th><th scope="col" className="w-[43%]">{t('agendaVisit')}</th><th scope="col" className="w-[32%]">{t('agendaResources')}</th></tr>}
    rows={visible.map((entry) => {
      const selected = selectedAppointmentId === entry.appointment.id;
      const confirmation = visitConfirmationState(entry.appointment, entry.appointment.assignments.length > 0);
      const people = [...new Map(entry.appointment.assignments.flatMap(({ people }) => people).map((person) => [person.id, person])).values()];
      return <tr key={entry.appointment.id} data-appointment-id={entry.appointment.id} className={selected ? 'bg-info/50' : ''}>
        <td className="whitespace-normal font-mono text-[11px] leading-relaxed tabular-nums"><time dateTime={entry.appointment.startsAt}>{formatDateTime(entry.appointment.startsAt, locale)}</time><span className="mt-1 block text-muted-foreground">→ <time dateTime={entry.appointment.endsAt}>{formatDateTime(entry.appointment.endsAt, locale)}</time></span></td>
        <th scope="row" className="whitespace-normal font-normal normal-case tracking-normal [overflow-wrap:anywhere]">
          <button type="button" className="text-button text-left font-semibold" disabled={loading} aria-pressed={selected}
            aria-label={t('selectVisit', { picking: entry.pickingName, date: formatDateTime(entry.appointment.startsAt, locale) })} onClick={() => onSelect(entry.appointment.id)}>{entry.pickingName}</button>
          <p className="mt-1 text-xs text-foreground">{entry.customerName}</p><p className="mt-1 text-[11px] text-muted-foreground">{[entry.geography?.city, entry.geography?.province, entry.geography?.postalCode].filter(Boolean).join(' · ')}</p>
          {selected ? <span className="badge neutral mt-2">{t('selected')}</span> : null}
        </th>
        <td className="whitespace-normal text-xs [overflow-wrap:anywhere]"><div className="mb-2 flex flex-wrap gap-1"><span className={`badge ${entry.appointment.status === 'completed' ? 'success' : entry.appointment.status === 'in_progress' ? 'warning' : 'neutral'}`}>{calendarText(entry.appointment.status)}</span><VisitConfirmationBadge state={confirmation} /></div>
          <p className="leading-relaxed">{entry.appointment.assignments.map(({ crewName }) => crewName).join(' · ') || calendarText('notStaffed')}</p>
          {people.length ? <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">{people.map(({ name }) => name).join(' · ')}</p> : null}
        </td>
      </tr>;
    })}
    emptyRow={<tr><td colSpan={3}><Empty title={t('agendaEmpty')}>{t('agendaEmptyHelp')}</Empty></td></tr>} />;
}
