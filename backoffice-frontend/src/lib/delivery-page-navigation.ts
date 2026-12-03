import { z } from 'zod';
import type { DeliveryFocus, DeliveryTab } from './contracts';

const identity = z.uuid();
const tab = z.enum(['overview', 'visits', 'issues', 'files', 'history']);
const positiveLine = z.string().regex(/^\d{1,16}$/u).transform(Number).pipe(z.number().int().positive());
const detailKeys = ['delivery', 'detailTab', 'appointment', 'issue', 'line', 'result', 'plan', 'nearby'] as const;

export type DeliveryPageLocation = { id: string; tab: DeliveryTab; focus?: DeliveryFocus; openBooking?: boolean; openNearbyWork?: boolean };

/** Route segments only select the screen. Access is still checked by the delivery API. */
export function readDeliveryPage(get: (key: typeof detailKeys[number]) => unknown): DeliveryPageLocation | null {
  const parsedId = identity.safeParse(get('delivery'));
  if (!parsedId.success) return null;
  const section = tab.safeParse(get('detailTab')).data ?? 'overview';
  const appointmentId = identity.safeParse(get('appointment')).data ?? null;
  const issueId = identity.safeParse(get('issue')).data ?? null;
  const sourceLineId = positiveLine.safeParse(get('line')).data ?? null;
  const resultId = identity.safeParse(get('result')).data ?? null;
  const focus = appointmentId || issueId || sourceLineId || resultId ? { appointmentId, issueId, sourceLineId, resultId } : undefined;
  return { id: parsedId.data, tab: section, focus, openBooking: get('plan') === '1',
    ...(section === 'overview' && get('nearby') === '1' ? { openNearbyWork: true } : {}) };
}

export function deliveryPageHref(location: DeliveryPageLocation | null, currentQuery = '') {
  const query = new URLSearchParams(currentQuery);
  for (const key of detailKeys) query.delete(key);
  if (location) {
    query.set('delivery', location.id);
    query.set('detailTab', location.tab);
    if (location.openBooking) query.set('plan', '1');
    if (location.tab === 'overview' && location.openNearbyWork) query.set('nearby', '1');
    if (location.focus?.appointmentId) query.set('appointment', location.focus.appointmentId);
    if (location.focus?.issueId) query.set('issue', location.focus.issueId);
    if (location.focus?.sourceLineId) query.set('line', String(location.focus.sourceLineId));
    if (location.focus?.resultId) query.set('result', location.focus.resultId);
  }
  const search = query.toString();
  return search ? `/?${search}` : '/';
}
