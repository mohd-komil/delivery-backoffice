import { BULK_SERVICE_MAX_DELIVERIES } from './bulk-service-contracts';
import { areaBounds } from './delivery-area';
import { InboxDeliveryFilterQuerySchema, selectDeliveryList } from './delivery-list';
import type { DeliveryPoints } from './delivery-points';
import type { DeliveryStore } from './store';

export async function inboxBulkServiceSelection(input: unknown, store: DeliveryStore, points: DeliveryPoints) {
  const query = InboxDeliveryFilterQuerySchema.parse(input);
  const bounds = areaBounds(query);
  return store.readSnapshot(async (manager) => {
    const deliveryIds: string[] = [];
    let total = 0;
    await store.scan(manager, async (batch) => {
      const effectivePoints = bounds ? await points.effectiveFor(batch, manager) : undefined;
      const { filtered } = selectDeliveryList(batch, query, effectivePoints);
      total += filtered.length;
      if (total <= BULK_SERVICE_MAX_DELIVERIES) {
        for (const { delivery } of filtered) deliveryIds.push(delivery.id);
      }
    });
    return { deliveryIds: total <= BULK_SERVICE_MAX_DELIVERIES ? deliveryIds : [], total, limit: BULK_SERVICE_MAX_DELIVERIES };
  });
}
