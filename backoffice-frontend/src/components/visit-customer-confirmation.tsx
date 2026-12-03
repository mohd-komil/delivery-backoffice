'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { apiRequest } from '@/lib/api';
import { confirmationEmailSchema, type ConfirmationEmail } from '@/lib/customer-confirmation';
import type { Appointment } from '@/lib/contracts';
import { formatDateTime } from '@/lib/time';
import { visitConfirmationState } from '@/lib/visit-confirmation';
import { DeliveryDetailCard } from './delivery-detail-card';
import { VisitConfirmationBadge } from './visit-confirmation-badge';
import { ActionForm } from './ui';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from './ui/accordion';
import { Button } from './ui/button';
import { Dialog, DialogClose, DialogContent, DialogTitle, DialogTrigger, useDialogState } from './ui/dialog';

export function VisitCustomerConfirmation({ appointment, deliveryId, version, refreshKey, onConfirm, onResend, onConfirmed, compact = false }: {
  appointment: Appointment; deliveryId?: string; version?: number; refreshKey?: number;
  onConfirm?: () => Promise<number>; onResend?: (requestId: string) => Promise<number>; onConfirmed?: () => void;
  compact?: boolean;
}) {
  const t = useTranslations('delivery');
  const emailText = useTranslations('customerConfirmation');
  const locale = useLocale();
  const [email, setEmail] = useState<ConfirmationEmail | null>(null);
  const [mailRevision, setMailRevision] = useState(0);
  const resendAttempt = useRef<{ version: number | undefined; id: string } | null>(null);
  const notifiedConfirmation = useRef<string | null>(null);
  const confirmation = appointment.customerConfirmation;
  const state = confirmation ? 'customerConfirmed' : visitConfirmationState(appointment, appointment.assignments.length > 0);
  const assigned = appointment.assignments.length > 0;

  useEffect(() => {
    if (!deliveryId || !assigned || confirmation || appointment.status !== 'booked') return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight = false;
    let remainingPolls = 60;
    const load = async () => {
      if (controller.signal.aborted || document.visibilityState !== 'visible' || inFlight) return;
      inFlight = true;
      try {
        const value = await apiRequest(`/deliveries/${deliveryId}/appointments/${appointment.id}/confirmation-email`, confirmationEmailSchema, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setEmail(value);
        if (value.state === 'confirmed' && notifiedConfirmation.current !== appointment.id) {
          notifiedConfirmation.current = appointment.id;
          onConfirmed?.();
        }
        if (remainingPolls-- > 0 && (value.state === 'queued' || value.state === 'sent' || (value.state === 'send_failed' && value.nextRetryAt))) timer = setTimeout(() => void load(), 5000);
      } catch {
        if (!controller.signal.aborted) setEmail({ state: 'unavailable', recipient: null, sentAt: null, expiresAt: null, confirmedAt: null, canResend: false, nextRetryAt: null, error: null });
      } finally { inFlight = false; }
    };
    const onVisible = () => { if (timer) clearTimeout(timer); if (document.visibilityState === 'visible') void load(); };
    void load();
    document.addEventListener('visibilitychange', onVisible);
    return () => { controller.abort(); if (timer) clearTimeout(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [appointment.id, appointment.status, assigned, confirmation, deliveryId, mailRevision, onConfirmed, refreshKey, version]);

  if (!state) return null;
  const emailKey = email?.state === 'expired' ? 'emailExpired' : email?.state === 'confirmed' ? 'emailConfirmed' : email?.state === 'unavailable' ? 'emailUnavailable' : email?.state;
  const emailStatus = emailKey ? emailText(emailKey) : emailText('loading');
  const resend = email?.canResend && onResend ? <ActionForm secondary submitLabel={emailText('resend')} onSubmit={async () => {
    const previous = resendAttempt.current;
    const attempt = previous && previous.version === version ? previous : { version, id: crypto.randomUUID() };
    resendAttempt.current = attempt;
    const savedVersion = await onResend(attempt.id);
    resendAttempt.current = null;
    setMailRevision((value) => value + 1);
    return savedVersion;
  }}>{null}</ActionForm> : null;
  const hasEmailDetails = deliveryId && (email?.recipient || email?.sentAt || email?.expiresAt || email?.nextRetryAt || resend);
  const emailDetails = <>
    {email?.recipient ? <p className="small muted break-all">{emailText('recipient', { email: email.recipient })}</p> : null}
    {email?.sentAt ? <p className="small muted">{emailText('sentAt', { date: formatDateTime(email.sentAt, locale) })}</p> : null}
    {email?.expiresAt ? <p className="small muted">{emailText('expiresAt', { date: formatDateTime(email.expiresAt, locale) })}</p> : null}
    {email?.nextRetryAt ? <p className="small muted">{emailText('nextRetryAt', { date: formatDateTime(email.nextRetryAt, locale) })}</p> : null}
    {resend}
  </>;
  const manualForm = onConfirm ? <VisitManualConfirmationForm onConfirm={onConfirm} /> : null;

  return <DeliveryDetailCard title={t('visitCustomerConfirmation')} icon="check" tone={confirmation ? 'success' : 'warning'}>
    <span role="status"><VisitConfirmationBadge state={state} /></span>
    {confirmation ? <p className="small muted mt-2">{'source' in confirmation && confirmation.source === 'email_link'
      ? emailText('emailRecorded', { date: formatDateTime(confirmation.confirmedAt, locale) })
      : t('recordedBy', { name: confirmation.confirmedBy.name, date: formatDateTime(confirmation.confirmedAt, locale) })}</p> : compact ? <>
      {deliveryId ? <p className="mt-2 text-xs text-muted-foreground" role="status">{emailStatus}</p> : null}
      {hasEmailDetails || manualForm ? <Accordion type="multiple" className="mt-3">
        {hasEmailDetails ? <AccordionItem value="email">
          <AccordionTrigger>{emailText('emailTitle')}</AccordionTrigger>
          <AccordionContent forceMount className="space-y-2 data-[state=closed]:hidden">{emailDetails}</AccordionContent>
        </AccordionItem> : null}
        {manualForm ? <AccordionItem value="manual">
          <AccordionTrigger>{emailText('manualTitle')}</AccordionTrigger>
          <AccordionContent forceMount className="data-[state=closed]:hidden">{manualForm}</AccordionContent>
        </AccordionItem> : null}
      </Accordion> : null}
    </> : <>
      {deliveryId ? <section className="mt-4 grid gap-2 rounded-lg border border-border bg-background p-4" aria-label={emailText('emailTitle')}>
        <h4 className="font-medium">{emailText('emailTitle')}</h4>
        <p className="text-sm" role="status">{emailStatus}</p>
        {emailDetails}
      </section> : null}
      {manualForm ? <details className="mt-4 rounded-lg border border-border p-4"><summary className="cursor-pointer text-sm font-medium">{emailText('manualTitle')}</summary>
        {manualForm}
      </details> : null}
    </>}
  </DeliveryDetailCard>;
}

function VisitManualConfirmationForm({ onConfirm, version, descriptionId, disabled = false }: {
  onConfirm: () => Promise<number>;
  version?: number;
  descriptionId?: string;
  disabled?: boolean;
}) {
  const t = useTranslations('delivery');
  const emailText = useTranslations('customerConfirmation');
  return <ActionForm dataVersion={version} disabled={disabled} submitLabel={t('recordCustomerConfirmation')} secondary onSubmit={onConfirm}>
    <p id={descriptionId} className="small muted">{emailText('manualHint')}</p>
  </ActionForm>;
}

export function VisitManualConfirmationDialog({ appointment, version, onConfirm, closeLabel }: {
  appointment: Appointment;
  version: number;
  onConfirm: () => Promise<number>;
  closeLabel: string;
}) {
  const t = useTranslations('delivery');
  const locale = useLocale();
  const descriptionId = useId();
  const [dialog, setDialog, open] = useDialogState<true>();
  const staffed = appointment.assignments.some(({ people }) => people.length > 0);
  const canConfirm = visitConfirmationState(appointment, staffed) === 'awaitingCustomerConfirmation' && !appointment.lineWorkReviewRequired;
  return <Dialog open={open} onOpenChange={(next) => setDialog(next ? true : null)}>
    <DialogTrigger asChild><Button type="button" disabled={!canConfirm}>{t('recordCustomerConfirmation')}</Button></DialogTrigger>
    {dialog ? <DialogContent className="dialog visit-scheduling-dialog z-[60]" overlayClassName="z-[55]" aria-describedby={descriptionId}>
      <div className="section-title">
        <DialogTitle asChild><h2 className="text-base font-semibold">{t('visitCustomerConfirmation')}</h2></DialogTitle>
        <DialogClose asChild><Button type="button" variant="ghost" size="icon" aria-label={closeLabel}>×</Button></DialogClose>
      </div>
      <p className="small muted">{formatDateTime(appointment.startsAt, locale)} → {formatDateTime(appointment.endsAt, locale)}</p>
      <VisitManualConfirmationForm version={version} descriptionId={descriptionId} disabled={!canConfirm} onConfirm={async () => {
        const savedVersion = await onConfirm();
        setDialog(null);
        return savedVersion;
      }} />
    </DialogContent> : null}
  </Dialog>;
}
