import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { z } from 'zod';
import { config } from '../config';
import { rows } from '../database/database';
import { DeliverySchema, DocumentProvenanceSchema, IdSchema, MAX_CURRENT_DOCUMENTS, type Delivery, type OperatorActor } from '../domain/model';
import { sourceHash, sourcePlanningBlocked } from '../domain/source-import';
import { Files } from '../evidence/files';
import { currentDocumentCount } from '../evidence/file-record';
import { DeliveryStore } from '../operations/store';
import { CdnDocuments, type ImportedDocumentBytes } from './cdn-documents';
import { instructionFilename, instructionKey, type SourceInstruction } from './odoo-instructions';
import { OdooSource } from './source';

export const IMPORT_DOCUMENT_MAX_DOWNLOADS = 20;
export const IMPORT_DOCUMENT_MAX_BYTES = 60 * 1024 * 1024;
export const IMPORT_DOCUMENT_BUDGET_MS = 30_000;
export const IMPORT_DOCUMENT_METADATA_BUDGET_MS = 30_000;
const MAX_CANDIDATES = 10_000;
const MAX_ATTEMPTS = 100;
const DOCUMENT_IMPORT_LOCK = 7041003;
const importDocumentOptions = Symbol('ImportDocumentOptions');
type ImportDocumentOptions = { snapshot?: OdooSource['snapshot']; now?: () => number };
export type DocumentImportBatch = {
  deliveryId: string; sourceInstance: string; sourceId: number; acceptedSourceHash: string;
  documents: SourceInstruction[];
};
export type ImportDocumentsSummary = {
  deliveries: number; candidates: number; imported: number; unchanged: number; locallyManaged: number;
  withdrawn: number; failed: number; deferred: number; downloaded: number; bytes: number;
  capacityDeferred: number;
  metadataChecked: number; metadataDeferred: number; metadataFailed: number;
  metadataCursor: { sourceInstance: string; sourceId: number } | null;
  stopReason: 'complete' | 'not_supported' | 'batch_limit' | 'time_budget' | 'metadata_budget' | 'source_unavailable' | 'in_progress';
};
const BindingSchema = z.object({
  currentFileId: IdSchema.nullable(), locallyManaged: z.boolean(), withdrawn: z.boolean(),
  fingerprint: z.string(), updatedAt: z.string(),
});
type Binding = z.infer<typeof BindingSchema>;
type Reservation = Pick<Binding, 'currentFileId' | 'fingerprint' | 'withdrawn'>;
const BindingColumns = `current_file_id AS "currentFileId",locally_managed AS "locallyManaged",withdrawn,
  source_fingerprint AS fingerprint,updated_at::text AS "updatedAt"`;
const BindingWhere = 'delivery_id=$1 AND source_line_id=$2 AND source_configuration_id=$3 AND source_attachment_id=$4';
function bindingParameters(batch: DocumentImportBatch, document: SourceInstruction): unknown[] {
  return [batch.deliveryId, document.sourceLineId, document.configurationId, document.attachmentId];
}
function activeDelivery(delivery: Delivery): boolean {
  return !delivery.completedAt && !delivery.sourceReview && !sourcePlanningBlocked(delivery);
}
function emptySummary(): ImportDocumentsSummary {
  return { deliveries: 0, candidates: 0, imported: 0, unchanged: 0, locallyManaged: 0,
    withdrawn: 0, failed: 0, deferred: 0, downloaded: 0, bytes: 0, capacityDeferred: 0,
    metadataChecked: 0, metadataDeferred: 0, metadataFailed: 0, metadataCursor: null, stopReason: 'complete' };
}
export function importDocumentsDescription(result: ImportDocumentsSummary): string {
  return `Assembly documents: ${result.imported} imported; ${result.unchanged} unchanged; ${result.locallyManaged} locally managed; `
    + `${result.withdrawn} withdrawn; ${result.failed} failed; ${result.deferred} deferred; `
    + `${result.capacityDeferred} deferred at document capacity; ${result.metadataDeferred} source records deferred; ${result.metadataFailed} source records failed. ${result.stopReason}.`;
}

/** Independent post-source phase: no CDN calls or private-file writes inside the source snapshot. */
@Injectable()
export class ImportDocuments {
  constructor(@Inject(DeliveryStore) private readonly store: DeliveryStore, @Inject(Files) private readonly files: Files,
    @Inject(CdnDocuments) private readonly cdn: Pick<CdnDocuments, 'download'>,
    @Optional() @Inject(importDocumentOptions) private readonly options?: ImportDocumentOptions) {}

