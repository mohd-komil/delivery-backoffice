'use client';

import { useLocale, useTranslations } from 'next-intl';
import { DropdownMenu } from 'radix-ui';
import { useId, useRef, useState, type ReactNode } from 'react';
import { z } from 'zod';
import { formatLocale } from '@/i18n/config';
import type { Appointment, Crew, DeliveryDetail, Skill, TaskTemplate, Vehicle } from '@/lib/contracts';
import { CALENDAR_ZONE, formatDateTime, romeOffset } from '@/lib/time';
import { visitConfirmationState } from '@/lib/visit-confirmation';
import { visitWorkReviewReason } from '@/lib/visit-work';
import { AppointmentBookingDialog } from './appointment-booking-form';
import { DeliveryDetailCard } from './delivery-detail-card';
import { DetailHeading, DetailIcon, deliveryStatusLabel } from './delivery-detail-presentation';
import { RecordedSkillBadges } from './skill-choices';
import { ActionForm, Empty, Field, textField } from './ui';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from './ui/accordion';
import { Button } from './ui/button';
import { Combobox } from './ui/combobox';
import { TablePagination } from './ui/data-table';
import { useDialogState } from './ui/dialog';
import { VisitConfirmationBadge } from './visit-confirmation-badge';
import { VisitCustomerConfirmation } from './visit-customer-confirmation';
import { VisitSchedulingDialog, type VisitSchedulingAction } from './visit-scheduling-dialog';
import { VisitTransport } from './visit-transport';
import { VisitWorkEditor } from './visit-work';

type VisitCommand = (path: string, body: unknown, method?: string) => Promise<number>;
type VisitEntry = { appointment: Appointment; number: number };
type VisitResources = { crews: Crew[]; templates: TaskTemplate[]; skills: Skill[]; vehicles: Vehicle[] };

