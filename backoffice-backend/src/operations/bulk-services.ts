import { createHash } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import { z } from 'zod';
import { rows } from '../database/database';
import { IdSchema, type Delivery, type OperatorActor, type ServiceType } from '../domain/model';
import { changeServicePlan, DomainError, lineServiceStatuses } from '../domain/rules';
import { sourcePlanningBlocked } from '../domain/source-import';
import { BULK_SERVICE_MAX_LINES, BulkServiceApplyInput, BulkServiceApplyResult, BulkServicePreviewInput, type BulkServicePreviewItem } from './bulk-service-contracts';
import type { DeliveryStore } from './store';

const BATCH_SIZE = 25;
const MAX_PREVIEW_BYTES = 4 * 1024 * 1024;
const BULK_AUDIT_ACTION = 'services.bulk_updated';
const AuditReceipt = z.object({ actorId: IdSchema, action: z.string(), details: z.unknown() });
const ReceiptDetails = BulkServiceApplyResult.extend({ fingerprint: z.string(), service: BulkServiceApplyInput.shape.service });

type LineStatus = ReturnType<typeof lineServiceStatuses>[number];
type PreviewLine = BulkServicePreviewItem['lines'][number];

function prepareServiceChange(delivery: Delivery, service: ServiceType): { item: BulkServicePreviewItem; candidate: Delivery | null } {
  const { source } = delivery;
  const current = lineServiceStatuses(delivery);
  const sourceLines = new Map(source.items.map((line) => [line.sourceLineId, line]));
  const orderNames = new Map(source.salesOrders?.map(({ id, name }) => [id, name]));
  const item = { id: delivery.id, version: delivery.version, pickingName: source.pickingName };

  function showLine(line: LineStatus, nextService: PreviewLine['nextService'], reason: PreviewLine['reason']): PreviewLine {
    const sourceLine = sourceLines.get(line.sourceLineId);
    if (!sourceLine) throw new Error('Service status refers to an unknown source line');
    const orderId = sourceLine.saleOrderId ?? source.saleOrderId;
    return { sourceLineId: line.sourceLineId, productName: sourceLine.name,
      orderName: orderId === source.saleOrderId ? source.saleOrderName : orderNames.get(orderId) ?? null,
      currentService: line.service, nextService, change: line.service === nextService ? 'kept' : 'will_change', reason };
  }

  const blocked = (reason: NonNullable<BulkServicePreviewItem['reason']>, workProtected: ReadonlySet<number> = new Set()) => ({
    item: { ...item, status: 'blocked' as const, reason,
      lines: current.map((line) => showLine(line, line.service, workProtected.has(line.sourceLineId) ? 'work_protected' : 'delivery_blocked')) },
    candidate: null,
  });
  if (delivery.completedAt !== null) return blocked('closed');
  if (delivery.sourceReview || sourcePlanningBlocked(delivery)) return blocked('source_review');

  // The single-delivery editor can recover an unknown service on a legacy line. Bulk updates
  // require explicit review instead, because no known service can be carried into an override.
  const legacyActive = delivery.appointments.some((visit) => (visit.status === 'booked' || visit.status === 'in_progress') && !visit.workScope);
  if (legacyActive) return blocked('protected', new Set(current.map(({ sourceLineId }) => sourceLineId)));
  const recordedLines = new Set(delivery.appointments.flatMap((visit) => visit.results.flatMap((result) => [
    ...result.quantities.map(({ sourceLineId }) => sourceLineId),
    ...(result.workScopeSnapshot?.lines.map(({ sourceLineId }) => sourceLineId) ?? []),
  ])));
  const unknownProtected = new Set(current.filter((line) => line.service === null && (line.locked || recordedLines.has(line.sourceLineId)))
    .map(({ sourceLineId }) => sourceLineId));
  if (unknownProtected.size !== 0) return blocked('protected', unknownProtected);

  let candidate: Delivery;
  try {
    candidate = changeServicePlan(delivery, { defaultService: service });
  } catch (error: unknown) {
    if (error instanceof DomainError && error.code === 'SERVICE_CONFLICTS_WITH_WORK') return blocked('protected');
    throw error;
  }
  const updated = new Map(lineServiceStatuses(candidate).map((line) => [line.sourceLineId, line.service]));
  const lines = current.map((line) => {
    const next = updated.get(line.sourceLineId) ?? null;
    const reason = next !== line.service ? null : !line.inherited ? 'override' : line.requiredQuantitiesCustomized ? 'configured_quantities'
      : line.locked ? 'work_protected' : 'same_service';
    return showLine(line, next, reason);
  });
  if (lines.some((line) => line.change === 'will_change')) return { item: { ...item, status: 'eligible', reason: null, lines }, candidate };
  if (lines.some((line) => line.currentService !== service)) return { item: { ...item, status: 'blocked', reason: 'protected', lines }, candidate: null };
  return { item: { ...item, status: 'unchanged', reason: 'no_changes', lines }, candidate: null };
}