  async run(sourceInstance: string, actor: OperatorActor, runId?: string): Promise<ImportDocumentsSummary> {
    if (config().ODOO_SOURCE_MODE === 'mock' && !this.options?.snapshot) return { ...emptySummary(), stopReason: 'not_supported' };
    const lock = this.store.db.source.createQueryRunner();
    let locked = false;
    try {
      await lock.connect();
      const [result] = await rows(lock.manager, z.object({ locked: z.boolean() }), 'SELECT pg_try_advisory_lock($1) AS locked', [DOCUMENT_IMPORT_LOCK]);
      locked = result?.locked === true;
      if (!locked) return { ...emptySummary(), stopReason: 'in_progress' };
      // A dedicated session lock orders metadata snapshots; it is never a database transaction or the source import lock.
      const summary = await this.importCurrent(sourceInstance, actor);
      // Persist the continuation before releasing the session lock, so a concurrent phase cannot observe an older cursor.
      await this.store.db.source.transaction((manager) => this.store.audit(manager, actor, 'import.documents', { runId: runId ?? null, summary }));
      return summary;
    } finally {
      if (locked) await lock.query('SELECT pg_advisory_unlock($1)', [DOCUMENT_IMPORT_LOCK]);
      await lock.release();
    }
  }

  private async importCurrent(sourceInstance: string, actor: OperatorActor): Promise<ImportDocumentsSummary> {
    const local = await rows(this.store.db.source.manager, z.object({ data: DeliverySchema }),
      'SELECT data FROM delivery WHERE source_instance=$1 ORDER BY source_id,id LIMIT 5001', [sourceInstance]);
    if (local.length > 5000) throw new Error('Assembly document scan exceeds the delivery limit');
    const accepted = local.map(({ data }) => data).filter(activeDelivery);
    const [previous] = await rows(this.store.db.source.manager, z.object({ sourceId: z.number().int().positive() }),
      `SELECT (details->'summary'->'metadataCursor'->>'sourceId')::int AS "sourceId" FROM audit
        WHERE action='import.documents' AND details->'summary'->'metadataCursor'->>'sourceInstance'=$1
        ORDER BY at DESC,id DESC LIMIT 1`, [sourceInstance]);
    const cursor = previous?.sourceId ?? 0;
    const bound = await rows(this.store.db.source.manager, z.object({ sourceId: z.number().int().positive() }),
      `SELECT DISTINCT d.source_id AS "sourceId" FROM source_document_binding binding JOIN delivery d ON d.id=binding.delivery_id
        WHERE d.source_instance=$1 ORDER BY d.source_id`, [sourceInstance]);
    const boundIds = new Set(bound.map(({ sourceId }) => sourceId));
    let relevant = accepted;
    const now = this.options?.now ?? Date.now;
    const deadline = now() + IMPORT_DOCUMENT_METADATA_BUDGET_MS;
    const batches: DocumentImportBatch[] = [];
    let metadataChecked = 0;
    let metadataFailed = 0;
    let lastSourceId = cursor;
    let supported = false;
    let metadataStopped: 'complete' | 'metadata_budget' | 'source_unavailable' = 'complete';
    if (accepted.length) {
      try {
        const snapshot: OdooSource['snapshot'] = this.options?.snapshot ?? ((read) => new OdooSource().snapshot(read));
        await snapshot(async (source) => {
          await source.limitStatementTime(Math.max(1, Math.min(15000, Math.floor((deadline - now()) / 2))));
          const discovery = await source.assemblyInstructionPickingIds(accepted.map((delivery) => delivery.source.pickingId));
          supported = discovery.supported;
          if (!supported) { relevant = []; return; }
          const candidateIds = new Set(discovery.pickingIds);
          // Previously bound Pickings remain in scope even when all source attachments disappear.
          relevant = accepted.filter((delivery) => candidateIds.has(delivery.source.pickingId) || boundIds.has(delivery.source.pickingId));
          const ordered = [...relevant.filter((delivery) => delivery.source.pickingId > cursor),
            ...relevant.filter((delivery) => delivery.source.pickingId <= cursor)];
          let candidates = 0;
          for (const delivery of ordered) {
            const remaining = deadline - now();
            if (remaining < 100) { metadataStopped = 'metadata_budget'; break; }
            // A complete Picking uses at most ten bounded statements, including optional address/clock/source-shape reads.
            await source.limitStatementTime(Math.max(1, Math.min(15000, Math.floor(remaining / 10))));
            try {
              const read = await source.readPicking(delivery.source.pickingId);
              const acceptedSourceHash = sourceHash(delivery.source);
              if (read.source && read.evidence.readComplete && sourceHash(read.source) === acceptedSourceHash) {
                const instructions = await source.assemblyInstructions(delivery.source.pickingId);
                if (instructions.supported) {
                  supported = true;
                  candidates += instructions.documents.length;
                  if (candidates > MAX_CANDIDATES) { metadataStopped = 'metadata_budget'; break; }
                  batches.push({ deliveryId: delivery.id, sourceInstance, sourceId: delivery.source.pickingId,
                    acceptedSourceHash, documents: instructions.documents });
                }
              }
            } catch (error: unknown) {
              // Validation failures leave the read-only transaction usable; SQL/connection errors abort it.
              if (!(error instanceof z.ZodError)) throw error;
              metadataFailed++;
            }
            metadataChecked++;
            lastSourceId = delivery.source.pickingId;
          }
        });
      } catch (error: unknown) {
        const statementBudgetExpired = error instanceof Error && 'code' in error && error.code === '57014';
        if (!statementBudgetExpired) metadataFailed++;
        metadataStopped = now() >= deadline || statementBudgetExpired ? 'metadata_budget' : 'source_unavailable';
      }
    }
    // Complete observations remain valid after a read-only rollback. Unfinished Pickings never enter reconciliation/withdrawal.
    const result = supported ? await this.reconcile(batches, actor) : emptySummary();
    result.metadataChecked = metadataChecked;
    result.metadataDeferred = relevant.length - metadataChecked;
    result.metadataFailed = metadataFailed;
    result.metadataCursor = lastSourceId > 0 ? { sourceInstance, sourceId: lastSourceId } : null;
    if (metadataStopped !== 'complete') result.stopReason = metadataStopped;
    else if (!supported && accepted.length) result.stopReason = 'not_supported';
    return result;
  }

