import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { DataSource } from 'typeorm';
import { z } from 'zod';
import { applicationUrl } from '../src/config';
import { applicationMigrations, Database, makeDataSource, rows } from '../src/database/database';
import { createDelivery, MAX_CURRENT_DOCUMENTS, type OperatorActor, type SourceSnapshot } from '../src/domain/model';
import { sourceHash } from '../src/domain/source-import';
import { Files } from '../src/evidence/files';
import { CdnDocuments, type CdnResponse } from '../src/integration/cdn-documents';
import { ImportDocuments, IMPORT_DOCUMENT_MAX_BYTES, IMPORT_DOCUMENT_METADATA_BUDGET_MS, type DocumentImportBatch } from '../src/integration/import-documents';
import { OdooInstructionsReader, type SourceInstruction } from '../src/integration/odoo-instructions';
import { OdooSnapshot, type OdooSource, type SourceReader } from '../src/integration/source';
import { testDeliveryStore } from './support/delivery-store';

class DocumentDatabase extends Database {
  override readonly source: DataSource;
  constructor(schema: string) {
    super();
    this.source = new DataSource({ type: 'postgres', url: applicationUrl(true), schema, entities: [],
      migrations: applicationMigrations, synchronize: false, logging: false, extra: { options: `-c search_path=${schema}` } });
  }
}
async function pdf(text: string): Promise<Buffer> {
  const document = await PDFDocument.create();
  document.addPage([200, 200]).drawText(text);
  return Buffer.from(await document.save());
}
function source(pickingId: number): SourceSnapshot {
  return {
    pickingId, pickingName: `DOCS/OUT/${pickingId}`, saleOrderId: 1, saleOrderName: 'DOCS/SO/1', sourceState: 'assigned', salesTeam: 'MOHD MESSINA',
    customer: { id: 1, name: 'Synthetic document customer', address: 'Synthetic Lane 1', city: 'Messina', country: 'IT', phones: [], email: null, contact: null },
    items: [1011, 1012].map((sourceLineId, index) => ({ sourceLineId, productId: index + 1, sku: 'SAME-SKU', name: 'Synthetic product',
      description: null, quantity: 1, uom: 'unit', configuration: null, ambient: null, notes: null, photoUrl: null })),
    serviceType: null, estimatedMinutes: null, notes: null,
  };
}
function barrier() {
  let release: () => void = () => { throw new Error('Uninitialized barrier'); };
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release: () => release() };
}

