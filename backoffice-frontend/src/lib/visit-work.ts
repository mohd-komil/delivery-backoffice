import type { AppointmentPlanning, Delivery, LineService, WorkLine, WorkScope } from './contracts';
import { sourceLineOrder } from './source';

export function visitWorkReviewReason(scope: WorkScope | undefined, planning: AppointmentPlanning | undefined): AppointmentPlanning['reviewReason'] {
  return planning?.reviewReason ?? (scope ? null : 'missing_scope');
}

export const workOperations = [
  { key: 'deliveryMilli', label: 'delivery', total: 'totalDeliveryMilli', done: 'deliveredMilli', remaining: 'remainingDeliveryMilli', reserved: 'reservedDeliveryMilli', available: 'availableDeliveryMilli' },
  { key: 'installationMilli', label: 'installation', total: 'totalInstallationMilli', done: 'installedMilli', remaining: 'remainingInstallationMilli', reserved: 'reservedInstallationMilli', available: 'availableInstallationMilli' },
  { key: 'collectionMilli', label: 'collection', total: 'totalCollectionMilli', done: 'collectedMilli', remaining: 'remainingCollectionMilli', reserved: 'reservedCollectionMilli', available: 'availableCollectionMilli' },
] as const;
export type WorkOperation = (typeof workOperations)[number];
export type WorkDraft = { sourceLineId: number; deliveryMilli: string; installationMilli: string; collectionMilli: string; customerStockConfirmed: boolean };

export type WorkCommandAttempt<Payload extends object> = { payload: Payload; fingerprint: string; requestId: string };

export function workCommandAttempt<Payload extends object>(payload: Payload, previous: WorkCommandAttempt<Payload> | null): WorkCommandAttempt<Payload> {
  const fingerprint = JSON.stringify(payload);
  return previous?.fingerprint === fingerprint ? previous : { payload, fingerprint, requestId: crypto.randomUUID() };
}

export function workCapacity(line: LineService, operation: WorkOperation, scope?: WorkScope): number {
  if (!scope) return line[operation.available];
  const own = scope.lines.find((entry) => entry.sourceLineId === line.sourceLineId)?.[operation.key] ?? 0;
  // Release only this visit's reservation; availability may already be clamped after a source reduction.
  return Math.max(0, line[operation.remaining] - Math.max(0, line[operation.reserved] - own));
}

export function workLineBlocked(line: LineService, editing: boolean): boolean {
  return line.service === null || line.planningBlockedReason === 'source_review' || line.planningBlockedReason === 'damage_hold' || line.planningBlockedReason === 'prior_work_review' || (!editing && line.planningBlockedReason !== null);
}

export function workFormData(source: Delivery['source'], lines: readonly LineService[] | undefined, scope?: WorkScope) {
  const items = new Map(source.items.map((item) => [item.sourceLineId, item]));
  return lines?.slice().sort((left, right) => left.sourceLineId - right.sourceLineId).map((line) => {
    const item = items.get(line.sourceLineId);
    return {
      id: line.sourceLineId,
      item: item && [item.productId, item.name, item.saleOrderId, item.saleOrderLineId, sourceLineOrder(source, item), item.uom, item.uomId],
      service: line.service,
      blockedReason: line.planningBlockedReason,
      capacity: workOperations.map((operation) => workCapacity(line, operation, scope)),
    };
  });
}

export function initialWorkDrafts(lines: readonly LineService[], scope?: WorkScope, editing = false, reconcile = false): WorkDraft[] {
  return lines.map((line) => {
    const existing = scope?.lines.find((entry) => entry.sourceLineId === line.sourceLineId);
    const blocked = workLineBlocked(line, editing);
    function initialQuantity(operation: WorkOperation) {
      if (blocked) return '0';
      const saved = existing?.[operation.key] ?? (editing && scope ? 0 : line[operation.available]);
      const quantity = reconcile ? Math.min(saved, workCapacity(line, operation, scope)) : saved;
      return String(quantity / 1000);
    }
    return { sourceLineId: line.sourceLineId, deliveryMilli: initialQuantity(workOperations[0]), installationMilli: initialQuantity(workOperations[1]),
      collectionMilli: initialQuantity(workOperations[2]), customerStockConfirmed: existing?.service === line.service && existing?.customerStockConfirmed === true };
  });
}

export function rebaseWorkDrafts(drafts: readonly WorkDraft[], previousDefaults: readonly WorkDraft[], nextDefaults: readonly WorkDraft[]): WorkDraft[] {
  const current = new Map(drafts.map((draft) => [draft.sourceLineId, draft]));
  const previous = new Map(previousDefaults.map((draft) => [draft.sourceLineId, draft]));
  const updated = nextDefaults.map((next) => {
    const draft = current.get(next.sourceLineId);
    const before = previous.get(next.sourceLineId);
    current.delete(next.sourceLineId);
    if (!draft) return next;
    return {
      sourceLineId: next.sourceLineId,
      deliveryMilli: draft.deliveryMilli === before?.deliveryMilli ? next.deliveryMilli : draft.deliveryMilli,
      installationMilli: draft.installationMilli === before?.installationMilli ? next.installationMilli : draft.installationMilli,
      collectionMilli: draft.collectionMilli === before?.collectionMilli ? next.collectionMilli : draft.collectionMilli,
      customerStockConfirmed: draft.customerStockConfirmed === before?.customerStockConfirmed ? next.customerStockConfirmed : draft.customerStockConfirmed,
    };
  });
  const removed = Array.from(current.values()).filter((draft) => {
    const before = previous.get(draft.sourceLineId);
    return workOperations.some((operation) => draft[operation.key] !== before?.[operation.key]);
  });
  return [...updated, ...removed];
}

export function quantityMilli(value: string): number | null {
  if (value.trim() === '') return 0;
  if (!/^\d+(?:\.\d{0,3})?$/u.test(value)) return null;
  const milli = Math.round(Number(value) * 1000);
  return Number.isSafeInteger(milli) && milli >= 0 ? milli : null;
}

export type WorkValidation = { lines: WorkLine[]; error: null | 'noneSelected' | 'invalidQuantity' | 'exceedsAvailable' | 'stockRequired' };
export function validateWorkDrafts(drafts: readonly WorkDraft[], available: readonly LineService[], scope?: WorkScope, editing = false): WorkValidation {
  const selected: WorkLine[] = [];
  for (const draft of drafts) {
    const deliveryMilli = quantityMilli(draft.deliveryMilli);
    const installationMilli = quantityMilli(draft.installationMilli);
    const collectionMilli = quantityMilli(draft.collectionMilli);
    if (deliveryMilli === null || installationMilli === null || collectionMilli === null) return { lines: [], error: 'invalidQuantity' };
    if (deliveryMilli + installationMilli + collectionMilli === 0) continue;
    const line = available.find((candidate) => candidate.sourceLineId === draft.sourceLineId);
    if (!line || workLineBlocked(line, editing)) return { lines: [], error: 'exceedsAvailable' };
    const work = { sourceLineId: draft.sourceLineId, deliveryMilli, installationMilli, collectionMilli };
    if (workOperations.some((operation) => work[operation.key] > workCapacity(line, operation, scope))) return { lines: [], error: 'exceedsAvailable' };
    if (line.service === 'installation_only' && installationMilli > 0 && !draft.customerStockConfirmed) return { lines: [], error: 'stockRequired' };
    selected.push({ ...work, ...(line.service === 'installation_only' && installationMilli > 0 ? { customerStockConfirmed: true } : {}) });
  }
  return { lines: selected, error: selected.length === 0 ? 'noneSelected' : null };
}
