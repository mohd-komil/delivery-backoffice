import type { DeliveryList } from './contracts';

type InboxDelivery = DeliveryList['items'][number];
export type NextInboxPicking = { id: string; picking: string; page: number };
export type NextInboxResult =
  | { kind: 'found'; next: NextInboxPicking }
  | { kind: 'none'; reason: 'end' | 'checked-window' | 'anchor-missing' };

const maximumDetailChecks = 4;

export function canOpenInboxPlan(delivery: InboxDelivery) {
  return delivery.planning?.status === 'inbox' && !delivery.completedAt && !delivery.sourceReview
    && !delivery.issues.some(({ status }) => status === 'open');
}

/** The previous booking can move the new anchor to the end of the preceding page. */
export async function nextInboxPicking(id: string, pageHint: number, readPage: (page: number) => Promise<DeliveryList>,
  canBook: (id: string) => Promise<boolean>): Promise<NextInboxResult> {
  const preferred = await readPage(pageHint);
  const anchored = preferred.items.some((entry) => entry.id === id) || pageHint === 1 ? preferred : await readPage(pageHint - 1);
  const anchorIndex = anchored.items.findIndex((entry) => entry.id === id);
  if (anchorIndex < 0) return { kind: 'none', reason: 'anchor-missing' };

  // Keep this optional shortcut bounded to nearby work in the current filtered results.
  const checked = new Set([id]);
  let attempts = 0;
  async function nextOnPage(list: DeliveryList, rows: readonly InboxDelivery[]): Promise<NextInboxResult | null> {
    for (const delivery of rows) {
      if (!canOpenInboxPlan(delivery) || checked.has(delivery.id)) continue;
      if (attempts === maximumDetailChecks) return { kind: 'none', reason: 'checked-window' };
      attempts += 1;
      checked.add(delivery.id);
      if (await canBook(delivery.id)) {
        return { kind: 'found', next: { id: delivery.id, picking: delivery.source.pickingName, page: list.page } };
      }
    }
    return null;
  }

  const nearby = await nextOnPage(anchored, anchored.items.slice(anchorIndex + 1));
  if (nearby) return nearby;
  if (anchored.page * anchored.pageSize >= anchored.total) return { kind: 'none', reason: 'end' };
  if (attempts === maximumDetailChecks) return { kind: 'none', reason: 'checked-window' };
  const following = preferred.page === anchored.page + 1 ? preferred : await readPage(anchored.page + 1);
  const further = await nextOnPage(following, following.items);
  return further ?? { kind: 'none', reason: following.page * following.pageSize >= following.total ? 'end' : 'checked-window' };
}
