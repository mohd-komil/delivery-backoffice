import assert from 'node:assert/strict';
import test from 'node:test';
import { IDBFactory } from 'fake-indexeddb';
import { watchConfirmedReports } from '../src/_pages/visit-detail/model/report-acknowledgements';
import { readReportDraft, type ReportDraft } from '../src/_pages/visit-detail/model/report-storage';
import { PrivateDrafts } from '../src/shared/lib/private-drafts';
import { FormDrafts, type IssueFormDraft } from '../src/shared/offline/form-drafts';
import { OfflineOutbox, type OutboxInput } from '../src/shared/offline/outbox';
import { activateOfflineOwner, recoverOfflineAcknowledgements, reportOfflineStatus, subscribeAcknowledgements, suspendOfflineSending } from '../src/shared/offline/runtime';

const owner = 'a9de96f7-6137-4ab4-8222-38b4a9ec9650';
const other = '30241f92-3c0c-419b-8d4a-c04fb247800f';
const visit = '08565396-8ab7-42f3-9b5a-cf2348fb0672';
const requestId = 'b901f3bc-e685-4654-9c1d-72fc63ff2833';
const nextRequestId = 'f1e2e34d-3ec5-4cae-9a71-39db947c2d14';
const leaseId = 'ed04942c-2132-4819-95c6-2d091a9ec596';

function issue(): IssueFormDraft {
  return { kind: 'issue', type: 'damage', description: 'Scratched cabinet', itemId: 31,
    photo: { blob: new Blob(['private-photo'], { type: 'image/jpeg' }), name: 'cabinet.jpg', lastModified: 10 } };
}

function report(participant = owner, id = requestId): ReportDraft {
  const value: ReportDraft = { schema: 1, ownerId: participant, visitId: visit, version: 7, context: 'approved-plan',
    fields: { summary: 'Private completed work' }, step: 'signatures', refused: false, photosProhibited: false,
    draftRevision: 2, signature: null,
    photos: [{ blob: new Blob(['report-photo'], { type: 'image/png' }), name: 'work.png', lastModified: 20, sourceLineId: 31 }],
    pending: { requestId: id, version: 7, body: JSON.stringify({ requestId: id, version: 7, summary: 'Private completed work' }) } };
  assert.ok(readReportDraft(value, participant, visit));
  return value;
}

function command(kind: 'issues' | 'finish', participant = owner, id = requestId): OutboxInput {
  return { ownerId: participant, path: `/visits/${visit}/${kind}`, method: 'POST', body: JSON.stringify({ version: 7, requestId: id }) };
}

async function accept(outbox: OfflineOutbox, input: OutboxInput) {
  const enqueued = await outbox.enqueue(input);
  assert.equal(enqueued.kind, 'queued');
  assert.ok(await outbox.claim(input.ownerId, enqueued.command.requestId, leaseId));
  assert.equal(await outbox.settle(input.ownerId, enqueued.command.requestId, leaseId, { ok: true }), true);
  assert.deepEqual(await outbox.list(input.ownerId), []);
  assert.equal((await outbox.receipts(input.ownerId)).length, 1);
}

