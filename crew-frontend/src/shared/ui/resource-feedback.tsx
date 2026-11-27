'use client';

import { useTranslations } from 'next-intl';
import { Button } from './button';
import { Icon } from './icon';

export function RefreshButton({ refreshing, onRefresh }: { refreshing: boolean; onRefresh: () => void }) {
  const t = useTranslations('crew');
  return <Button variant="secondary" aria-label={t('refresh')} aria-disabled={refreshing} onClick={() => { if (!refreshing) onRefresh(); }}>
    <span className={refreshing ? 'spinning-icon' : undefined}><Icon name="refresh" size={16} /></span>
    {t('refresh')}
    <span className="sr-only" role="status">{refreshing ? t('refreshing') : ''}</span>
  </Button>;
}

export function ResourceError({ status, retry, retained = false }: { status: number; retry?: () => void; retained?: boolean }) {
  const t = useTranslations('crew');
  const feedback = useTranslations('resourceFeedback');
  if (status === 401) return null;
  const unavailable = status === 0 || status >= 500;
  const informative = retained || unavailable || status === 429;
  const title = retained ? feedback('refreshTitle') : status === 429 ? feedback('busyTitle')
    : unavailable ? feedback('unavailableTitle') : feedback('errorTitle');
  const description = retained ? feedback('refreshDescription') : status === 429 ? t('rateLimited')
    : unavailable ? feedback('unavailableDescription') : t('loadError');
  return <div role={retained ? 'status' : 'alert'} aria-live={retained ? 'polite' : 'assertive'} aria-atomic="true"
    className={`rounded-xl border p-4 sm:p-5 ${informative
      ? 'border-[var(--info-border)] bg-[var(--info-bg)] text-[var(--info-fg)]'
      : 'border-[var(--danger-border)] bg-[var(--danger-bg)] text-[var(--danger-fg)]'}`}>
    <div className="flex items-start gap-3">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-current/15 bg-card/60" aria-hidden="true">
        <Icon name={retained ? 'refresh' : 'alert'} size={18} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold leading-5">{title}</p>
        <p className="mt-1 text-sm leading-relaxed">{description}</p>
        {retry ? <Button variant="secondary" className="mt-4 min-h-11 w-full sm:w-auto" onClick={retry}>
          <Icon name="refresh" size={16} />{t('retry')}
        </Button> : null}
      </div>
    </div>
  </div>;
}
