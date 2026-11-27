import assert from 'node:assert/strict';
import test from 'node:test';
import { IDBFactory } from 'fake-indexeddb';
import { removePendingReportCommand } from '../src/_pages/visit-detail/model/report-acknowledgements';
import { reportForEditing } from '../src/_pages/visit-detail/model/report-rejection';
import { readReportDraft, type ReportDraft } from '../src/_pages/visit-detail/model/report-storage';
import { PrivateDrafts } from '../src/shared/lib/private-drafts';
import { OfflineOutbox } from '../src/shared/offline/outbox';

const ownerId = 'a9de96f7-6137-4ab4-8222-38b4a9ec9650';
const otherId = '30241f92-3c0c-419b-8d4a-c04fb247800f';
const visitId = '08565396-8ab7-42f3-9b5a-cf2348fb0672';
const otherVisitId = '2970acae-92b6-46b7-bdf9-987cb414f941';
const requestId = 'b901f3bc-e685-4654-9c1d-72fc63ff2833';
const nextRequestId = 'f1e2e34d-3ec5-4cae-9a71-39db947c2d14';
const leaseId = 'ed04942c-2132-4819-95c6-2d091a9ec596';
const path = `/visits/${visitId}/finish`;

function report(id = requestId): ReportDraft {
  return { schema: 1, ownerId, visitId, version: 7, context: 'original-plan', fields: { summary: 'Private completed work' },
    step: 'signatures', refused: false, photosProhibited: false, draftRevision: 2, signature: null,
    photos: [{ blob: new Blob(['private-evidence'], { type: 'image/jpeg' }), name: 'work.jpg', lastModified: 10, sourceLineId: 31 }],
    pending: { requestId: id, version: 7, body: JSON.stringify({ requestId: id, version: 7, summary: 'Private completed work' }), rejectedCode: 'EXCESS_DELIVERY' } };
}

async function reviewed(outbox: OfflineOutbox, id = requestId, participant = ownerId) {
  await outbox.enqueue({ ownerId: participant, path, method: 'POST', body: JSON.stringify({ requestId: id, version: 7 }) });
  assert.ok(await outbox.claim(participant, id, leaseId));
  assert.equal(await outbox.settle(participant, id, leaseId, { ok: false, status: 409, code: 'EXCESS_DELIVERY' }), true);
}

void test('rejected report editing removes only its matching durable command', { concurrency: false }, async (suite) => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  const factory = new IDBFactory();
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: factory });
  const outbox = new OfflineOutbox(factory);
  const drafts = new PrivateDrafts(factory);
  suite.beforeEach(async () => {
    await outbox.clearOwner(ownerId);
    await outbox.clearOwner(otherId);
    await drafts.clearOwner(ownerId);
    await drafts.clearOwner(otherId);
  });

  try {
    await suite.test('return to editing releases the rejected aggregate while preserving work and evidence', async () => {
      const original = report();
      await drafts.save(ownerId, visitId, original);
      await reviewed(outbox);
      assert.equal((await outbox.list(ownerId))[0]?.status, 'review');
      const editable = reportForEditing(original);
      assert.ok(editable);
      await removePendingReportCommand(ownerId, visitId, requestId);
      await drafts.save(ownerId, visitId, editable);
      assert.deepEqual(await outbox.list(ownerId), []);
      const restored = readReportDraft(await drafts.read(ownerId, visitId), ownerId, visitId);
      assert.ok(restored);
      assert.equal(restored.pending, null);
      assert.deepEqual(restored.fields, original.fields);
      assert.equal(await restored.photos[0]?.blob.text(), 'private-evidence');
      assert.equal(restored.signature, null);
      assert.equal(restored.step, 'work');
      const next = await outbox.enqueue({ ownerId, path, method: 'POST', body: JSON.stringify({ requestId: nextRequestId, version: 8 }) });
      assert.notEqual(next.kind, 'conflict');
      assert.equal(next.command.requestId, nextRequestId);
    });

    await suite.test('another participant and a mismatched visit cannot remove the review command', async () => {
      await reviewed(outbox);
      await reviewed(outbox, requestId, otherId);
      await removePendingReportCommand(ownerId, otherVisitId, requestId);
      assert.equal((await outbox.list(ownerId)).length, 1);
      await removePendingReportCommand(ownerId, visitId, requestId);
      assert.deepEqual(await outbox.list(ownerId), []);
      assert.equal((await outbox.list(otherId))[0]?.requestId, requestId);
      assert.equal((await outbox.list(otherId))[0]?.status, 'review');
    });

    await suite.test('a stale editing request preserves newer pending work and a different visit action', async () => {
      const newer = report(nextRequestId);
      newer.fields.summary = 'Newer edited work';
      await drafts.save(ownerId, visitId, newer);
      await reviewed(outbox, nextRequestId);
      await removePendingReportCommand(ownerId, visitId, requestId);
      assert.equal((await outbox.list(ownerId))[0]?.requestId, nextRequestId);
      const retained = readReportDraft(await drafts.read(ownerId, visitId), ownerId, visitId);
      assert.equal(retained?.pending?.requestId, nextRequestId);
      assert.equal(retained?.fields.summary, 'Newer edited work');
      assert.equal(await retained?.photos[0]?.blob.text(), 'private-evidence');
      await outbox.remove(ownerId, nextRequestId);
      await outbox.enqueue({ ownerId, path: `/visits/${visitId}/start`, method: 'POST', body: JSON.stringify({ requestId, version: 7 }) });
      await removePendingReportCommand(ownerId, visitId, requestId);
      assert.equal((await outbox.list(ownerId))[0]?.path, `/visits/${visitId}/start`);
    });

    await suite.test('an active send lease blocks editing cleanup and retains the saved submission', async () => {
      const original = report();
      await drafts.save(ownerId, visitId, original);
      const enqueued = await outbox.enqueue({ ownerId, path, method: 'POST', body: original.pending?.body ?? '' });
      assert.ok(await outbox.claim(ownerId, requestId, leaseId));
      await assert.rejects(removePendingReportCommand(ownerId, visitId, requestId), /Report is sending/u);
      const [retained] = await outbox.list(ownerId);
      assert.equal(retained?.status, 'sending');
      assert.equal(retained?.body, enqueued.command.body);
      assert.equal(readReportDraft(await drafts.read(ownerId, visitId), ownerId, visitId)?.pending?.requestId, requestId);
    });
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'indexedDB', descriptor);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
  }
});
