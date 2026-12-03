'use client';

import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { useId, useRef, useState } from 'react';
import { motion } from 'motion/react';
import type { Appointment, Delivery, LineService, RemainingWorkEstimate, WorkLine } from '@/lib/contracts';
import { formatDateTime } from '@/lib/time';
import { initialWorkDrafts, rebaseWorkDrafts, validateWorkDrafts, workCommandAttempt, workFormData, workOperations, type WorkCommandAttempt } from '@/lib/visit-work';
import { DateTimeInput, dateTimeField } from './date-time-fields';
import { ActionForm, Field, Notice, textField } from './ui';
import { DeliveryDetailCard } from './delivery-detail-card';
import { Button } from './ui/button';
import { Combobox } from './ui/combobox';
import { Dialog, DialogClose, DialogContent, DialogTitle, DialogTrigger, useDialogState } from './ui/dialog';
import { WorkScopeFields } from './visit-work';
import { BookingSequenceFeedback, type BookingConfirmation, type BookingNextStatus } from './booking-sequence-feedback';

type AppointmentBookingProps = {
  delivery: Delivery;
  lineServices: LineService[] | undefined;
  remainingWorkEstimate?: RemainingWorkEstimate;
  command: (path: string, body: unknown) => Promise<number>;
};

export type BookingNavigation = {
  returnToInbox: (confirmed: BookingConfirmation) => void;
  next?: { picking: string; open: (confirmed: BookingConfirmation) => void };
  status?: BookingNextStatus;
};

type BookingPayload = { version: number; startsAt: string; endsAt: string; workLines: WorkLine[]; returnRequestId?: string };

function matchesBooking(appointment: Appointment, attempted: BookingPayload): boolean {
  const lines = appointment.workScope?.lines;
  return appointment.status !== 'cancelled' && Date.parse(appointment.startsAt) === Date.parse(attempted.startsAt)
    && Date.parse(appointment.endsAt) === Date.parse(attempted.endsAt) && appointment.returnRequestId === (attempted.returnRequestId ?? null)
    && lines?.length === attempted.workLines.length && attempted.workLines.every((line) => lines.some((saved) => (
      saved.sourceLineId === line.sourceLineId && saved.deliveryMilli === line.deliveryMilli && saved.installationMilli === line.installationMilli
      && saved.collectionMilli === line.collectionMilli && Boolean(saved.customerStockConfirmed) === Boolean(line.customerStockConfirmed)
    )));
}

export function AppointmentBookingForm(props: AppointmentBookingProps & { initialReturnRequestId?: string; navigation?: BookingNavigation; onBooked?: () => void }) {
  const t = useTranslations('delivery');

  return <DeliveryDetailCard title={t('bookHeading')} icon="calendar" className="appointment-booking">
    <AppointmentBookingFields key={`${props.delivery.id}:${props.initialReturnRequestId ?? ''}`} {...props} />
  </DeliveryDetailCard>;
}

