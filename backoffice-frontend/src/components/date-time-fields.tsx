'use client';

import { Combobox } from './ui/combobox';

import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState } from 'react';
import { bookingLocalValue, bookingTimeOptions, parseBookingInstant } from '@/lib/time';
import { Field, textField } from './ui';
import { DatePicker } from './ui/date-picker';
import type { DeliveryText } from './delivery-detail-presentation';

export function dateTimeField(data: FormData, name: string, t: DeliveryText): string {
  const value = textField(data, name);
  if (!value) throw new Error(t('validRomeTime'));
  return parseBookingInstant(value);
}

export function DateTimeFields({ startsAt, endsAt, startsAtName = 'startsAt', endsAtName = 'endsAt', startsAtLabel, endsAtLabel, followLatest = false }: { startsAt?: string; endsAt?: string; startsAtName?: string; endsAtName?: string; startsAtLabel?: string; endsAtLabel?: string; followLatest?: boolean }) {
  const t = useTranslations('delivery');
  return <div className="form-grid"><DateTimeInput name={startsAtName} label={startsAtLabel ?? t('startsAt')} initialInstant={startsAt} followLatest={followLatest} /><DateTimeInput name={endsAtName} label={endsAtLabel ?? t('endsAt')} initialInstant={endsAt} followLatest={followLatest} /></div>;
}

export function DateTimeInput({ name, label, initialInstant, onInstantChange, followLatest = false }: {
  name: string; label: string; initialInstant?: string; onInstantChange?: (instant: string) => void; followLatest?: boolean;
}) {
  const t = useTranslations('delivery');
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [openedAt] = useState(initialInstant);
  const [draft, setDraft] = useState<{ local: string; chosen: string; initialInstant: string | undefined } | null>(null);
  const savedInstant = draft ? draft.initialInstant : followLatest ? initialInstant : openedAt;
  const local = draft?.local ?? (savedInstant ? bookingLocalValue(savedInstant) : '');
  const chosen = draft?.chosen ?? (savedInstant ? parseBookingInstant(savedInstant) : '');
  const options = bookingTimeOptions(local);
  const selected = options.length === 1 ? options[0]?.value ?? '' : options.find((option) => option.value === chosen)?.value ?? '';
  const invalidMessage = local && options.length === 0 ? t('invalidRomeTime') : '';
  const error = invalidMessage || (options.length > 1 && !selected ? t('repeatedRomeHour') : null);
  const occurrenceLabel = t('occurrenceLabel', { label });
  useEffect(() => { input.current?.setCustomValidity(invalidMessage); }, [invalidMessage]);
  const initialDate = savedInstant ? new Date(savedInstant) : null;
  const step = initialDate?.getUTCMilliseconds() ? '0.001' : initialDate?.getUTCSeconds() ? '1' : '60';
  return <div><Field label={label} hint={t('romeTime')}><DatePicker inputRef={input} label={label} id={inputId} data-booking-field={name} type="datetime-local" required step={step} value={local} aria-invalid={error ? true : undefined} aria-describedby={error ? `${inputId}-error` : undefined} onValueChange={(value) => {
    const choices = bookingTimeOptions(value);
    input.current?.setCustomValidity(value && choices.length === 0 ? t('invalidRomeTime') : '');
    setDraft({ local: value, chosen: '', initialInstant: savedInstant });
    onInstantChange?.(choices.length === 1 ? choices[0]?.value ?? '' : '');
  }} /></Field><input type="hidden" name={name} value={selected} />{options.length > 1 ? <Field label={occurrenceLabel}><Combobox aria-label={occurrenceLabel} required value={selected} onChange={(event) => {
    setDraft({ local, chosen: event.target.value, initialInstant: savedInstant });
    onInstantChange?.(event.target.value);
  }}><option value="">{t('chooseOccurrence')}</option>{options.map((option, index) => <option key={option.value} value={option.value}>{t(index === 0 ? 'firstOccurrence' : 'secondOccurrence', { offset: option.offset })}</option>)}</Combobox></Field> : null}{error ? <p id={`${inputId}-error`} className="small text-destructive" role="status">{error}</p> : null}</div>;
}