void test('accepted command recovery closes crash gaps without transmitting another request', { concurrency: false }, async (suite) => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  const factory = new IDBFactory();
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: factory });
  const forms = new FormDrafts(factory);
  const drafts = new PrivateDrafts(factory);
  const outbox = new OfflineOutbox(factory);
  const cleanups = new Set<() => void>();
  let networkCalls = 0;
  suite.mock.method(globalThis, 'fetch', () => { networkCalls++; return Promise.reject(new Error('Recovery must not use the network')); });
  suite.beforeEach(async () => {
    for (const cleanup of cleanups) cleanup();
    cleanups.clear();
    activateOfflineOwner(null);
    suspendOfflineSending(false);
    activateOfflineOwner(owner);
    reportOfflineStatus({ storageFailed: false, network: 'unknown' });
    networkCalls = 0;
    for (const participant of [owner, other]) {
      await outbox.clearOwner(participant);
      await forms.clearOwner(participant);
      await drafts.clearOwner(participant);
    }
  });

  try {
    await suite.test('fresh instances clear only the confirmed matching form before dropping its receipt', async () => {
      await forms.save(owner, visit, issue());
      await forms.bindQueued(owner, visit, 'issue', requestId);
      await forms.save(owner, visit, { kind: 'attemptFailure', reason: 'Unrelated absence note' });
      await forms.save(other, visit, issue());
      await accept(outbox, command('issues'));
      activateOfflineOwner(null);
      activateOfflineOwner(owner);
      const restarted = new OfflineOutbox(factory);
      assert.equal(await recoverOfflineAcknowledgements(restarted, owner), true);
      assert.equal(await new FormDrafts(factory).read(owner, visit, 'issue'), null);
      assert.deepEqual(await forms.read(owner, visit, 'attemptFailure'), { kind: 'attemptFailure', reason: 'Unrelated absence note' });
      assert.ok(await forms.read(other, visit, 'issue'));
      assert.deepEqual(await restarted.receipts(owner), []);
      assert.equal(networkCalls, 0);
    });

    await suite.test('accepted issue recovery retains later edits and their exact photo bytes', async () => {
      await forms.save(owner, visit, issue());
      await forms.bindQueued(owner, visit, 'issue', requestId);
      await forms.save(owner, visit, { ...issue(), description: 'New note written after enqueue' });
      await accept(outbox, command('issues'));
      assert.equal(await recoverOfflineAcknowledgements(new OfflineOutbox(factory), owner), true);
      const retained = await new FormDrafts(factory).read(owner, visit, 'issue');
      assert.ok(retained?.kind === 'issue');
      assert.equal(retained.description, 'New note written after enqueue');
      assert.equal(await retained.photo?.blob.text(), 'private-photo');
      assert.deepEqual(await outbox.receipts(owner), []);
      assert.equal(networkCalls, 0);
    });

    await suite.test('Finish proof remains until the report finalizer mounts, then exact report cleanup completes offline', async () => {
      await drafts.save(owner, visit, report());
      await drafts.save(other, visit, report(other));
      await accept(outbox, command('finish'));
      assert.equal(await recoverOfflineAcknowledgements(new OfflineOutbox(factory), owner), false);
      assert.equal((await outbox.receipts(owner)).length, 1);
      assert.equal(readReportDraft(await drafts.read(owner, visit), owner, visit)?.pending?.requestId, requestId);
      cleanups.add(watchConfirmedReports());
      assert.equal(await recoverOfflineAcknowledgements(new OfflineOutbox(factory), owner), true);
      assert.equal(await new PrivateDrafts(factory).read(owner, visit), null);
      assert.ok(readReportDraft(await drafts.read(other, visit), other, visit));
      assert.deepEqual(await outbox.receipts(owner), []);
      assert.equal(networkCalls, 0);
    });

    await suite.test('a recovered Finish receipt never deletes a report with a newer pending request', async () => {
      const newer = report(owner, nextRequestId);
      newer.fields.summary = 'Newer private report';
      await drafts.save(owner, visit, newer);
      await accept(outbox, command('finish'));
      cleanups.add(watchConfirmedReports());
      assert.equal(await recoverOfflineAcknowledgements(new OfflineOutbox(factory), owner), true);
      const retained = readReportDraft(await drafts.read(owner, visit), owner, visit);
      assert.equal(retained?.pending?.requestId, nextRequestId);
      assert.equal(retained?.fields.summary, 'Newer private report');
      assert.equal(await retained?.photos[0]?.blob.text(), 'report-photo');
      assert.deepEqual(await outbox.receipts(owner), []);
      assert.equal(networkCalls, 0);
    });

    await suite.test('a failed cleanup retains acceptance proof and blocks another command on the aggregate', async () => {
      await forms.save(owner, visit, issue());
      await forms.bindQueued(owner, visit, 'issue', requestId);
      await accept(outbox, command('issues'));
      const unsubscribe = subscribeAcknowledgements(() => Promise.reject(new Error('Device cleanup failed')));
      cleanups.add(unsubscribe);
      assert.equal(await recoverOfflineAcknowledgements(new OfflineOutbox(factory), owner), false);
      const [proof] = await outbox.receipts(owner);
      assert.equal(proof?.command.body, command('issues').body);
      assert.equal(proof?.command.requestId, requestId);
      assert.equal((await outbox.enqueue(command('issues', owner, nextRequestId))).kind, 'conflict');
      unsubscribe();
      cleanups.delete(unsubscribe);
      assert.equal(await recoverOfflineAcknowledgements(new OfflineOutbox(factory), owner), true);
      assert.deepEqual(await outbox.receipts(owner), []);
      assert.equal(networkCalls, 0);
    });

    await suite.test('the active participant cannot finalize another participant’s accepted work', async () => {
      for (const participant of [owner, other]) {
        await forms.save(participant, visit, issue());
        await forms.bindQueued(participant, visit, 'issue', requestId);
        await accept(outbox, command('issues', participant));
      }
      activateOfflineOwner(other);
      assert.equal(await recoverOfflineAcknowledgements(new OfflineOutbox(factory), owner), false);
      assert.ok(await forms.read(owner, visit, 'issue'));
      assert.equal((await outbox.receipts(owner)).length, 1);
      assert.equal(await recoverOfflineAcknowledgements(new OfflineOutbox(factory), other), true);
      assert.equal(await forms.read(other, visit, 'issue'), null);
      assert.ok(await forms.read(owner, visit, 'issue'));
      assert.equal((await outbox.receipts(owner)).length, 1);
      assert.equal(networkCalls, 0);
    });
  } finally {
    for (const cleanup of cleanups) cleanup();
    activateOfflineOwner(null);
    suspendOfflineSending(false);
    reportOfflineStatus({ storageFailed: false, network: 'unknown' });
    if (descriptor) Object.defineProperty(globalThis, 'indexedDB', descriptor);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
  }
});