  /** Internal typed seam also used by isolated synthetic-source integration tests. */
  async reconcile(batches: readonly DocumentImportBatch[], actor: OperatorActor): Promise<ImportDocumentsSummary> {
    const result = emptySummary();
    result.deliveries = batches.length;
    result.candidates = batches.reduce((total, batch) => total + batch.documents.length, 0);
    if (result.candidates > MAX_CANDIDATES) throw new Error('Assembly document metadata exceeds the bounded scan limit');
    // Withdrawal is based exclusively on complete source metadata, never on download outcomes or batch limits.
    for (const batch of batches) result.withdrawn += await this.withdrawMissing(batch, actor);
    const queue: { batch: DocumentImportBatch; document: SourceInstruction; checkedAt: string | null }[] = [];
    for (const batch of batches) {
      const existing = await rows(this.store.db.source.manager, z.object({ lineId: z.number(), configurationId: z.number(), attachmentId: z.number(), updatedAt: z.string() }),
        `SELECT source_line_id::int AS "lineId",source_configuration_id::int AS "configurationId",source_attachment_id::int AS "attachmentId",updated_at::text AS "updatedAt"
          FROM source_document_binding WHERE delivery_id=$1`, [batch.deliveryId]);
      const checked = new Map(existing.map((entry) => [`${entry.lineId}:${entry.configurationId}:${entry.attachmentId}`, entry.updatedAt]));
      for (const document of batch.documents) queue.push({ batch, document,
        checkedAt: checked.get(`${document.sourceLineId}:${document.configurationId}:${document.attachmentId}`) ?? null });
    }
    // New and least-recently-checked bindings go first, so a bounded rerun eventually reaches every document.
    queue.sort((left, right) => (left.checkedAt ?? '').localeCompare(right.checkedAt ?? '')
      || left.batch.sourceId - right.batch.sourceId || left.document.sourceLineId - right.document.sourceLineId
      || left.document.configurationId - right.document.configurationId || left.document.attachmentId - right.document.attachmentId);
    const signal = AbortSignal.timeout(IMPORT_DOCUMENT_BUDGET_MS);
    const byteBudget = { remaining: IMPORT_DOCUMENT_MAX_BYTES };
    const cache = new Map<string, ImportedDocumentBytes | null>();
    for (const [index, entry] of queue.entries()) {
      if (index >= MAX_ATTEMPTS || signal.aborted) {
        result.deferred += queue.length - index;
        result.stopReason = signal.aborted ? 'time_budget' : 'batch_limit';
        break;
      }
      const { batch, document } = entry;
      try {
        const key = instructionKey(document.key);
        let file = cache.get(key);
        if (file === undefined && (result.downloaded >= IMPORT_DOCUMENT_MAX_DOWNLOADS || result.bytes >= IMPORT_DOCUMENT_MAX_BYTES)) {
          result.deferred += queue.length - index;
          result.stopReason = 'batch_limit';
          break;
        }
        const reservation = await this.prepare(batch, document);
        if (reservation === 'stale') { result.deferred++; continue; }
        if (reservation === 'local') { result.locallyManaged++; continue; }
        if (file === undefined) {
          result.downloaded++;
          try {
            file = await this.cdn.download(key, document.attachmentId, signal, byteBudget);
            cache.set(key, file);
          } catch {
            cache.set(key, null);
            throw new Error('Assembly document download failed');
          } finally {
            result.bytes = IMPORT_DOCUMENT_MAX_BYTES - byteBudget.remaining;
          }
        }
        if (!file) { result.failed++; continue; }
        const outcome = await this.register(batch, document, key, file, reservation, actor);
        if (outcome === 'imported') result.imported++;
        else if (outcome === 'unchanged') result.unchanged++;
        else if (outcome === 'local') result.locallyManaged++;
        else if (outcome === 'capacity') { result.deferred++; result.capacityDeferred++; }
        else result.deferred++;
      } catch {
        // Provider errors can contain raw URLs. Persist only counts and retry safely on the next import.
        result.failed++;
      }
    }
    return result;
  }

