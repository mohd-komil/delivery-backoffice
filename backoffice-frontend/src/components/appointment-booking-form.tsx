'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useId, useRef, useState } from 'react';
import { motion } from 'motion/react';
import type { Appointment, Delivery, LineService, WorkLine } from '@/lib/contracts';
import { formatDateTime } from '@/lib/time';
import { initialWorkDrafts, rebaseWorkDrafts, validateWorkDrafts, workCommandAttempt, workFormData, type WorkCommandAttempt } from '@/lib/visit-work';
import { DateTimeFields, dateTimeField } from './date-time-fields';
import { ActionForm, Field, Notice, textField } from './ui';
import { DeliveryDetailCard } from './delivery-detail-card';
import { Button } from './ui/button';
import { Combobox } from './ui/combobox';
import { Dialog, DialogClose, DialogContent, DialogTitle, DialogTrigger, useDialogState } from './ui/dialog';
import { WorkScopeFields } from './visit-work';

type AppointmentBookingProps = {
  delivery: Delivery;
  lineServices: LineService[] | undefined;
  command: (path: string, body: unknown) => Promise<number>;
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

export function AppointmentBookingForm(props: AppointmentBookingProps) {
  const t = useTranslations('delivery');

  return <DeliveryDetailCard title={t('bookHeading')} icon="calendar" className="appointment-booking">
    <AppointmentBookingFields {...props} />
  </DeliveryDetailCard>;
}

export function AppointmentBookingDialog({ triggerLabel, closeLabel, primary = false, ...props }: AppointmentBookingProps & {
  triggerLabel?: string;
  closeLabel?: string;
  primary?: boolean;
}) {
  const t = useTranslations('delivery');
  const [booking, setBooking, open] = useDialogState<true>();
  const blocked = props.delivery.sourceReview || props.delivery.completedAt !== null;
  const blockedDescription = useId();

  return <div className="min-w-0">
    <Dialog open={open} onOpenChange={(next) => setBooking(next ? true : null)}>
      <DialogTrigger asChild>
        <Button type="button" variant={primary ? 'default' : 'outline'} className="max-w-full whitespace-normal"
          disabled={blocked} aria-describedby={blocked ? blockedDescription : undefined}>
          {triggerLabel ?? t('book')}
        </Button>
      </DialogTrigger>
      {booking ? <DialogContent className="dialog visit-scheduling-dialog appointment-booking z-[60]" overlayClassName="z-[55]" translate="no" aria-describedby={undefined}>
        <div className="section-title">
          <DialogTitle asChild><h2 className="text-base font-semibold">{t('bookHeading')}</h2></DialogTitle>
          <DialogClose asChild><button type="button" className="icon-button" aria-label={closeLabel ?? t('closeDetails')}>×</button></DialogClose>
        </div>
        <AppointmentBookingFields {...props} onBooked={() => setBooking(null)} />
      </DialogContent> : null}
    </Dialog>
    {blocked ? <p id={blockedDescription} className="mt-2 text-xs leading-relaxed text-muted-foreground">{t('bookBlocked')}</p> : null}
  </div>;
}

function AppointmentBookingFields({ delivery, lineServices, command, onBooked }: AppointmentBookingProps & { onBooked?: () => void }) {
  const t = useTranslations('delivery');
  const workText = useTranslations('workPlan');
  const locale = useLocale();
  const purposeName = useId();
  const attempt = useRef<{ request: WorkCommandAttempt<BookingPayload>; existingIds: Set<string> } | null>(null);
  const [purpose, setPurpose] = useState<'regular' | 'return'>('regular');
  const [returnId, setReturnId] = useState('');
  const [defaults, setDefaults] = useState(() => initialWorkDrafts(lineServices ?? []));
  const [workDrafts, setWorkDrafts] = useState(defaults);
  const requests = delivery.returnRequests.filter((request) => request.status === 'requested');
  const selectedRequest = requests.find((request) => request.id === returnId);
  const origin = selectedRequest ? delivery.appointments.find((visit) => visit.id === selectedRequest.originAppointmentId) : undefined;

  const blocked = delivery.sourceReview || delivery.completedAt !== null;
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
      <ActionForm dataVersion={delivery.version} dataScope={scope} onRebaseDraft={rebase} submitLabel={t('book')} submitDisabled={!lineServices || blocked} onSubmit={async (data) => {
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
        const work = validateWorkDrafts(workDrafts, lineServices ?? []);
        if (work.error) throw new Error(workText(work.error));
        const payload: BookingPayload = { version: delivery.version, startsAt, endsAt, workLines: work.lines, ...(returnRequestId ? { returnRequestId } : {}) };
        const request = workCommandAttempt(payload, previous?.request ?? null);
        if (request !== previous?.request) attempt.current = { request, existingIds: new Set(delivery.appointments.map(({ id }) => id)) };
        const savedVersion = await command('/appointments', { ...payload, requestId: request.requestId });
        attempt.current = null;
        setPurpose('regular');
        setReturnId('');
        setWorkDrafts((drafts) => drafts.map((draft) => ({ ...draft, deliveryMilli: '0', installationMilli: '0', collectionMilli: '0', customerStockConfirmed: false })));
        onBooked?.();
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
          <DateTimeFields />
        </fieldset>
        <p className="small muted">{t('bookingNextStep')}</p>
      </ActionForm>
  </>;
}
