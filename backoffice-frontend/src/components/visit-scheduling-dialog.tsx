'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { Appointment, Crew, DeliveryDetail, Skill, TaskTemplate } from '@/lib/contracts';
import { formatDateTime } from '@/lib/time';
import { DateTimeFields, dateTimeField } from './date-time-fields';
import { InitialAssignmentForm } from './initial-assignment-form';
import { ActionForm, Field, Notice, textField } from './ui';
import { Dialog, DialogClose, DialogContent, DialogTitle } from './ui/dialog';
import { Input } from './ui/input';

export type VisitSchedulingAction = 'assign' | 'reschedule' | 'cancel';

const actionTitle = {
  assign: 'assignSnapshots',
  reschedule: 'reschedule',
  cancel: 'cancelThisVisit',
} as const satisfies Record<VisitSchedulingAction, string>;

export function VisitSchedulingDialog({ action, open, detail, appointment, crews, templates, skills, refreshKey, command, closeLabel, cancelExplanation, onClose, onCloseAutoFocus }: {
  action: VisitSchedulingAction;
  open: boolean;
  detail: DeliveryDetail;
  appointment: Appointment;
  crews: Crew[];
  templates: TaskTemplate[];
  skills: Skill[];
  refreshKey: number;
  command: (path: string, body: unknown, method?: string) => Promise<number>;
  closeLabel?: string;
  cancelExplanation?: string;
  onClose: () => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const t = useTranslations('delivery');
  const locale = useLocale();
  const { id, version, sourceReview } = detail.delivery;
  const activeTransportIds = (appointment.transportAllocations ?? []).filter(({ status }) => status === 'active').map(({ id: allocationId }) => allocationId).sort();
  const reservedTransport = activeTransportIds.length > 0;
  const interval = [appointment.id, appointment.status, appointment.startsAt, appointment.endsAt];
  const staffIds = appointment.assignments.flatMap(({ people }) => people.map(({ id: personId }) => personId)).sort();
  const rescheduleScope = JSON.stringify([interval, sourceReview, staffIds, reservedTransport, appointment.customerConfirmation?.confirmedAt ?? null]);
  const cancellationScope = JSON.stringify([interval, staffIds, activeTransportIds, appointment.returnRequestId]);

  async function reschedule(data: FormData) {
    const startsAt = dateTimeField(data, 'startsAt', t);
    const endsAt = dateTimeField(data, 'endsAt', t);
    if (endsAt <= startsAt) throw new Error(t('endAfterStart'));
    const nextVersion = await command(`/appointments/${appointment.id}`, { version, startsAt, endsAt }, 'PATCH');
    onClose();
    return nextVersion;
  }

  async function cancel(data: FormData) {
    const reason = textField(data, 'reason');
    const nextVersion = await command(`/appointments/${appointment.id}/cancel`, { version, reason });
    onClose();
    return nextVersion;
  }

  return <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
    <DialogContent className={action === 'assign' ? 'dialog visit-scheduling-dialog z-[60]' : 'dialog z-[60]'} overlayClassName="z-[55]"
      translate="no" aria-describedby={undefined} onCloseAutoFocus={onCloseAutoFocus}>
      <div className="section-title">
        <DialogTitle asChild><h2 className="text-base font-semibold">{t(actionTitle[action])}</h2></DialogTitle>
        <DialogClose asChild><button type="button" className="icon-button" aria-label={closeLabel ?? t('hideScheduling')}>×</button></DialogClose>
      </div>
      <p className="mb-4 text-xs leading-relaxed text-muted-foreground">
        {t('visitTimeRange', { from: formatDateTime(appointment.startsAt, locale), to: formatDateTime(appointment.endsAt, locale) })}
      </p>
      {action === 'assign' ? <InitialAssignmentForm deliveryId={id} version={version} sourceReview={sourceReview} appointment={appointment} crews={crews} templates={templates} skills={skills} refreshKey={refreshKey} command={command} onAssigned={onClose} /> : null}
      {action === 'reschedule' ? <>
        {reservedTransport ? <Notice>{t('rescheduleTransport')}</Notice> : null}
        <ActionForm dataVersion={version} dataScope={rescheduleScope} submitLabel={t('saveNewTime')} submitDisabled={reservedTransport} onSubmit={reschedule}>
          <DateTimeFields startsAt={appointment.startsAt} endsAt={appointment.endsAt} followLatest />
        </ActionForm>
      </> : null}
      {action === 'cancel' ? <div className="[&_.form-actions_button]:border-destructive [&_.form-actions_button]:text-destructive">
        {cancelExplanation ? <Notice>{cancelExplanation}</Notice> : null}
        <ActionForm dataVersion={version} dataScope={cancellationScope} submitLabel={t('cancelVisit')} secondary onSubmit={cancel}>
          <Field label={t('cancellationReason')}><Input name="reason" required /></Field>
        </ActionForm>
      </div> : null}
    </DialogContent>
  </Dialog>;
}