  private async current(manager: EntityManager, batch: DocumentImportBatch): Promise<Delivery | null> {
    const delivery = await this.store.get(batch.deliveryId, manager, true);
    const [identity] = await rows(manager, z.object({ sourceInstance: z.string(), sourceId: z.number() }),
      'SELECT source_instance AS "sourceInstance",source_id AS "sourceId" FROM delivery WHERE id=$1', [batch.deliveryId]);
    if (!identity || identity.sourceInstance !== batch.sourceInstance || identity.sourceId !== batch.sourceId
      || !activeDelivery(delivery) || sourceHash(delivery.source) !== batch.acceptedSourceHash) return null;
    return delivery;
  }

  private async binding(manager: EntityManager, batch: DocumentImportBatch, document: SourceInstruction): Promise<Binding | undefined> {
    return (await rows(manager, BindingSchema, `SELECT ${BindingColumns} FROM source_document_binding WHERE ${BindingWhere} FOR UPDATE`,
      bindingParameters(batch, document)))[0];
  }

  private async replaced(manager: EntityManager, currentFileId: string | null): Promise<boolean> {
    if (!currentFileId) return false;
    const [record] = await rows(manager, z.object({ replaced: z.boolean() }), `SELECT EXISTS(
      SELECT 1 FROM file_record WHERE supersedes_file_id=$1 AND status IN ('pending','ready')) AS replaced`, [currentFileId]);
    return record?.replaced ?? true;
  }

  private async prepare(batch: DocumentImportBatch, document: SourceInstruction): Promise<Reservation | 'local' | 'stale'> {
    return this.store.db.source.transaction(async (manager) => {
      const delivery = await this.current(manager, batch);
      if (!delivery || document.pickingId !== batch.sourceId || !delivery.source.items.some((item) =>
        item.sourceLineId === document.sourceLineId && item.productId === document.productId)) return 'stale';
      const binding = await this.binding(manager, batch, document);
      if (binding?.locallyManaged) return 'local';
      if (await this.replaced(manager, binding?.currentFileId ?? null)) return 'stale';
      await manager.query(`INSERT INTO source_document_binding(delivery_id,source_line_id,source_configuration_id,source_attachment_id,
        source_instance,source_product_id,source_fingerprint) VALUES($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT(delivery_id,source_line_id,source_configuration_id,source_attachment_id) DO UPDATE SET updated_at=now()`,
      [...bindingParameters(batch, document), batch.sourceInstance, document.productId, document.revision]);
      return { currentFileId: binding?.currentFileId ?? null, fingerprint: binding?.fingerprint ?? document.revision,
        withdrawn: binding?.withdrawn ?? false };
    });
  }