function visitInterval({ startsAt, endsAt }: Appointment, locale: string) {
  if (romeOffset(startsAt) !== romeOffset(endsAt)) return `${formatDateTime(startsAt, locale)} → ${formatDateTime(endsAt, locale)}`;
  return new Intl.DateTimeFormat(formatLocale(locale), {
    timeZone: CALENDAR_ZONE, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatRange(new Date(startsAt), new Date(endsAt));
}

export function VisitWorkspace({ detail, crews, templates, skills, vehicles, initialAppointmentId, refreshKey, command, refresh, renderResults }: VisitResources & {
  detail: DeliveryDetail; initialAppointmentId?: string | null; refreshKey: number; command: VisitCommand; refresh: () => void;
  renderResults: (appointment: Appointment) => ReactNode;
}) {
  const t = useTranslations('delivery');
  const workspace = useTranslations('visitWorkspace');
  const [selection, setSelection] = useState(initialAppointmentId);
  const selectionRegion = useId();
  const listHeading = useRef<HTMLElement>(null);
  const { delivery } = detail;
  const entries = delivery.appointments.map((appointment, index) => ({ appointment, number: index + 1 }));
  const booked = entries.filter(({ appointment }) => appointment.status === 'booked');
  const inProgress = delivery.completedAt ? [] : entries.filter(({ appointment }) => appointment.status === 'in_progress');
  const active = [...booked, ...inProgress];
  const selected = active.find(({ appointment }) => appointment.id === selection) ?? active[0];
  const selectedId = selected?.appointment.id;

  return <div className="grid min-w-0 gap-4" aria-label={workspace('visits')}>
    <section aria-label={t('visitsCrews')} className="min-w-0 overflow-hidden rounded-xl border border-border bg-card shadow-xs">
      <header ref={listHeading} tabIndex={-1} className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-5 sm:py-4">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <DetailHeading icon="calendar">{workspace('visits')}</DetailHeading>
          <span className="badge neutral" aria-label={workspace('bookedCount', { count: booked.length })}>{booked.length}</span>
        </div>
        <AppointmentBookingDialog delivery={delivery} lineServices={detail.lineServices} command={command} triggerLabel={workspace('bookVisit')}
          closeLabel={workspace('closeDialog')} primary={active.length === 0} />
      </header>
      {booked.length > 0 ? <VisitList entries={booked} title={t('visitsCrews')} selectedId={selectedId} onSelect={setSelection} selectionRegion={selectionRegion} />
        : <div className="p-4"><Empty title={t('noBooked')} /></div>}
    </section>
    {inProgress.length > 0 ? <section aria-label={t('activeVisitResults')} className="min-w-0 overflow-hidden rounded-xl border border-border bg-card shadow-xs">
      <header className="border-b border-border px-4 py-3"><DetailHeading icon="clock" tone="warning">{t('activeVisitResults')}</DetailHeading></header>
      <VisitList entries={inProgress} title={t('activeVisitResults')} selectedId={selectedId} onSelect={setSelection} selectionRegion={selectionRegion} />
    </section> : null}
    {selected ? <div id={selectionRegion} className="min-w-0"><SelectedVisit key={selected.appointment.id} entry={selected} detail={detail}
      crews={crews} templates={templates} skills={skills} vehicles={vehicles} refreshKey={refreshKey} command={command} refresh={refresh} renderResults={renderResults}
      focusVisitList={() => listHeading.current?.focus({ preventScroll: true })} /></div> : null}
  </div>;
}

function VisitList({ entries, title, selectedId, onSelect, selectionRegion }: {
  entries: readonly VisitEntry[]; title: string; selectedId: string | undefined; onSelect: (id: string) => void; selectionRegion: string;
}) {
  const t = useTranslations('delivery');
  const locale = useLocale();
  const listId = useId();
  const pageSize = 10;
  const [requestedPage, setPage] = useState(() => Math.floor(Math.max(0, entries.findIndex(({ appointment }) => appointment.id === selectedId)) / pageSize) + 1);
  const page = Math.min(requestedPage, Math.ceil(entries.length / pageSize));
  if (page !== requestedPage) setPage(page);
  return <>
    <ul id={listId} className="divide-y divide-border">
      {entries.slice((page - 1) * pageSize, page * pageSize).map(({ appointment, number }) => {
        const selected = appointment.id === selectedId;
        const teams = appointment.assignments.map(({ crewName }) => crewName).join(', ');
        return <li key={appointment.id}><button type="button" data-appointment-id={appointment.id} aria-pressed={selected} aria-controls={selectionRegion}
          className={`grid min-h-14 w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 border-s-3 border-transparent px-3 py-2.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:grid-cols-[minmax(0,1fr)_minmax(0,0.6fr)_auto] sm:px-4 ${selected ? 'border-s-info-foreground bg-info/55' : 'hover:bg-muted/50'}`}
          onClick={() => onSelect(appointment.id)}>
          <span className="min-w-0"><span className="block text-sm font-semibold">{t('visitNumber', { number })}{appointment.returnRequestId ? ` ${t('returnVisitSuffix')}` : ''}</span>
            <span className="mt-0.5 block text-xs text-muted-foreground tabular-nums">{visitInterval(appointment, locale)}</span></span>
          <span className="col-start-1 row-start-2 min-w-0 break-words text-xs text-muted-foreground sm:col-start-2 sm:row-start-1">{teams || t('noCrew')}</span>
          <span className={`badge col-start-2 row-start-1 justify-self-end sm:col-start-3 ${appointment.status === 'in_progress' ? 'warning' : 'info'}`}>{deliveryStatusLabel(t, appointment.status)}</span>
        </button></li>;
      })}
    </ul>
    {entries.length > pageSize ? <div className="border-t border-border px-4"><TablePagination caption={title} tableId={listId} page={page}
      pageSize={pageSize} total={entries.length} onPageChange={setPage} /></div> : null}
  </>;
}

function SelectedVisit({ entry, detail, crews, templates, skills, vehicles, refreshKey, command, refresh, renderResults, focusVisitList }: VisitResources & {
  entry: VisitEntry; detail: DeliveryDetail; refreshKey: number; command: VisitCommand; refresh: () => void;
  renderResults: (appointment: Appointment) => ReactNode; focusVisitList: () => void;
}) {
  const t = useTranslations('delivery');
  const workspace = useTranslations('visitWorkspace');
  const locale = useLocale();
  const [action, setAction, dialogOpen] = useDialogState<VisitSchedulingAction>();
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const assignTrigger = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLElement>(null);
  const { appointment, number } = entry;
  const { delivery } = detail;
  const active = appointment.status === 'booked';
  const mutable = active && !delivery.completedAt;
  const planning = detail.appointmentPlanning?.find(({ appointmentId }) => appointmentId === appointment.id);
  const staffed = appointment.assignments.some(({ people }) => people.length > 0);
  const confirmation = visitConfirmationState(appointment, staffed);
  const reviewReason = visitWorkReviewReason(appointment.workScope, planning);
  const requiresWorkReview = !!planning?.canEdit && !!detail.lineServices && !!reviewReason && reviewReason !== 'stock_pending';

  function restoreSchedulingFocus(event: Event) {
    const opener = action === 'assign' ? assignTrigger.current : menuTrigger.current;
    const target = opener?.isConnected ? opener : heading.current;
    event.preventDefault();
    if (target?.isConnected) target.focus({ preventScroll: true });
    else focusVisitList();
  }

  return <article ref={heading} id={`visit-${appointment.id}`} tabIndex={-1} data-visit-selected className="visit-card visit-planning-card grid min-w-0 scroll-mt-4 gap-4 outline-none focus-visible:ring-2 focus-visible:ring-ring">
    <header className="flex min-w-0 flex-wrap items-start justify-between gap-3 rounded-xl border border-border bg-card p-4 shadow-xs sm:p-5">
      <div className="min-w-0 flex-1">
        <div className="mb-2 flex flex-wrap items-center gap-2"><DetailHeading icon="calendar">{t('visitNumber', { number })}{appointment.returnRequestId ? ` ${t('returnVisitSuffix')}` : ''}</DetailHeading>
          <span className={`badge ${active ? 'info' : 'warning'}`}>{deliveryStatusLabel(t, appointment.status)}</span></div>
        <p className="text-base font-semibold tabular-nums sm:text-lg">{visitInterval(appointment, locale)}</p>
        <p className="mt-1 text-xs text-muted-foreground">{CALENDAR_ZONE}</p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <VisitConfirmationBadge state={confirmation} />
          {active && !staffed && !delivery.completedAt ? <p className="text-xs text-muted-foreground">{workspace('unstaffedConfirmation')}</p> : null}
        </div>
      </div>
      {mutable ? <DropdownMenu.Root modal={false}><DropdownMenu.Trigger asChild><Button ref={menuTrigger} type="button" variant="outline" size="sm" aria-label={workspace('visitActions')}
        className="shrink-0 max-sm:size-10 max-sm:px-0"><span className="hidden sm:inline">{workspace('visitActions')}</span><span aria-hidden="true">⋯</span></Button></DropdownMenu.Trigger>
        <DropdownMenu.Portal><DropdownMenu.Content align="end" sideOffset={6} className="z-[70] min-w-48 rounded-lg border border-border bg-popover p-1 text-sm text-popover-foreground shadow-lg">
          <DropdownMenu.Item className="cursor-pointer rounded-md px-3 py-2 outline-none data-highlighted:bg-accent" onSelect={() => setAction('reschedule')}>{t('reschedule')}</DropdownMenu.Item>
          <DropdownMenu.Item className="cursor-pointer rounded-md px-3 py-2 text-destructive outline-none data-highlighted:bg-accent" onSelect={() => setAction('cancel')}>{t('cancelThisVisit')}</DropdownMenu.Item>
        </DropdownMenu.Content></DropdownMenu.Portal>
      </DropdownMenu.Root> : null}
    </header>
    <div className="@container min-w-0"><div className="grid min-w-0 items-start gap-4 @min-[42rem]:grid-cols-[minmax(0,1.12fr)_minmax(0,1fr)]">
      <VisitWorkEditor detail={detail} appointment={appointment} planning={planning} command={command} compact />
        <DeliveryDetailCard title={workspace('peopleAndTasks')} icon="crew" badge={appointment.assignments.length}>
          <div className="grid min-w-0 gap-3">
            {appointment.assignments.length > 0 ? <p className="text-sm font-medium break-words">{appointment.assignments.map(({ crewName }) => crewName).join(' · ')}</p> : <p className="text-sm text-muted-foreground">{t('noCrew')}</p>}
            {mutable ? <Button ref={assignTrigger} type="button" variant={!staffed && !requiresWorkReview ? 'default' : 'outline'} size="sm"
              className="h-auto min-h-9 w-fit whitespace-normal text-left" aria-haspopup="dialog" onClick={() => setAction('assign')}>{t('assignSnapshots')}</Button> : null}
            {appointment.assignments.length > 0 ? <CrewChecklist appointment={appointment} crews={crews} waiver={mutable ? <WaiverForm appointment={appointment} version={delivery.version} command={command} /> : null} /> : null}
            {!delivery.completedAt ? <VisitResponsibleForm appointment={appointment} version={delivery.version} command={command} compact /> : null}
          </div>
        </DeliveryDetailCard>
      {active || appointment.customerConfirmation ? <VisitCustomerConfirmation compact appointment={appointment} deliveryId={delivery.id}
        onConfirmed={refresh} version={delivery.version} refreshKey={refreshKey}
        onResend={mutable ? (requestId) => command(`/appointments/${appointment.id}/confirmation-email/resend`, { version: delivery.version, requestId }) : undefined}
        onConfirm={mutable && !appointment.lineWorkReviewRequired ? () => command(`/appointments/${appointment.id}/confirm-customer`, { version: delivery.version }) : undefined} /> : null}
      <VisitTransport compact deliveryId={delivery.id} version={delivery.version} appointment={appointment} vehicles={vehicles}
        closed={delivery.completedAt !== null} sourceReview={delivery.sourceReview} refreshKey={refreshKey} command={command} />
    </div></div>
    {renderResults(appointment)}
    {action ? <VisitSchedulingDialog action={action} open={dialogOpen} detail={detail} appointment={appointment} crews={crews} templates={templates}
      skills={skills} refreshKey={refreshKey} command={command} onClose={() => setAction(null)} onCloseAutoFocus={restoreSchedulingFocus}
      closeLabel={workspace('closeDialog')}
      cancelExplanation={[workspace('cancelResources'), ...(appointment.returnRequestId ? [workspace('cancelReturnRequest')] : [])].join(' ')} /> : null}
  </article>;
}

function CrewChecklist({ appointment, crews, waiver }: { appointment: Appointment; crews: Crew[]; waiver: ReactNode }) {
  const t = useTranslations('delivery');
  const workspace = useTranslations('visitWorkspace');
  const checkpoints = appointment.assignments.flatMap(({ tasks }) => tasks.flatMap(({ checklist }) => checklist));
  const done = checkpoints.filter((checkpoint) => checkpoint.done).length;
  const waived = checkpoints.filter((checkpoint) => checkpoint.waiver && !checkpoint.done).length;
  const disabledCrew = appointment.assignments.some(({ crewId }) => crews.find(({ id }) => id === crewId)?.enabled === false);
  return <>
    {disabledCrew ? <p className="text-xs text-warning-foreground" role="status">{t('disabledReview')}</p> : null}
    <Accordion type="single" collapsible className="rounded-lg border border-border">
      <AccordionItem value="crew-checklist">
        <AccordionTrigger><span className="grid min-w-0 gap-0.5">{workspace('crewChecklist')}
          {checkpoints.length > 0 ? <span className="text-xs font-normal text-muted-foreground">{workspace('checklistProgress', { done, total: checkpoints.length })}
            {waived ? ` · ${workspace('checkpointsWaived', { count: waived })}` : ''}</span> : null}</span></AccordionTrigger>
        <AccordionContent forceMount className="data-[state=closed]:hidden"><VisitAssignments appointment={appointment} crews={crews} />{waiver}</AccordionContent>
      </AccordionItem>
    </Accordion>
  </>;
}

export function VisitAssignments({ appointment, crews }: { appointment: Appointment; crews?: Crew[] }) {
  const t = useTranslations('delivery');
  if (appointment.assignments.length === 0) return <p className="muted">{t('noCrew')}</p>;

  return appointment.assignments.map((assignment) => <div className="assignment" key={assignment.id}>
    <h4><DetailIcon name="crew" className="text-info-foreground" />{assignment.crewName}
      {crews?.find((crew) => crew.id === assignment.crewId)?.enabled === false ? <span className="badge warning">{t('disabledReview')}</span> : null}</h4>
    <p className="muted small">{t('assignedPeople', { people: assignment.people.map((person) => person.external ? t('externalName', { name: person.name }) : person.name).join(', ') })}</p>
    {assignment.tasks.slice().sort((left, right) => left.order - right.order).map((task) => <div className="task" key={task.id}>
      <div className="card-topline"><strong>{task.title}</strong><span className={task.severity === 'high' ? 'badge warning' : 'badge neutral'}>{t('taskSeverityOrder', { severity: deliveryStatusLabel(t, task.severity), order: task.order })}</span></div>
      <RecordedSkillBadges skills={task.requiredSkillsSnapshot} />
      <ul className="task-checklist">{task.checklist.map((checkpoint) => <li key={checkpoint.id}>
        <span className={checkpoint.done || checkpoint.waiver ? 'check done' : 'check'} aria-label={checkpoint.done ? t('checkpointCompleted') : checkpoint.waiver ? t('checkpointWaived') : t('checkpointPending')}>{checkpoint.done ? '✓' : checkpoint.waiver ? '−' : ''}</span>
        <div>{checkpoint.label}{checkpoint.waiver ? <small className="cell-sub">{t('waivedReason', { reason: checkpoint.waiver.reason })}</small> : null}</div>
      </li>)}</ul>
    </div>)}
  </div>);
}

export function VisitResponsibleForm({ appointment, version, command, compact = false }: { appointment: Appointment; version: number; command: VisitCommand; compact?: boolean }) {
  const t = useTranslations('delivery');
  const workspace = useTranslations('visitWorkspace');
  const [editing, setEditing] = useState(false);
  const [selection, setSelection] = useState<{ id: string; label: string } | null>(null);
  const editorId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const candidates = new Map(appointment.assignments.flatMap((assignment) => assignment.people.map((person) =>
    [person.id, { name: person.name, crewName: assignment.crewName }] as const)));
  if (candidates.size === 0 && !selection) return null;

  const current = appointment.responsibleParticipant;
  const defaultId = current && candidates.has(current.id) ? current.id : (candidates.size === 1 ? candidates.keys().next().value : undefined) ?? '';
  const selectedId = selection?.id ?? defaultId;
  const unavailable = selection && !candidates.has(selection.id) ? selection : null;
  const dataScope = JSON.stringify([appointment.id, appointment.status, current?.id, Array.from(candidates.keys()).sort()]);
  const form = <ActionForm dataVersion={version} dataScope={dataScope} submitDisabled={!!unavailable} submitLabel={t('saveVisitResponsible')} successMessage={t('visitResponsibleSaved')} secondary onSubmit={async (data) => {
    const saved = await command(`/appointments/${appointment.id}/responsible`, { version, participantId: z.uuid().parse(textField(data, 'participantId')) }, 'PATCH');
    setSelection(null);
    if (compact) { setEditing(false); trigger.current?.focus({ preventScroll: true }); }
    return saved;
  }}>
    <Field label={t('chooseVisitResponsible')} hint={t('visitResponsibleHint')}>
      <Combobox name="participantId" required value={selectedId} onChange={(event) => {
        const id = event.currentTarget.value;
        const person = candidates.get(id);
        if (person) setSelection({ id, label: `${person.name} · ${person.crewName}` });
      }}>
        <option value="" disabled>{t('selectVisitParticipant')}</option>
        {unavailable ? <option value={unavailable.id} disabled>{unavailable.label} · {t('stateUnavailable')}</option> : null}
        {Array.from(candidates, ([id, person]) => <option value={id} key={id}>{person.name} · {person.crewName}</option>)}
      </Combobox>
    </Field>
  </ActionForm>;
  if (!compact) return <DeliveryDetailCard title={t('visitResultResponsibility')} icon="customer" tone={current ? 'success' : 'warning'}>
    {current ? <p>{t('currentVisitResponsible', { name: current.name })}</p> : null}{form}
  </DeliveryDetailCard>;

  return <section role="region" aria-label={t('visitResultResponsibility')} className="min-w-0 border-t border-border pt-3">
    <div className="flex flex-wrap items-center justify-between gap-2"><div className="min-w-0">
      <h4 className="text-xs font-medium text-muted-foreground">{t('visitResultResponsibility')}</h4>
      <p className={`mt-0.5 text-sm font-medium break-words ${current ? '' : 'text-warning-foreground'}`}>{current ? current.name : workspace('noResponsible')}</p>
    </div><Button ref={trigger} type="button" variant="outline" size="sm" aria-expanded={editing} aria-controls={editorId} onClick={() => { if (editing) setSelection(null); setEditing(!editing); }}
      className="h-auto min-h-9 whitespace-normal text-left">{workspace(editing ? 'hideResponsible' : current ? 'changeResponsible' : 'chooseResponsible')}</Button></div>
    <div id={editorId} hidden={!editing}>{editing ? form : null}</div>
  </section>;
}

function WaiverForm({ appointment, version, command }: { appointment: Appointment; version: number; command: VisitCommand }) {
  const t = useTranslations('delivery');
  const [selection, setSelection] = useState<{ id: string; label: string } | null>(null);
  const [reason, setReason] = useState('');
  const pending = appointment.assignments.flatMap((assignment) => assignment.tasks.flatMap((task) => task.checklist.filter((checkpoint) => !checkpoint.done && !checkpoint.waiver).map((checkpoint) => ({ ...checkpoint, crewName: assignment.crewName, taskTitle: task.title }))));
  if (pending.length === 0 && !reason && !selection) return null;
  const selectedId = selection?.id ?? pending[0]?.id ?? '';
  const unavailable = selection && !pending.some(({ id }) => id === selection.id) ? selection : null;
  const dataScope = JSON.stringify([appointment.id, appointment.status, pending.map(({ id }) => id).sort()]);
  function chooseCheckpoint(id: string) {
    const checkpoint = pending.find((entry) => entry.id === id);
    if (checkpoint) setSelection({ id, label: `${checkpoint.crewName} · ${checkpoint.taskTitle} · ${checkpoint.label}` });
  }
  return <details className="mt-4 rounded-lg border border-border p-3"><summary className="cursor-pointer text-sm font-medium">{t('waiveCheckpoint')}</summary>
    <p className="mt-2 text-xs text-muted-foreground">{t('waiverHint')}</p>
    <ActionForm dataVersion={version} dataScope={dataScope} submitDisabled={!selectedId || !!unavailable} submitLabel={t('recordWaiver')} secondary onSubmit={async (data) => {
      const saved = await command(`/appointments/${appointment.id}/checklist/${textField(data, 'checkpointId')}/waive`, { version, reason: textField(data, 'reason') });
      setSelection(null); setReason(''); return saved;
    }}>
      <Field label={t('checkpoint')}><Combobox name="checkpointId" required value={selectedId} onChange={(event) => chooseCheckpoint(event.currentTarget.value)}>
        {!selectedId ? <option value="" disabled>{t('stateUnavailable')}</option> : null}
        {unavailable ? <option value={unavailable.id} disabled>{unavailable.label} · {t('stateUnavailable')}</option> : null}
        {pending.map((checkpoint) => <option key={checkpoint.id} value={checkpoint.id}>{checkpoint.crewName} · {checkpoint.taskTitle} · {checkpoint.label}</option>)}
      </Combobox></Field>
      <Field label={t('reason')}><textarea name="reason" rows={2} required maxLength={2000} value={reason} onChange={(event) => {
        setReason(event.target.value);
        if (!selection) chooseCheckpoint(selectedId);
      }} /></Field>
    </ActionForm>
  </details>;
}