export function AppointmentBookingDialog({
  triggerLabel, closeLabel, primary = false, initialReturnRequestId, showTrigger = true, onCloseAutoFocus, ...props
}: AppointmentBookingProps & {
  triggerLabel?: string;
  closeLabel?: string;
  primary?: boolean;
  initialReturnRequestId?: string;
  showTrigger?: boolean;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const t = useTranslations('delivery');
  const [booking, setBooking, open] = useDialogState<true>();
  const blocked = props.delivery.sourceReview || props.delivery.completedAt !== null;
  const blockedDescription = useId();

  return <div className="min-w-0">
    <Dialog open={open} onOpenChange={(next) => setBooking(next ? true : null)}>
      {showTrigger ? <DialogTrigger asChild>
        <Button type="button" variant={primary ? 'default' : 'outline'} className="max-w-full whitespace-normal"
          disabled={blocked} aria-describedby={blocked ? blockedDescription : undefined}>
          {triggerLabel ?? t('book')}
        </Button>
      </DialogTrigger> : null}
      {booking ? <DialogContent className="dialog visit-scheduling-dialog appointment-booking z-[60]" overlayClassName="z-[55]" translate="no" aria-describedby={undefined}
        onCloseAutoFocus={onCloseAutoFocus}>
        <div className="section-title">
          <DialogTitle asChild><h2 className="text-base font-semibold">{t('bookHeading')}</h2></DialogTitle>
          <DialogClose asChild><button type="button" className="icon-button" aria-label={closeLabel ?? t('closeDetails')}>×</button></DialogClose>
        </div>
        <AppointmentBookingFields {...props} initialReturnRequestId={initialReturnRequestId} onBooked={() => setBooking(null)} />
      </DialogContent> : null}
    </Dialog>
    {showTrigger && blocked ? <p id={blockedDescription} className="mt-2 text-xs leading-relaxed text-muted-foreground">{t('bookBlocked')}</p> : null}
  </div>;
}

function AppointmentBookingFields({ delivery, lineServices, remainingWorkEstimate, command, initialReturnRequestId, navigation, onBooked }: AppointmentBookingProps & {
  initialReturnRequestId?: string;
  navigation?: BookingNavigation;
  onBooked?: () => void;
}) {
  const t = useTranslations('delivery');
  const workText = useTranslations('workPlan');
  const locale = useLocale();
  const purposeName = useId();
  const attempt = useRef<{ request: WorkCommandAttempt<BookingPayload>; existingIds: Set<string> } | null>(null);
  const [purpose, setPurpose] = useState<'regular' | 'return'>(initialReturnRequestId === undefined ? 'regular' : 'return');
  const [returnId, setReturnId] = useState(initialReturnRequestId ?? '');
  const [defaults, setDefaults] = useState(() => initialWorkDrafts(lineServices ?? []));
  const [workDrafts, setWorkDrafts] = useState(defaults);
  const requests = delivery.returnRequests.filter((request) => request.status === 'requested');
  const selectedRequest = requests.find((request) => request.id === returnId);
  const origin = selectedRequest ? delivery.appointments.find((visit) => visit.id === selectedRequest.originAppointmentId) : undefined;

  const blocked = delivery.sourceReview || delivery.completedAt !== null;
  const work = validateWorkDrafts(workDrafts, lineServices ?? []);
  const coversAllRemaining = !blocked && !work.error && lineServices !== undefined && matchesRemainingWork(work.lines, lineServices);
  const minutes = remainingWorkEstimate?.basis !== 'unknown' && !remainingWorkEstimate?.exceedsLimit ? remainingWorkEstimate?.minutes ?? 0 : 0;
  const scope = JSON.stringify({
    blocked,
    work: workFormData(delivery.source, lineServices),
    returns: requests.slice().sort((left, right) => left.id.localeCompare(right.id)).map((request) => ({
      id: request.id, originId: request.originAppointmentId, reason: request.reason, remainingWork: request.remainingWork, notes: request.notes,
      origin: delivery.appointments.find((visit) => visit.id === request.originAppointmentId)?.startsAt,
    })),
  });

  function rebase() {
    const next = initialWorkDrafts(lineServices ?? []);
    setWorkDrafts((drafts) => rebaseWorkDrafts(drafts, defaults, next));
    setDefaults(next);
  }

  return <>
      {blocked ? <Notice>{t('bookBlocked')}</Notice> : null}
      <p className="small muted">{t('bookingIntro')}</p>
      <ActionForm dataVersion={delivery.version} dataScope={scope} onRebaseDraft={rebase}
        submitLabel={t(navigation ? 'bookAndReturn' : 'book')} alternateSubmitLabel={navigation?.next ? t('bookAndNext') : undefined}
        successMessage={navigation ? false : undefined}
        submitDisabled={!lineServices || blocked} onSubmit={async (data, action) => {
        const startsAt = dateTimeField(data, 'startsAt', t);
        const endsAt = dateTimeField(data, 'endsAt', t);
        if (endsAt <= startsAt) throw new Error(t('endAfterStart'));
        const returnRequestId = textField(data, 'returnRequestId');
        if (purpose === 'return' && !requests.some((request) => request.id === returnRequestId)) throw new Error(t('bookingChooseReturn'));
        const previous = attempt.current;
        const priorPayload = previous?.request.payload;
        if (previous && priorPayload?.startsAt === startsAt && priorPayload.endsAt === endsAt && (priorPayload.returnRequestId ?? '') === returnRequestId
          && delivery.appointments.some((visit) => !previous.existingIds.has(visit.id) && matchesBooking(visit, priorPayload))) {
          throw new Error(t('bookingCheckExisting'));
        }
        if (work.error) throw new Error(workText(work.error));
        const payload: BookingPayload = { version: delivery.version, startsAt, endsAt, workLines: work.lines, ...(returnRequestId ? { returnRequestId } : {}) };
        const request = workCommandAttempt(payload, previous?.request ?? null);
        if (request !== previous?.request) attempt.current = { request, existingIds: new Set(delivery.appointments.map(({ id }) => id)) };
        const savedVersion = await command('/appointments', { ...payload, requestId: request.requestId });
        attempt.current = null;
        setPurpose('regular');
        setReturnId('');
        setWorkDrafts((drafts) => drafts.map((draft) => ({ ...draft, deliveryMilli: '0', installationMilli: '0', collectionMilli: '0', customerStockConfirmed: false })));
        if (navigation) {
          const confirmed = { picking: delivery.source.pickingName, startsAt, endsAt };
          if (action === 'alternate' && navigation.next) navigation.next.open(confirmed);
          else navigation.returnToInbox(confirmed);
        } else {
          onBooked?.();
        }
        return savedVersion;
      }}>
        <fieldset className="booking-section">
          <legend className="booking-legend"><span aria-hidden="true">1</span>{t('bookingPurpose')}</legend>
          <div className="booking-purpose-grid">
            <label className="booking-purpose-option">
              <input type="radio" name={purposeName} value="regular" checked={purpose === 'regular'} onChange={() => setPurpose('regular')} />
              <span><strong>{t('regularVisit')}</strong><small>{t('bookingRegularHint')}</small></span>
            </label>
            <label className="booking-purpose-option" aria-disabled={requests.length === 0}>
              <input type="radio" name={purposeName} value="return" checked={purpose === 'return'} disabled={requests.length === 0} onChange={() => { setPurpose('return'); if (!selectedRequest) setReturnId(requests.length === 1 ? requests[0]?.id ?? '' : ''); }} />
              <span><strong>{t('bookingReturnVisit')}</strong><small>{requests.length ? t('bookingReturnCount', { count: requests.length }) : t('bookingNoReturns')}</small></span>
            </label>
          </div>
          {purpose === 'return' ? <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
            <Field label={t('returnRequest')}><Combobox name="returnRequestId" required value={selectedRequest?.id ?? ''} onChange={(event) => setReturnId(event.target.value)}>
              <option value="">{t('bookingChooseReturn')}</option>
              {requests.map((request) => <option value={request.id} key={request.id}>{request.reason}</option>)}
            </Combobox></Field>
            {selectedRequest ? <div className="booking-return-preview">
              <h4>{t('remainingWork')}</h4><p className="whitespace-pre-wrap break-words">{selectedRequest.remainingWork}</p>
              {origin ? <p className="small muted">{t('bookingOrigin', { date: formatDateTime(origin.startsAt, locale) })}</p> : null}
              {selectedRequest.notes ? <p className="small whitespace-pre-wrap break-words">{selectedRequest.notes}</p> : null}
            </div> : null}
          </motion.div> : <input type="hidden" name="returnRequestId" value="" />}
        </fieldset>
        <fieldset className="booking-section">
          <legend className="booking-legend"><span aria-hidden="true">2</span>{workText('scopeTitle')}</legend>
          <p className="small muted mb-3">{workText('repeatHint')}</p>
          {lineServices ? <WorkScopeFields source={delivery.source} lines={lineServices} drafts={workDrafts} onChange={setWorkDrafts} /> : <Notice>{workText('unavailable')}</Notice>}
        </fieldset>
        <fieldset className="booking-section">
          <legend className="booking-legend"><span aria-hidden="true">3</span>{t('bookingSchedule')}</legend>
          {work.lines.length > 0 ? <BookingWorkSummary source={delivery.source} lines={work.lines} /> : null}
          <BookingScheduleFields minutes={minutes} coversAllRemaining={coversAllRemaining} />
        </fieldset>
        <p className="small muted">{t('bookingNextStep')}</p>
        {navigation?.status ? <BookingSequenceFeedback status={navigation.status} />
          : navigation?.next ? <p className="small muted break-words"><strong className="font-medium text-foreground">{t('bookingNextPicking', { picking: navigation.next.picking })}</strong></p> : null}
      </ActionForm>
  </>;
}

function matchesRemainingWork(selected: readonly WorkLine[], remaining: readonly LineService[]) {
  const selectedByLine = new Map(selected.map((line) => [line.sourceLineId, line]));
  return remaining.every((line) => workOperations.every(({ key, remaining: quantity }) =>
    line[quantity] === (selectedByLine.get(line.sourceLineId)?.[key] ?? 0)));
}

function BookingWorkSummary({ source, lines }: { source: Delivery['source']; lines: readonly WorkLine[] }) {
  const t = useTranslations('delivery');
  const workText = useTranslations('workPlan');
  const format = useFormatter();
  const unitsByLine = new Map(source.items.map((line) => [line.sourceLineId, line.uom]));

  return <div className="mb-3 rounded-md border border-border bg-muted/25 px-3 py-2 text-xs">
    <p className="font-medium">{t('bookingWorkSummary')}</p>
    <dl className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
      {workOperations.map(({ key, label }) => {
        const quantities = new Map<string, number>();
        for (const line of lines) {
          if (line[key] === 0) continue;
          const unit = unitsByLine.get(line.sourceLineId) ?? '';
          quantities.set(unit, (quantities.get(unit) ?? 0) + line[key]);
        }
        if (quantities.size === 0) return null;
        return <div key={key} className="flex flex-wrap gap-1">
          <dt className="text-muted-foreground">{workText(label)}</dt>
          <dd className="tabular-nums">{[...quantities].map(([unit, milli]) => [format.number(milli / 1000), unit].filter(Boolean).join(' ')).join(' · ')}</dd>
        </div>;
      })}
    </dl>
  </div>;
}

function BookingScheduleFields({ minutes, coversAllRemaining }: { minutes: number; coversAllRemaining: boolean }) {
  const t = useTranslations('delivery');
  const timeText = useTranslations('workTimes');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState<{ instant: string; revision: number; applied: boolean } | null>(null);
  const endTime = start && minutes > 0 && coversAllRemaining ? new Date(Date.parse(start) + minutes * 60_000) : null;
  const suggestedEnd = endTime && Number.isFinite(endTime.getTime()) ? endTime.toISOString() : null;
  const estimateApplied = end?.applied === true && end.instant === suggestedEnd;

  return <>
    <div className="form-grid">
      <DateTimeInput name="startsAt" label={t('startsAt')} onInstantChange={setStart} />
      <DateTimeInput key={end?.revision ?? 0} name="endsAt" label={t('endsAt')} initialInstant={end?.instant}
        onInstantChange={() => setEnd((previous) => previous?.applied ? { ...previous, applied: false } : previous)} />
    </div>
    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-border bg-muted/25 px-3 py-2 text-xs">
      <div className="min-w-0 flex-1" role="status">
        {minutes > 0 ? <>
          <p className="font-medium">{t(coversAllRemaining ? 'bookingEstimateDuration' : 'bookingEstimateWhole', { duration: timeText('minutes', { count: minutes }) })}</p>
          <p className="mt-1 text-muted-foreground">{t(!coversAllRemaining ? 'bookingEstimatePartial' : !start ? 'bookingEstimateStart' : 'bookingEstimateTravel')}</p>
        </> : <p className="text-muted-foreground">{t('bookingEstimateUnavailable')}</p>}
        {end?.applied ? <p className={estimateApplied ? 'mt-1 text-muted-foreground' : 'mt-1 font-medium text-warning-foreground'}>{t(estimateApplied ? 'bookingEstimateApplied' : 'bookingEstimateChanged')}</p> : null}
      </div>
      {minutes > 0 && coversAllRemaining ? <Button type="button" size="sm" variant="outline" disabled={!suggestedEnd || estimateApplied}
        onClick={() => { if (suggestedEnd) setEnd((previous) => ({ instant: suggestedEnd, revision: (previous?.revision ?? 0) + 1, applied: true })); }}>
        {t('bookingUseEstimate')}
      </Button> : null}
    </div>
  </>;
}