  private async register(batch: DocumentImportBatch, document: SourceInstruction, key: string, file: ImportedDocumentBytes,
    reservation: Reservation, actor: OperatorActor): Promise<'imported' | 'unchanged' | 'local' | 'stale' | 'capacity'> {
    const name = instructionFilename(key, document.attachmentId);
    const fingerprint = createHash('sha256').update(JSON.stringify({ ...document, key, name, digest: file.digest })).digest('hex');
    const provenance = DocumentProvenanceSchema.parse({ sourceInstance: batch.sourceInstance, productId: document.productId,
      configurationId: document.configurationId, attachmentId: document.attachmentId, sourceLineId: document.sourceLineId,
      applicability: document.applicability, name, key, fingerprint });
    const id = randomUUID();
    await this.files.writeValidatedDocument(id, file);
    try {
      return await this.store.db.source.transaction(async (manager) => {
        const delivery = await this.current(manager, batch);
        if (!delivery || !delivery.source.items.some((item) => item.sourceLineId === document.sourceLineId && item.productId === document.productId)) return 'stale';
        const binding = await this.binding(manager, batch, document);
        if (!binding || binding.locallyManaged) return binding?.locallyManaged ? 'local' : 'stale';
        if (await this.replaced(manager, binding.currentFileId)) return 'stale';
        if (binding.currentFileId && binding.fingerprint === fingerprint && !binding.withdrawn) return 'unchanged';
        if (binding.currentFileId !== reservation.currentFileId || binding.fingerprint !== reservation.fingerprint
          || binding.withdrawn !== reservation.withdrawn) return 'stale';
        const [previous] = binding.currentFileId ? await rows(manager, z.object({ version: z.number().int().positive().nullable(), removed: z.boolean() }),
          'SELECT document_version AS version,removed_at IS NOT NULL AS removed FROM file_record WHERE id=$1 AND delivery_id=$2 AND status=\'ready\'',
          [binding.currentFileId, batch.deliveryId]) : [];
        if (binding.currentFileId && (!previous || previous.removed)) return 'local';
        if ((!binding.currentFileId || binding.withdrawn) && await currentDocumentCount(manager, batch.deliveryId) >= MAX_CURRENT_DOCUMENTS) return 'capacity';
        await manager.query(`INSERT INTO file_record(id,delivery_id,actor_id,name,mime,size,kind,item_id,status,
          document_purpose,document_version,document_source,document_provenance,supersedes_file_id)
          VALUES($1,$2,$3,$4,$5,$6,'document',$7,'ready','instruction',$8,'odoo_import',$9::jsonb,$10)`,
        [id, batch.deliveryId, actor.id, name, file.mime, file.bytes.length, document.sourceLineId,
          (previous?.version ?? 0) + 1, JSON.stringify(provenance), binding.currentFileId]);
        await manager.query(`UPDATE source_document_binding SET source_instance=$5,source_product_id=$6,source_fingerprint=$7,
          current_file_id=$8,withdrawn=false,updated_at=now() WHERE ${BindingWhere}`,
        [...bindingParameters(batch, document), batch.sourceInstance, document.productId, fingerprint, id]);
        await this.store.audit(manager, actor, 'file.source_imported', { id, productId: document.productId,
          configurationId: document.configurationId, attachmentId: document.attachmentId, sourceLineId: document.sourceLineId,
          applicability: document.applicability, supersedesFileId: binding.currentFileId }, batch.deliveryId);
        return 'imported';
      });
    } finally {
      await this.files.discardUnregisteredFile(id);
    }
  }

  private async withdrawMissing(batch: DocumentImportBatch, actor: OperatorActor): Promise<number> {
    return this.store.db.source.transaction(async (manager) => {
      const delivery = await this.current(manager, batch);
      if (!delivery || batch.documents.some((document) => document.pickingId !== batch.sourceId || !delivery.source.items.some((item) =>
        item.sourceLineId === document.sourceLineId && item.productId === document.productId))) return 0;
      const current = batch.documents.map((document) => `${document.sourceLineId}:${document.configurationId}:${document.attachmentId}`);
      const withdrawn = await rows(manager, z.object({ currentFileId: IdSchema.nullable() }), `WITH withdrawn AS (UPDATE source_document_binding binding
        SET withdrawn=true,updated_at=now() WHERE binding.delivery_id=$1 AND binding.source_instance=$2
        AND NOT binding.locally_managed AND NOT binding.withdrawn
        AND NOT (concat_ws(':',binding.source_line_id,binding.source_configuration_id,binding.source_attachment_id)=ANY($3::text[]))
        AND NOT EXISTS(SELECT 1 FROM file_record replacement WHERE replacement.supersedes_file_id=binding.current_file_id AND replacement.status IN ('pending','ready'))
        RETURNING current_file_id) SELECT current_file_id AS "currentFileId" FROM withdrawn`, [batch.deliveryId, batch.sourceInstance, current]);
      if (withdrawn.length) await this.store.audit(manager, actor, 'file.source_withdrawn',
        { fileIds: withdrawn.flatMap((entry) => entry.currentFileId ? [entry.currentFileId] : []) }, batch.deliveryId);
      return withdrawn.length;
    });
  }
}
