'use client';

import { useTranslations } from 'next-intl';
import type { RouteStop } from '@/shared/api/route-contracts';
import { Icon } from '@/shared/ui/icon';
import { routeStopDemoLabel } from '../model/point-provenance';

export function DemoPointNotice({ stop }: { stop: RouteStop }) {
  const t = useTranslations('routes');
  const label = routeStopDemoLabel(stop, t('demoPoint'));
  if (!label) return null;
  return <div className="grid gap-1 rounded-lg bg-[var(--warning-bg)] px-3 py-2 text-xs text-[var(--warning-fg)] [overflow-wrap:anywhere]">
    <p className="flex items-start gap-1.5 font-semibold"><Icon name="pin" size={15} />{label}</p>
    <p>{t('demoPointHint')}</p>
  </div>;
}
