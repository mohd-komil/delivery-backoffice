'use client';

import { useTranslations } from 'next-intl';

export function DemoPointLabel({ label, showHelp = false }: { label?: string | null; showHelp?: boolean }) {
  const t = useTranslations('entranceReview');
  return label ? <span className="grid min-w-0 gap-1 text-xs text-warning-foreground [overflow-wrap:anywhere]" data-demo-point>
    <strong className="font-medium">{label}</strong>{showHelp ? <span>{t('demoHelp')}</span> : null}
  </span> : null;
}
