'use client';

import { useRef } from 'react';
import { useTranslations } from 'next-intl';
import type { NextInboxResult } from '@/lib/inbox-planning-sequence';
import { Button } from './ui/button';

export type BookingConfirmation = { picking: string; startsAt: string; endsAt: string };
export type BookingNextStatus = NextInboxResult | { kind: 'checking' } | { kind: 'error'; retry: () => void };

const unavailableMessages = {
  end: 'bookingNoFurtherPicking',
  'checked-window': 'bookingNoPickingInCheckedRows',
  'anchor-missing': 'bookingPickingMissingFromInbox',
} as const;

export function BookingSequenceFeedback({ status }: { status: BookingNextStatus }) {
  const t = useTranslations('workspace');
  const delivery = useTranslations('delivery');
  const statusText = useRef<HTMLParagraphElement>(null);
  const message = status.kind === 'checking' ? t('bookingCheckingNext')
    : status.kind === 'found' ? delivery('bookingNextPicking', { picking: status.next.picking })
      : status.kind === 'none' ? t(unavailableMessages[status.reason])
        : t('bookingCouldNotCheckNext');

  return <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
    <p ref={statusText} role="status" tabIndex={-1}
      className={status.kind === 'error' ? 'small text-destructive' : 'small muted break-words'}>
      {status.kind === 'found' ? <strong className="font-medium text-foreground">{message}</strong> : message}
    </p>
    {status.kind === 'error' ? <Button type="button" size="sm" variant="outline" onClick={() => {
      statusText.current?.focus({ preventScroll: true });
      status.retry();
    }}>{t('bookingRetryNext')}</Button> : null}
  </div>;
}
