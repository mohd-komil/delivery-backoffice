'use client';

import { useTranslations } from 'next-intl';
import { Notice } from '@/shared/ui/feedback';

const messages = { loading: 'actionDraftLoading', saving: 'actionDraftSaving', saved: 'actionDraftSaved', failed: 'actionDraftFailed' } as const;

export function FormDraftStatus({ status }: { status: keyof typeof messages | 'idle' }) {
  const t = useTranslations('crew');
  if (status === 'idle') return null;
  if (status === 'failed') return <Notice>{t(messages[status])}</Notice>;
  return <p className="text-muted" role="status" aria-live="polite">{t(messages[status])}</p>;
}
