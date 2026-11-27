'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { apiRequest, errorMessage } from '@/lib/api';
import { detailSchema, type CalendarEntry, type DeliveryDetail } from '@/lib/contracts';
import { sourceLineLabel } from '@/lib/source';
import { formatDateTime } from '@/lib/time';
import { visitConfirmationState } from '@/lib/visit-confirmation';
import { workOperations } from '@/lib/visit-work';
import { Empty, Notice, Pending } from './ui';
import { Button } from './ui/button';
import { DataTable } from './ui/data-table';
import { DetailIcon, deliveryServiceLabel, type DetailIconName } from './delivery-detail-presentation';
import { VisitConfirmationBadge } from './visit-confirmation-badge';

export function CalendarVisitPreview({ entry, entries, active = true, refreshKey = 0, onSelect, onClose, onOpenVisit }: {
  entry: CalendarEntry | null; entries: readonly CalendarEntry[]; active?: boolean; refreshKey?: string | number;
  onSelect: (appointmentId: string) => void; onClose: () => void; onOpenVisit: (entry: CalendarEntry) => void;
}) {
  const t = useTranslations('calendarWorkspace');
  const calendarText = useTranslations('calendar');
  const locale = useLocale();
  const reducedMotion = useReducedMotion();
  const [revision, setRevision] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; detail: DeliveryDetail } | null>(null);
  const [failure, setFailure] = useState<{ key: string; cause: unknown } | null>(null);
  const deliveryId = entry?.deliveryId ?? null;
  const key = `${deliveryId}:${refreshKey}:${revision}`;
  useEffect(() => {
    if (!deliveryId || !active) return;
    const controller = new AbortController();
    void apiRequest(`/deliveries/${deliveryId}`, detailSchema, { signal: controller.signal }).then((detail) => {
      if (controller.signal.aborted) return;
      if (detail.delivery.id !== deliveryId) {
        setFailure({ key, cause: new Error('The visit preview received a different delivery') });
        return;
      }
      setLoaded({ key, detail }); setFailure(null);
    }, (cause: unknown) => { if (!controller.signal.aborted) setFailure({ key, cause }); });
    return () => controller.abort();
  }, [deliveryId, key, active]);
  const detail = loaded?.detail.delivery.id === deliveryId ? loaded.detail : null;
  const currentFailure = failure?.key === key ? failure : null;
  const loading = loaded?.key !== key && currentFailure === null;
  const refresh = () => { setFailure(null); setRevision((value) => value + 1); };
  if (!entry) return <section aria-label={t('visitPreview')} className="rounded-xl border border-border bg-card p-4"><Empty title={t('noSelection')}>{t('panelHint')}</Empty></section>;
  const freshAppointment = detail?.delivery.appointments.find(({ id }) => id === entry.appointment.id);
  const missing = detail !== null && freshAppointment === undefined;
  const appointment = freshAppointment ?? entry.appointment;
  const currentEntry = { ...entry, appointment };
  const sorted = entries.toSorted((left, right) => Date.parse(left.appointment.startsAt) - Date.parse(right.appointment.startsAt) || left.appointment.id.localeCompare(right.appointment.id));
  const index = sorted.findIndex(({ appointment: candidate }) => candidate.id === entry.appointment.id);
  const previous = index > 0 ? sorted[index - 1] : undefined;
  const next = index >= 0 ? sorted[index + 1] : undefined;
  const address = detail?.delivery.source.customer;
  const transport = appointment.transportAllocations?.filter(({ status }) => status === 'active') ?? [];
  const needsReview = detail?.appointmentPlanning?.find(({ appointmentId }) => appointmentId === appointment.id)?.reviewReason;
  return <motion.section aria-label={t('visitPreview')} data-appointment-id={appointment.id} initial={reducedMotion ? false : { opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.16 }}
    className="min-w-0 rounded-xl border border-info-foreground/30 bg-card p-4 shadow-sm sm:p-5">
    <div className="flex items-start justify-between gap-3"><div className="min-w-0"><p className="mb-1 flex items-center gap-2 text-xs font-medium text-info-foreground"><DetailIcon name="calendar" className="size-4" />{t('visitPreview')}</p><h2 className="break-words text-base font-semibold">{detail?.delivery.source.pickingName ?? entry.pickingName}</h2><p className="mt-1 text-xs text-muted-foreground">{detail?.delivery.source.customer.name ?? entry.customerName}</p></div><Button type="button" variant="ghost" size="icon" aria-label={t('backToDay')} title={t('backToDay')} onClick={onClose}>←</Button></div>
    <div className="my-3 flex flex-wrap items-center gap-1.5"><span className={`badge ${appointment.status === 'completed' ? 'success' : appointment.status === 'in_progress' ? 'warning' : 'neutral'}`}>{calendarText(appointment.status)}</span><VisitConfirmationBadge state={visitConfirmationState(appointment, appointment.assignments.length > 0)} />{needsReview ? <span className="badge warning">{t('workPending')}</span> : null}</div>
    <p className="text-[11px] leading-relaxed text-muted-foreground">{t('previewHelp')}</p>
    <div className="my-4 flex flex-wrap items-center justify-between gap-2"><div className="flex gap-1"><Button type="button" variant="outline" size="sm" aria-label={t('previousVisit')} disabled={!previous} onClick={() => { if (previous) onSelect(previous.appointment.id); }}>←</Button><Button type="button" variant="outline" size="sm" aria-label={t('nextVisit')} disabled={!next} onClick={() => { if (next) onSelect(next.appointment.id); }}>→</Button></div><Button type="button" variant="ghost" size="sm" disabled={loading} onClick={refresh}>{t('refreshPreview')}</Button></div>
    <div className="mb-3 min-h-4 text-[11px] text-muted-foreground" role="status">{loading && detail ? t('refreshingPreview') : null}</div>
    {currentFailure ? <Notice tone="error">{t('previewUnavailable')} {errorMessage(currentFailure.cause, locale)} <Button type="button" variant="outline" size="sm" onClick={refresh}>{t('retry')}</Button></Notice> : null}
    {missing ? <Notice>{t('appointmentRemoved')}</Notice> : <div className="space-y-3">
      <PreviewSection title={t('plannedInterval')} icon="clock"><p className="font-mono text-xs tabular-nums"><time dateTime={appointment.startsAt}>{formatDateTime(appointment.startsAt, locale)}</time><span className="mx-1">→</span><time dateTime={appointment.endsAt}>{formatDateTime(appointment.endsAt, locale)}</time></p><p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">{t('scheduleNotEta')}</p></PreviewSection>
      <PreviewSection title={t('sourceAddress')} icon="location"><p className="text-xs leading-relaxed">{address?.address ?? t('notProvided')}</p><p className="mt-1 text-xs text-muted-foreground">{[address?.city ?? entry.geography?.city, address?.province ?? entry.geography?.province, address?.postalCode ?? entry.geography?.postalCode, address?.country].filter(Boolean).join(', ')}</p></PreviewSection>
      <PreviewSection title={t('people')} icon="crew">{appointment.assignments.length ? <ul className="space-y-3">{appointment.assignments.map((assignment) => <li key={assignment.id}><strong className="block text-xs">{assignment.crewName}</strong><p className="mt-1 text-xs leading-relaxed text-muted-foreground">{assignment.people.map(({ name }) => name).join(' · ') || t('noPeople')}</p></li>)}</ul> : <p className="text-xs text-muted-foreground">{t('noPeople')}</p>}</PreviewSection>
      <PreviewSection title={t('vehicle')} icon="truck">{transport.length ? <ul className="space-y-2 text-xs">{transport.map(({ id, vehicle }) => <li key={id}><strong>{vehicle.name}</strong><span className="ml-2 font-mono">{vehicle.plate}</span>{vehicle.providerName ? <span className="mt-1 block text-muted-foreground">{vehicle.providerName}</span> : null}</li>)}</ul> : <p className="text-xs text-muted-foreground">{t('noVehicle')}</p>}{appointment.status === 'completed' || appointment.status === 'failed' ? <p className="mt-2 text-[11px] text-muted-foreground">{t('vehicleHistoryHelp')}</p> : null}</PreviewSection>
      {detail ? <PreviewWork detail={detail} appointmentId={appointment.id} /> : loading ? <Pending>{t('loadingPreview')}</Pending> : null}
    </div>}
    <div className="mt-4 border-t border-border pt-4"><Button type="button" className="w-full" disabled={missing || currentFailure !== null || loading} onClick={() => onOpenVisit(currentEntry)}>{t(appointment.status === 'booked' ? 'manageVisit' : appointment.status === 'in_progress' ? 'viewVisit' : 'visitHistory')}</Button></div>
  </motion.section>;
}

