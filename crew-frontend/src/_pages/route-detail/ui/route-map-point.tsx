'use client';

import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import type { CrewRoute } from '@/shared/api/route-contracts';
import { formatVisitDate } from '@/shared/lib/visit-display';
import { Icon } from '@/shared/ui/icon';
import type { RouteMapNode } from '../model/map';
import { DemoPointNotice } from './route-point';
import { StopStatus } from './route-stop';

export function RouteMapPointPreview({ selected, route, onClose }: {
  selected: RouteMapNode; route: CrewRoute; onClose: () => void;
}) {
  const t = useTranslations('routes');
  const locale = useLocale();
  return <div className="route-map-preview" aria-live="polite" aria-atomic="true">
    <div className="flex min-w-0 items-start justify-between gap-2">
      <div className="grid min-w-0 gap-1 [overflow-wrap:anywhere]">
        <p className="text-xs font-semibold text-[var(--info-fg)]">{selected.stop ? t('stopNumber', { number: selected.stop.sequence }) : t(selected.kind === 'start' ? 'mapStart' : 'returnDestination')}</p>
        <h3 className="font-semibold">{selected.name}</h3>
        {selected.stop ? <><DemoPointNotice stop={selected.stop} />
          <p>{[selected.stop.address, selected.stop.city].filter(Boolean).join(', ')}</p><StopStatus stop={selected.stop} />
          {selected.stop.eta ? <p className="text-xs text-muted">{t('eta')} · {formatVisitDate(selected.stop.eta, locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}</p> : null}
        </> : null}
        {!selected.point ? <p className="text-xs text-muted">{t('mapPointMissing')}</p> : null}
      </div>
      <button type="button" className="button button-ghost size-11 shrink-0 px-0!" aria-label={t('mapClosePreview')} onClick={onClose}>×</button>
    </div>
    {selected.stop && selected.stop.appointmentId !== route.nextAppointmentId && selected.stop.status !== 'cancelled'
      ? <Link href={`/visits/${selected.stop.appointmentId}`} prefetch={false} className="button button-secondary justify-self-start">{t('stopDetails')}<Icon name="arrowRight" size={16} /></Link> : null}
    {selected.stop && selected.stop.appointmentId !== route.nextAppointmentId ? <p className="text-xs text-muted">{t('mapInspectionHint')}</p> : null}
  </div>;
}