void test('assembly documents on owned PostgreSQL: exact source joins, private versions, local ownership, withdrawals and concurrency', async (context) => {
  process.env['BACKOFFICE_TEST'] = '1';
  const schema = `source_docs_${randomUUID().replaceAll('-', '')}`;
  assert.match(schema, /^source_docs_[0-9a-f]{32}$/);
  const admin = makeDataSource(true);
  const database = new DocumentDatabase(schema);
  const ownedPhysicalFiles = new Set<string>();
  const actor: OperatorActor = { id: randomUUID(), name: 'Synthetic document operator', role: 'operator' };
  let created = false;
  try {
    await admin.initialize();
    assert.equal((await rows(admin.manager, z.object({ name: z.literal('delivery_backoffice_test'), port: z.literal(55432) }),
      'SELECT current_database() AS name,inet_server_port() AS port')).length, 1);
    await admin.query(`CREATE SCHEMA "${schema}"`);
    created = true;
    await database.onModuleInit();
    await database.source.runMigrations({ transaction: 'all' });
    await database.source.query(`CREATE TABLE product_product(id integer PRIMARY KEY,default_code text);
      CREATE TABLE product_configuration(id integer PRIMARY KEY,product_prod_id integer REFERENCES product_product(id));
      CREATE TABLE product_configuration_attachment(id integer PRIMARY KEY,product_conf_id integer REFERENCES product_configuration(id),type text,cloudflare_key text,write_date timestamp);
      CREATE TABLE sale_order_line(id integer PRIMARY KEY,product_conf_id integer REFERENCES product_configuration(id));
      CREATE TABLE stock_move(id integer PRIMARY KEY,picking_id integer,product_id integer REFERENCES product_product(id),sale_line_id integer REFERENCES sale_order_line(id),state text);
      INSERT INTO product_product VALUES(1,'SAME-SKU'),(2,'SAME-SKU');
      INSERT INTO product_configuration VALUES(11,1),(12,1),(21,2);
      INSERT INTO product_configuration_attachment VALUES
        (1001,11,'istr_montaggio','/uploads/attachments/product/a.pdf','2026-11-20 10:00:00'),
        (1002,12,'istr_montaggio','/uploads/attachments/product/b.pdf','2026-11-20 10:00:00'),
        (1003,21,'istr_montaggio','/uploads/attachments/product/a.pdf','2026-11-20 10:00:00'),
        (1004,11,'scheda_tecnica','/uploads/attachments/product/technical.pdf','2026-11-20 10:00:00');
      INSERT INTO sale_order_line VALUES(1,11),(2,21);
      INSERT INTO stock_move VALUES(1011,1,1,1,'assigned'),(1012,1,2,2,'assigned'),(1013,1,1,1,'cancel');`);
    const store = testDeliveryStore(database);
    const files = new Files(store);
    const bytesByKey = new Map([['/uploads/attachments/product/a.pdf', await pdf('Synthetic assembly A')],
      ['/uploads/attachments/product/b.pdf', await pdf('Synthetic assembly B')]]);
    let unavailable = false;
    const cdn = new CdnDocuments({ resolve: () => Promise.resolve([{ address: '104.21.1.1', family: 4 }]),
      request: (key): Promise<CdnResponse> => {
        const bytes = bytesByKey.get(key);
        return Promise.resolve({ status: unavailable ? 503 : 200, mime: 'application/pdf', length: bytes ? String(bytes.length) : undefined,
          encoding: undefined, range: undefined, body: (async function* () { if (bytes) yield await Promise.resolve(bytes); })(), cancel() {} });
      } });
    const importer = new ImportDocuments(store, files, cdn);
    const delivery = createDelivery(source(1), randomUUID());
    await database.source.query('INSERT INTO delivery(id,source_instance,source_id,version,data) VALUES($1,$2,1,$3,$4::jsonb)',
      [delivery.id, schema, delivery.version, JSON.stringify(delivery)]);
    let candidates: SourceInstruction[] = [];
    const batch = (): DocumentImportBatch => ({ deliveryId: delivery.id, sourceInstance: schema, sourceId: 1,
      acceptedSourceHash: sourceHash(delivery.source), documents: candidates });
    async function rememberFiles() {
      const records = await rows(database.source.manager, z.object({ id: z.string().uuid() }), 'SELECT id FROM file_record');
      for (const record of records) ownedPhysicalFiles.add(record.id);
    }

    await context.test('configuration joins distinguish same SKU and retain exact versus product-level applicability', async () => {
      const runner = database.source.createQueryRunner();
      try {
        await runner.connect();
        await runner.startTransaction('REPEATABLE READ');
        await runner.query('SET TRANSACTION READ ONLY');
        const instructions = new OdooInstructionsReader(runner.manager);
        assert.deepEqual(await instructions.candidatePickings([1, 999]), { supported: true, pickingIds: [1] });
        assert.deepEqual(await instructions.candidatePickings([]), { supported: true, pickingIds: [] });
        await assert.rejects(() => instructions.candidatePickings(Array.from({ length: 5001 }, (_, index) => index + 1)), z.ZodError);
        const read = await instructions.forPicking(1);
        assert.equal(read.supported, true);
        candidates = read.documents;
        assert.deepEqual(candidates.map(({ sourceLineId, productId, configurationId, attachmentId, applicability }) =>
          ({ sourceLineId, productId, configurationId, attachmentId, applicability })), [
          { sourceLineId: 1011, productId: 1, configurationId: 11, attachmentId: 1001, applicability: 'sale_configuration' },
          { sourceLineId: 1011, productId: 1, configurationId: 12, attachmentId: 1002, applicability: 'product_configuration' },
          { sourceLineId: 1012, productId: 2, configurationId: 21, attachmentId: 1003, applicability: 'sale_configuration' },
        ]);
        await assert.rejects(() => runner.query('UPDATE product_configuration SET product_prod_id=2 WHERE id=11'), /read-only/i);
      } finally {
        if (runner.isTransactionActive) await runner.rollbackTransaction();
        await runner.release();
      }
    });

    await context.test('missing instruction tables and the mock adapter report unsupported without reading Picking contents', async () => {
      const runner = database.source.createQueryRunner();
      try {
        await runner.connect();
        await runner.startTransaction('REPEATABLE READ');
        await runner.query('SET TRANSACTION READ ONLY');
        await runner.query('SET LOCAL search_path=pg_catalog');
        const instructions = new OdooInstructionsReader(runner.manager);
        assert.deepEqual(await instructions.candidatePickings([1]), { supported: false, pickingIds: [] });
        assert.deepEqual(await instructions.forPicking(1), { supported: false, documents: [] });
        const mock: SourceReader = new OdooSnapshot(runner);
        assert.deepEqual(await mock.assemblyInstructionPickingIds([1]), { supported: false, pickingIds: [] });
        assert.deepEqual(await mock.assemblyInstructions(1), { supported: false, documents: [] });
      } finally {
        if (runner.isTransactionActive) await runner.rollbackTransaction();
        await runner.release();
      }
    });

    await context.test('preloads exact line-scoped files, caches shared bytes per run and makes repeated content imports idempotent', async () => {
      const first = await importer.reconcile([batch()], actor);
      await rememberFiles();
      assert.equal(first.imported, 3);
      assert.equal(first.downloaded, 2, 'Two product configurations referencing the same CDN asset share one bounded download');
      const crew = await files.crewDocuments(delivery.id, randomUUID(), [1011]);
      assert.equal(crew.length, 2);
      assert.ok(crew.every((file) => file.itemId === 1011 && file.documentSource === 'odoo_import'));
      assert.ok(crew.every((file) => file.documentProvenance && !('key' in file.documentProvenance)), 'Crew DTOs exclude source file keys');
      const before = await rows(database.source.manager, z.object({ count: z.number() }), 'SELECT count(*)::int AS count FROM file_record');
      const repeated = await importer.reconcile([batch()], actor);
      assert.equal(repeated.unchanged, 3);
      assert.equal(repeated.imported, 0);
      assert.deepEqual(await rows(database.source.manager, z.object({ count: z.number() }), 'SELECT count(*)::int AS count FROM file_record'), before);
    });

    await context.test('content changes at the same key create immutable versions and retain old private bytes', async () => {
      const [original] = (await store.detail(delivery.id)).files.filter((file) => file.itemId === 1011 && file.documentProvenance?.attachmentId === 1001);
      assert.ok(original);
      const old = (await files.download(delivery.id, original.id)).bytes;
      bytesByKey.set('/uploads/attachments/product/a.pdf', await pdf('Synthetic revised content at unchanged CDN key'));
      const changed = await importer.reconcile([batch()], actor);
      await rememberFiles();
      assert.equal(changed.imported, 2);
      assert.equal(changed.unchanged, 1);
      assert.deepEqual((await files.download(delivery.id, original.id)).bytes, old);
      const current = await files.crewDocuments(delivery.id, randomUUID(), [1011]);
      assert.equal(current.length, 2);
      assert.equal(current.find((file) => file.documentProvenance?.attachmentId === 1001)?.documentVersion, 2);
    });

    await context.test('local replacement and removal permanently suppress source changes, including later withdrawal/reappearance', async () => {
      const current = await files.crewDocuments(delivery.id, randomUUID(), [1011, 1012]);
      const replacement = current.find((file) => file.documentProvenance?.attachmentId === 1002);
      const removal = current.find((file) => file.documentProvenance?.attachmentId === 1003);
      assert.ok(replacement && removal);
      const localId = randomUUID();
      ownedPhysicalFiles.add(localId);
      await files.upload(delivery.id, { requestId: localId, kind: 'document', name: 'Francesca instructions.txt',
        base64: Buffer.from('Synthetic local override').toString('base64'), appointmentId: null, itemId: 1011, issueId: null,
        documentPurpose: 'instruction', supersedesFileId: replacement.id }, actor);
      const version = (await store.get(delivery.id)).version;
      await files.remove(delivery.id, removal.id, { version, requestId: randomUUID(), reason: 'Synthetic manual removed by dispatcher' }, actor);
      bytesByKey.set('/uploads/attachments/product/b.pdf', await pdf('Upstream replacement must not overwrite local document'));
      const changed = await importer.reconcile([batch()], actor);
      await rememberFiles();
      assert.equal(changed.locallyManaged, 2);
      assert.equal(changed.imported, 0);
      const remaining = await files.crewDocuments(delivery.id, randomUUID(), [1011, 1012]);
      assert.ok(remaining.some((file) => file.id === localId));
      assert.equal(remaining.some((file) => file.itemId === 1012), false);
      assert.equal((await files.download(delivery.id, removal.id)).bytes.length > 0, true);
      const withdrawn = await importer.reconcile([{ ...batch(), documents: [] }], actor);
      assert.equal(withdrawn.withdrawn, 1, 'Only the source-managed document is withdrawn; local decisions are retained');
      const restored = await importer.reconcile([batch()], actor);
      await rememberFiles();
      assert.equal(restored.locallyManaged, 2);
      assert.equal(restored.imported, 1, 'A reappearing source document gets a new immutable version');
      assert.equal((await files.crewDocuments(delivery.id, randomUUID(), [1011, 1012])).some((file) => file.itemId === 1012), false);
    });

    await context.test('download failure leaves previous current versions active; stale source identity and review never mutate files', async () => {
      unavailable = true;
      const before = await files.crewDocuments(delivery.id, randomUUID(), [1011, 1012]);
      const failed = await importer.reconcile([batch()], actor);
      assert.equal(failed.failed, 1);
      assert.deepEqual(await files.crewDocuments(delivery.id, randomUUID(), [1011, 1012]), before);
      unavailable = false;
      const wrongProduct = candidates.map((candidate) => ({ ...candidate, productId: 999 }));
      assert.equal((await importer.reconcile([{ ...batch(), documents: wrongProduct }], actor)).imported, 0);
      assert.equal((await importer.reconcile([{ ...batch(), sourceInstance: 'another_source', documents: [] }], actor)).withdrawn, 0);
      const latest = await store.get(delivery.id);
      latest.sourceReview = true;
      await database.source.query('UPDATE delivery SET data=$2::jsonb WHERE id=$1', [delivery.id, JSON.stringify(latest)]);
      try { assert.equal((await importer.reconcile([{ ...batch(), documents: [] }], actor)).withdrawn, 0); }
      finally { latest.sourceReview = false; await database.source.query('UPDATE delivery SET data=$2::jsonb WHERE id=$1', [delivery.id, JSON.stringify(latest)]); }
    });

    await context.test('an older overlapping download cannot replace the newer attachment committed during its network wait', async () => {
      const raceDelivery = createDelivery(source(2), randomUUID());
      await database.source.query('INSERT INTO delivery(id,source_instance,source_id,version,data) VALUES($1,$2,2,$3,$4::jsonb)',
        [raceDelivery.id, schema, raceDelivery.version, JSON.stringify(raceDelivery)]);
      const candidate = candidates[0];
      assert.ok(candidate);
      const oldBytes = await pdf('Older overlapping document');
      const newBytes = await pdf('Newer overlapping document');
      const waiting = barrier();
      const resume = barrier();
      const originalCdn = new CdnDocuments({ resolve: () => Promise.resolve([{ address: '104.21.1.1', family: 4 }]), request: () => Promise.resolve({
        status: 200, mime: 'application/pdf', length: String(oldBytes.length), encoding: undefined, range: undefined,
        body: (async function* () { waiting.release(); await resume.promise; yield oldBytes; })(), cancel() {} }) });
      const raceBatch = { deliveryId: raceDelivery.id, sourceInstance: schema, sourceId: 2, acceptedSourceHash: sourceHash(raceDelivery.source),
        documents: [{ ...candidate, pickingId: 2 }] };
      const pending = new ImportDocuments(store, files, originalCdn).reconcile([raceBatch], actor);
      await waiting.promise;
      let olderResult;
      try {
        bytesByKey.set(candidate.key, newBytes);
        const newer = await importer.reconcile([{ ...raceBatch, documents: [{ ...candidate, pickingId: 2, revision: 'b'.repeat(64) }] }], actor);
        assert.equal(newer.imported, 1);
      } finally { resume.release(); olderResult = await pending; await rememberFiles(); }
      assert.equal(olderResult.imported, 0);
      assert.equal(olderResult.deferred, 1);
      const current = await files.crewDocuments(raceDelivery.id, randomUUID(), [candidate.sourceLineId]);
      assert.equal(current.length, 1);
      const active = current[0];
      assert.ok(active);
      assert.deepEqual((await files.download(raceDelivery.id, active.id)).bytes, newBytes);
    });

    await context.test('bounded batches prioritize deferred documents on the next run and mock imports never contact the CDN', async () => {
      const boundedDelivery = createDelivery(source(3), randomUUID());
      await database.source.query('INSERT INTO delivery(id,source_instance,source_id,version,data) VALUES($1,$2,3,$3,$4::jsonb)',
        [boundedDelivery.id, schema, boundedDelivery.version, JSON.stringify(boundedDelivery)]);
      const original = candidates[0];
      assert.ok(original);
      const many: SourceInstruction[] = Array.from({ length: 25 }, (_, index) => ({ ...original, pickingId: 3,
        attachmentId: 2000 + index, key: `/uploads/attachments/product/bounded-${index}.pdf` }));
      const shared = await pdf('Synthetic bounded document');
      for (const candidate of many) bytesByKey.set(candidate.key, shared);
      const bounded = { deliveryId: boundedDelivery.id, sourceInstance: schema, sourceId: 3,
        acceptedSourceHash: sourceHash(boundedDelivery.source), documents: many };
      const first = await importer.reconcile([bounded], actor);
      assert.equal(first.imported, 20);
      assert.equal(first.deferred, 5);
      assert.equal(first.stopReason, 'batch_limit');
      const second = await importer.reconcile([bounded], actor);
      await rememberFiles();
      assert.equal(second.imported, 5, 'Previously deferred bindings are processed before files already checked');
      assert.equal((await files.crewDocuments(boundedDelivery.id, randomUUID(), [original.sourceLineId])).length, 25);
      const mock = await importer.run(schema, actor);
      assert.equal(mock.stopReason, 'not_supported');
      assert.equal(mock.downloaded, 0);
    });

    await context.test('failed streamed files consume the aggregate byte budget and leave later files deferred', async () => {
      const boundedDelivery = createDelivery(source(4), randomUUID());
      await database.source.query('INSERT INTO delivery(id,source_instance,source_id,version,data) VALUES($1,$2,4,$3,$4::jsonb)',
        [boundedDelivery.id, schema, boundedDelivery.version, JSON.stringify(boundedDelivery)]);
      const original = candidates[0];
      assert.ok(original);
      const malformed = Buffer.alloc(20 * 1024 * 1024);
      const many: SourceInstruction[] = Array.from({ length: 5 }, (_, index) => ({ ...original, pickingId: 4,
        attachmentId: 3000 + index, key: `/uploads/attachments/product/malformed-${index}.pdf` }));
      for (const candidate of many) bytesByKey.set(candidate.key, malformed);
      const result = await importer.reconcile([{ deliveryId: boundedDelivery.id, sourceInstance: schema, sourceId: 4,
        acceptedSourceHash: sourceHash(boundedDelivery.source), documents: many }], actor);
      assert.equal(result.bytes, IMPORT_DOCUMENT_MAX_BYTES);
      assert.equal(result.downloaded, 3);
      assert.equal(result.failed, 3);
      assert.equal(result.deferred, 2);
      assert.equal(result.imported, 0);
      assert.equal(result.stopReason, 'batch_limit');
    });

    await context.test('normal phase checkpoints its bounded metadata cursor, wraps fairly and closes source reads before CDN requests', async () => {
      const namespace = `cursor_${schema}`;
      const synthetic = new Map<number, SourceSnapshot>();
      for (const pickingId of [10, 11, 12]) {
        const snapshot = source(pickingId);
        synthetic.set(pickingId, snapshot);
        const local = createDelivery(snapshot, randomUUID());
        await database.source.query('INSERT INTO delivery(id,source_instance,source_id,version,data) VALUES($1,$2,$3,$4,$5::jsonb)',
          [local.id, namespace, pickingId, local.version, JSON.stringify(local)]);
      }
      const original = candidates[0];
      assert.ok(original);
      let clock = 0;
      let sourceOpen = false;
      let statements = 0;
      const observed: number[] = [];
      const reader: SourceReader = {
        qualifyingIds: () => Promise.resolve([...synthetic.keys()]), picking: (id) => Promise.resolve(synthetic.get(id) ?? null),
        readPicking: (id) => Promise.resolve({ source: synthetic.get(id) ?? null, evidence: { rows: [], readComplete: true } }),
        assemblyInstructionPickingIds: () => Promise.resolve({ supported: true, pickingIds: [...synthetic.keys()] }),
        assemblyInstructions: (id) => {
          observed.push(id);
          if (observed.length === 1) clock += IMPORT_DOCUMENT_METADATA_BUDGET_MS + 1;
          return Promise.resolve({ supported: true, documents: [{ ...original, pickingId: id }] });
        },
        limitStatementTime: (milliseconds) => { assert.ok(milliseconds > 0 && milliseconds <= 15000); statements++; return Promise.resolve(); },
      };
      const snapshot: OdooSource['snapshot'] = async (read) => {
        sourceOpen = true;
        try { return await read(reader); } finally { sourceOpen = false; }
      };
      const checkedCdn: Pick<CdnDocuments, 'download'> = { download: (...parameters) => {
        assert.equal(sourceOpen, false, 'The repeatable-read source snapshot must end before any CDN request');
        return cdn.download(...parameters);
      } };
      const normal = new ImportDocuments(store, files, checkedCdn, { snapshot, now: () => clock });
      const first = await normal.run(namespace, actor);
      assert.equal(first.metadataChecked, 1);
      assert.equal(first.metadataDeferred, 2);
      assert.equal(first.stopReason, 'metadata_budget');
      assert.deepEqual(first.metadataCursor, { sourceInstance: namespace, sourceId: 10 });
      const second = await normal.run(namespace, actor);
      await rememberFiles();
      assert.equal(second.metadataChecked, 3);
      assert.equal(second.metadataDeferred, 0);
      assert.deepEqual(observed, [10, 11, 12, 10], 'The durable source-scoped audit cursor resumes after the prior complete Picking and wraps');
      assert.equal(statements, 6);
      const checkpoint = await rows(database.source.manager, z.object({ sourceId: z.number().int() }),
        `SELECT (details->'summary'->'metadataCursor'->>'sourceId')::int AS "sourceId" FROM audit
          WHERE action='import.documents' AND details->'summary'->'metadataCursor'->>'sourceInstance'=$1 ORDER BY at DESC,id DESC LIMIT 1`, [namespace]);
      assert.equal(checkpoint[0]?.sourceId, 10);
      const lock = database.source.createQueryRunner();
      try {
        await lock.connect();
        await lock.query('SELECT pg_advisory_lock(7041003)');
        assert.equal((await normal.run(namespace, actor)).stopReason, 'in_progress');
        assert.equal(observed.length, 4, 'An overlapping normal phase must not start another source snapshot');
      } finally { await lock.query('SELECT pg_advisory_unlock(7041003)'); await lock.release(); }
    });

    await context.test('790 accepted Pickings without instruction candidates need one discovery and no full Picking reads', async () => {
      const namespace = `empty_${schema}`;
      const records = Array.from({ length: 790 }, (_, index) => {
        const delivery = createDelivery(source(10000 + index), randomUUID());
        return { id: delivery.id, source_id: delivery.source.pickingId, version: delivery.version, data: delivery };
      });
      await database.source.query(`INSERT INTO delivery(id,source_instance,source_id,version,data)
        SELECT id,$2,source_id,version,data FROM jsonb_to_recordset($1::jsonb) AS record(id uuid,source_id integer,version integer,data jsonb)`,
      [JSON.stringify(records), namespace]);
      let discoveries = 0;
      let reads = 0;
      let supported = true;
      const reader: SourceReader = {
        qualifyingIds: () => Promise.reject(new Error('The source import must not be rerun')),
        picking: () => Promise.reject(new Error('A full Picking read is unnecessary')),
        readPicking: () => { reads++; return Promise.reject(new Error('A full Picking read is unnecessary')); },
        assemblyInstructions: () => Promise.reject(new Error('No candidate metadata should be loaded')),
        assemblyInstructionPickingIds: (ids) => {
          assert.equal(ids.length, 790); discoveries++;
          return Promise.resolve({ supported, pickingIds: [] });
        },
        limitStatementTime: () => Promise.resolve(),
      };
      const snapshot: OdooSource['snapshot'] = async (read) => read(reader);
      const normal = new ImportDocuments(store, files, { download: () => Promise.reject(new Error('No file download is necessary')) }, { snapshot });
      const result = await normal.run(namespace, actor);
      assert.equal(discoveries, 1);
      assert.equal(reads, 0);
      assert.equal(result.metadataChecked, 0);
      assert.equal(result.metadataDeferred, 0);
      assert.equal(result.metadataFailed, 0);
      assert.equal(result.downloaded, 0);
      assert.equal(result.stopReason, 'complete');
      supported = false;
      const unavailableShape = await normal.run(namespace, actor);
      assert.equal(unavailableShape.stopReason, 'not_supported');
      assert.equal(unavailableShape.metadataChecked, 0);
      assert.equal(unavailableShape.metadataDeferred, 0);
      assert.equal(reads, 0);
      assert.equal(discoveries, 2);
    });

    await context.test('normal discovery checks positive and already-bound Pickings, including upstream removal, while skipping unrelated records', async () => {
      const namespace = `prefilter_${schema}`;
      const snapshots = new Map<number, SourceSnapshot>();
      const deliveries = new Map<number, ReturnType<typeof createDelivery>>();
      for (const id of [20, 21, 22]) {
        const snapshot = source(id);
        const delivery = createDelivery(snapshot, randomUUID());
        snapshots.set(id, snapshot); deliveries.set(id, delivery);
        await database.source.query('INSERT INTO delivery(id,source_instance,source_id,version,data) VALUES($1,$2,$3,$4,$5::jsonb)',
          [delivery.id, namespace, id, delivery.version, JSON.stringify(delivery)]);
      }
      const original = candidates[0]; const bound = deliveries.get(21);
      assert.ok(original && bound);
      const boundDocument = { ...original, pickingId: 21 };
      await importer.reconcile([{ deliveryId: bound.id, sourceInstance: namespace, sourceId: 21,
        acceptedSourceHash: sourceHash(bound.source), documents: [boundDocument] }], actor);
      const observed: number[] = [];
      const reader: SourceReader = {
        qualifyingIds: () => Promise.reject(new Error('The base import must not be repeated')),
        picking: (id) => Promise.resolve(snapshots.get(id) ?? null),
        readPicking: (id) => {
          observed.push(id);
          return Promise.resolve({ source: snapshots.get(id) ?? null, evidence: { rows: [], readComplete: true } });
        },
        assemblyInstructionPickingIds: (ids) => {
          assert.deepEqual(ids, [20, 21, 22]);
          return Promise.resolve({ supported: true, pickingIds: [20] });
        },
        assemblyInstructions: (id) => Promise.resolve({ supported: true, documents: id === 20 ? [{ ...original, pickingId: 20 }] : [] }),
        limitStatementTime: () => Promise.resolve(),
      };
      const snapshot: OdooSource['snapshot'] = async (read) => read(reader);
      const normal = new ImportDocuments(store, files, cdn, { snapshot });
      const result = await normal.run(namespace, actor);
      await rememberFiles();
      assert.deepEqual(observed, [20, 21]);
      assert.equal(result.imported, 1);
      assert.equal(result.withdrawn, 1);
      assert.equal(result.metadataChecked, 2);
      assert.equal(result.metadataDeferred, 0);
      assert.equal(result.stopReason, 'complete');
      assert.deepEqual(await files.crewDocuments(bound.id, randomUUID(), [1011]), []);
    });

    await context.test('a source statement budget cancellation is deferred without misreporting an unavailable source', async () => {
      const namespace = `timeout_${schema}`;
      const local = createDelivery(source(40), randomUUID());
      await database.source.query('INSERT INTO delivery(id,source_instance,source_id,version,data) VALUES($1,$2,40,$3,$4::jsonb)',
        [local.id, namespace, local.version, JSON.stringify(local)]);
      let code = '57014';
      const reader: SourceReader = {
        qualifyingIds: () => Promise.resolve([40]), picking: () => Promise.resolve(local.source),
        readPicking: () => Promise.reject(Object.assign(new Error('Synthetic source failure'), { code })),
        assemblyInstructionPickingIds: () => Promise.resolve({ supported: true, pickingIds: [40] }),
        assemblyInstructions: () => Promise.reject(new Error('Incomplete source observations cannot read attachments')),
        limitStatementTime: () => Promise.resolve(),
      };
      const snapshot: OdooSource['snapshot'] = async (read) => read(reader);
      const normal = new ImportDocuments(store, files, cdn, { snapshot, now: () => 0 });
      const cancelled = await normal.run(namespace, actor);
      assert.equal(cancelled.stopReason, 'metadata_budget');
      assert.equal(cancelled.metadataFailed, 0);
      assert.equal(cancelled.metadataChecked, 0);
      assert.equal(cancelled.metadataDeferred, 1);
      assert.equal(cancelled.withdrawn, 0);
      assert.equal(cancelled.downloaded, 0);
      code = '08006';
      const unavailable = await normal.run(namespace, actor);
      assert.equal(unavailable.stopReason, 'source_unavailable');
      assert.equal(unavailable.metadataFailed, 1);
      assert.equal(unavailable.withdrawn, 0);
    });

    await context.test('source preloads defer at the combined visible document capacity while existing version replacements remain possible', async () => {
      const boundedDelivery = createDelivery(source(5), randomUUID());
      await database.source.query('INSERT INTO delivery(id,source_instance,source_id,version,data) VALUES($1,$2,5,$3,$4::jsonb)',
        [boundedDelivery.id, schema, boundedDelivery.version, JSON.stringify(boundedDelivery)]);
      const existing = Array.from({ length: MAX_CURRENT_DOCUMENTS }, () => randomUUID());
      await database.source.query(`INSERT INTO file_record(id,delivery_id,actor_id,name,mime,size,kind,item_id,status,document_version)
        SELECT id,$2,$3,'Synthetic capacity fixture.pdf','application/pdf',1,'document',1011,'ready',1 FROM unnest($1::uuid[]) id`,
      [existing, boundedDelivery.id, actor.id]);
      const original = candidates[0];
      assert.ok(original);
      const bounded = { deliveryId: boundedDelivery.id, sourceInstance: schema, sourceId: 5,
        acceptedSourceHash: sourceHash(boundedDelivery.source), documents: [{ ...original, pickingId: 5 }] };
      const first = await importer.reconcile([bounded], actor);
      assert.equal(first.imported, 0);
      assert.equal(first.capacityDeferred, 1);
      assert.equal(first.deferred, 1);
      const old = existing[0];
      assert.ok(old);
      await database.source.query(`UPDATE source_document_binding SET current_file_id=$2 WHERE delivery_id=$1`, [boundedDelivery.id, old]);
      const replacement = await importer.reconcile([bounded], actor);
      await rememberFiles();
      assert.equal(replacement.imported, 1);
      assert.equal(replacement.capacityDeferred, 0);
      assert.equal((await files.crewDocuments(boundedDelivery.id, randomUUID(), [1011])).length, MAX_CURRENT_DOCUMENTS);
    });
  } finally {
    if (database.source.isInitialized) {
      const records = await rows(database.source.manager, z.object({ id: z.string().uuid() }), 'SELECT id FROM file_record');
      for (const record of records) ownedPhysicalFiles.add(record.id);
      await database.onModuleDestroy();
    }
    for (const id of ownedPhysicalFiles) await unlink(path.resolve('.local/files-test', id)).catch((error: unknown) => {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error;
    });
    if (created) await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    if (admin.isInitialized) await admin.destroy();
  }
});
