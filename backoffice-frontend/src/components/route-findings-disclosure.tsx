'use client';

import { useTranslations } from 'next-intl';
import type { RoutePreview } from '@/lib/route-drafts';

type RouteFinding = NonNullable<RoutePreview['feasibility']>['findings'][number];

export function RouteFindingsDisclosure({ findings, stopIds = [] }: {
  findings: readonly RouteFinding[];
  stopIds?: readonly string[];
}) {
  const t = useTranslations('routes');
  const positionsById = new Map(stopIds.map((id, index) => [id, index + 1]));
  const reasons = new Map<string, { message: string; positions: Set<number> }>();
  for (const finding of findings) {
    const key = JSON.stringify([finding.severity, finding.code, finding.message]);
    const reason = reasons.get(key) ?? { message: finding.message, positions: new Set<number>() };
    const position = finding.deliveryId ? positionsById.get(finding.deliveryId) : undefined;
    if (position !== undefined) reason.positions.add(position);
    reasons.set(key, reason);
  }
  if (!reasons.size) return null;

  return <details className="rounded-md border border-warning-foreground/25 bg-warning/30 p-3 text-xs">
    <summary className="cursor-pointer rounded-sm text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">
      {t('mapFindingsSummary', { count: reasons.size })}
    </summary>
    <ul className="mt-2 grid gap-2 text-warning-foreground">
      {Array.from(reasons, ([key, { message, positions }]) => <li key={key} className="break-words">
        <p>{message}</p>
        {positions.size ? <p className="mt-0.5 text-muted-foreground">
          {t('mapFindingStops', { count: positions.size, positions: [...positions].sort((a, b) => a - b).join(', ') })}
        </p> : null}
      </li>)}
    </ul>
  </details>;
}