function limitLines(total: number, addition: number) {
  const next = total + addition;
  if (next > BULK_SERVICE_MAX_LINES) throw new DomainError('BULK_SERVICE_SELECTION_TOO_LARGE', 'Select fewer deliveries to change services in bulk', 400);
  return next;
}

export function bulkServicePreview(input: unknown, store: DeliveryStore) {
  const { service, deliveryIds } = BulkServicePreviewInput.parse(input);
  return store.readSnapshot(async (manager) => {
    const items: BulkServicePreviewItem[] = [];
    let lineCount = 0;
    let bytes = 0;
    for (let offset = 0; offset < deliveryIds.length; offset += BATCH_SIZE) {
      const ids = deliveryIds.slice(offset, offset + BATCH_SIZE);
      const deliveries = new Map((await store.getMany(ids, manager)).map((delivery) => [delivery.id, delivery]));
      for (const id of ids) {
        const delivery = deliveries.get(id);
        lineCount = limitLines(lineCount, delivery?.source.items.length ?? 0);
        const item: BulkServicePreviewItem = delivery ? prepareServiceChange(delivery, service).item :
          { id, version: null, pickingName: null, status: 'blocked', reason: 'not_found', lines: [] };
        bytes += Buffer.byteLength(JSON.stringify(item));
        if (bytes > MAX_PREVIEW_BYTES) throw new DomainError('BULK_SERVICE_SELECTION_TOO_LARGE', 'Select fewer deliveries to preview bulk service changes', 400);
        items.push(item);
      }
    }
    return { service, items };
  });
}

export function bulkServiceApply(input: unknown, principal: OperatorActor, store: DeliveryStore) {
  const { service, requestId, deliveries } = BulkServiceApplyInput.parse(input);
  const ordered = deliveries.sort((first, second) => first.id.localeCompare(second.id));
  const updatedIds = ordered.map(({ id }) => id);
  const fingerprint = createHash('sha256').update(JSON.stringify({ service, deliveries: ordered })).digest('hex');
  return store.writeSchedule(async (manager) => {
    // The audit primary key binds one whole batch, even when a reused request ID targets disjoint deliveries.
    const [existing] = await rows(manager, AuditReceipt, 'SELECT actor_id AS "actorId", action, details FROM audit WHERE id=$1', [requestId]);
    if (existing) {
      const receipt = ReceiptDetails.safeParse(existing.details);
      if (existing.actorId !== principal.id || existing.action !== BULK_AUDIT_ACTION || !receipt.success || receipt.data.fingerprint !== fingerprint) {
        throw new ConflictException('Request ID reused with different input or operator');
      }
      return { updatedIds: receipt.data.updatedIds };
    }

    let lineCount = 0;
    for (let offset = 0; offset < ordered.length; offset += BATCH_SIZE) {
      const batch = ordered.slice(offset, offset + BATCH_SIZE);
      const current = new Map((await store.getMany(batch.map(({ id }) => id), manager, true)).map((delivery) => [delivery.id, delivery]));
      for (const selected of batch) {
        const delivery = current.get(selected.id);
        if (!delivery || delivery.version !== selected.version) throw new ConflictException('A selected delivery changed. Preview the batch again.');
        lineCount = limitLines(lineCount, delivery.source.items.length);
        const { candidate } = prepareServiceChange(delivery, service);
        if (!candidate) throw new ConflictException('A selected delivery is no longer eligible. Preview the batch again.');
        candidate.version = delivery.version + 1;
        await store.save(manager, candidate, delivery);
        await store.audit(manager, principal, 'services.updated', { defaultService: service, affectedVisits: [],
          version: candidate.version, bulkRequestId: requestId }, candidate.id);
      }
    }
    await store.audit(manager, principal, BULK_AUDIT_ACTION, { fingerprint, service, updatedIds }, null, requestId);
    return { updatedIds };
  });
}