function PreviewSection({ title, icon, children }: { title: string; icon: DetailIconName; children: ReactNode }) {
  return <section className="rounded-lg border border-border bg-muted/20 p-3"><h3 className="mb-2 flex items-center gap-2 text-xs font-semibold"><DetailIcon name={icon} className="size-4 text-info-foreground" />{title}</h3>{children}</section>;
}

function PreviewWork({ detail, appointmentId }: { detail: DeliveryDetail; appointmentId: string }) {
  const t = useTranslations('calendarWorkspace');
  const workText = useTranslations('workPlan');
  const deliveryText = useTranslations('delivery');
  const format = useFormatter();
  const locale = useLocale();
  const scope = detail.delivery.appointments.find(({ id }) => id === appointmentId)?.workScope;
  const lines = detail.lineServices;
  const remaining = lines?.filter((line) => workOperations.some((operation) => line[operation.remaining] > 0));
  return <>
    <PreviewSection title={t('workForVisit')} icon="package">{scope ? <DataTable caption={t('workForVisit')} resetKey={`${appointmentId}:${scope.revision}`} className="table-fixed [&_td]:px-2 [&_th]:px-2"
      header={<tr><th scope="col">{workText('item')}</th></tr>} rows={scope.lines.map((line) => <tr key={line.sourceLineId}><td className="whitespace-normal text-xs">
        <strong className="block font-medium [overflow-wrap:anywhere]">{sourceLineLabel(detail.delivery.source, line.sourceItem, locale)}</strong><span className="mt-1 block text-[11px] text-muted-foreground">{deliveryServiceLabel(deliveryText, line.service)}</span>
        <span className="mt-2 flex flex-wrap gap-1">{workOperations.filter((operation) => line[operation.key] > 0).map((operation) => <span key={operation.key} className="badge neutral">{workText(operation.label)}: {format.number(line[operation.key] / 1000)} {line.sourceItem.uom}</span>)}</span>
      </td></tr>)} /> : <p className="text-xs leading-relaxed text-muted-foreground">{t('workNotRecorded')}</p>}</PreviewSection>
    <details className="rounded-lg border border-border bg-background p-3"><summary className="cursor-pointer text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{t('allRemaining')}</summary><p className="my-3 text-[11px] leading-relaxed text-muted-foreground">{t('remainingHelp')}</p>
      {!lines || lines.some(({ service }) => service === null) ? <p className="mb-2 text-xs text-muted-foreground">{t('remainingUnknown')}</p> : null}
      {remaining?.length ? <DataTable caption={t('allRemaining')} resetKey={appointmentId} className="table-fixed [&_td]:px-2 [&_th]:px-2" header={<tr><th scope="col">{workText('item')}</th></tr>}
        rows={remaining.map((line) => {
          const item = detail.delivery.source.items.find(({ sourceLineId }) => sourceLineId === line.sourceLineId);
          return <tr key={line.sourceLineId}><td className="whitespace-normal text-xs"><strong className="block font-medium [overflow-wrap:anywhere]">{item ? sourceLineLabel(detail.delivery.source, item, locale) : t('notProvided')}</strong><span className="mt-2 flex flex-wrap gap-1">{workOperations.filter((operation) => line[operation.remaining] > 0).map((operation) => <span key={operation.key} className="badge neutral">{workText(operation.label)}: {format.number(line[operation.remaining] / 1000)} {item?.uom}</span>)}</span></td></tr>;
        })} /> : lines && lines.every(({ service }) => service !== null) ? <p className="text-xs text-muted-foreground">{t('noneRemaining')}</p> : null}
    </details>
  </>;
}
