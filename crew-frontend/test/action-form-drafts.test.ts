import assert from 'node:assert/strict';
import test from 'node:test';
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { FormDrafts, formDraftLifetimeMs, formDraftSchema, type IssueFormDraft } from '../src/shared/offline/form-drafts';

const owner = 'a9de96f7-6137-4ab4-8222-38b4a9ec9650';
const other = '30241f92-3c0c-419b-8d4a-c04fb247800f';
const visit = '08565396-8ab7-42f3-9b5a-cf2348fb0672';
const requestId = 'b901f3bc-e685-4654-9c1d-72fc63ff2833';
const nextRequestId = '3c74998e-6426-4255-b710-84b92bd9ebea';
const nextVisit = 'e31b1be7-2967-4429-87fa-dfb487c267f5';
function issue(): IssueFormDraft {
  return { kind: 'issue', type: 'damage', description: 'Left panel is scratched', itemId: 31,
    photo: { blob: new Blob(['private-photo'], { type: 'image/jpeg' }), name: 'cabinet.jpg', lastModified: 10 } };
}

void test('issue description, selected product and photo bytes survive a new store instance without sending', async () => {
  const factory = new IDBFactory();
  await new FormDrafts(factory).save(owner, visit, issue(), 100);
  const restored = await new FormDrafts(factory).read(owner, visit, 'issue', 200);
  assert.ok(restored?.kind === 'issue');
  assert.equal(restored.type, 'damage');
  assert.equal(restored.description, 'Left panel is scratched');
  assert.equal(restored.itemId, 31);
  assert.equal(await restored.photo?.blob.text(), 'private-photo');
  assert.equal(restored.photo?.name, 'cabinet.jpg');
});

void test('drafts are isolated by participant, visit and action kind', async () => {
  const storage = new FormDrafts(new IDBFactory());
  await storage.save(owner, visit, issue(), 100);
  await storage.save(owner, visit, { kind: 'attemptFailure', reason: 'Customer absent after call' }, 100);
  assert.equal(await storage.read(other, visit, 'issue', 200), null);
  assert.equal(await storage.read(owner, nextVisit, 'issue', 200), null);
  assert.deepEqual(await storage.read(owner, visit, 'attemptFailure', 200), { kind: 'attemptFailure', reason: 'Customer absent after call' });
  await storage.remove(owner, visit, 'issue');
  assert.equal(await storage.read(owner, visit, 'issue', 200), null);
  assert.ok(await storage.read(owner, visit, 'attemptFailure', 200));
});

void test('logout clears an owner after already queued writes and preserves another participant', async () => {
  const factory = new IDBFactory();
  const storage = new FormDrafts(factory);
  await storage.save(other, visit, issue(), 100);
  const queued = storage.save(owner, visit, issue(), 100);
  const logout = new FormDrafts(factory).clearOwner(owner);
  await Promise.all([queued, logout]);
  assert.equal(await storage.read(owner, visit, 'issue', 200), null);
  assert.ok(await storage.read(other, visit, 'issue', 200));
});

void test('drafts expire after seven days and reject corrupt or unsafe payloads', async () => {
  const storage = new FormDrafts(new IDBFactory());
  await storage.save(owner, visit, issue(), 100);
  assert.equal(await storage.read(owner, visit, 'issue', formDraftLifetimeMs + 101), null);
  assert.equal(formDraftSchema.safeParse({ ...issue(), description: 'x'.repeat(2001) }).success, false);
  assert.equal(formDraftSchema.safeParse({ ...issue(), photo: { blob: new Blob(['x'], { type: 'text/html' }), name: 'x.jpg', lastModified: 1 } }).success, false);
  assert.equal(formDraftSchema.safeParse({ ...issue(), photo: { blob: 'not-a-blob', name: 'x.jpg', lastModified: 1 } }).success, false);
  assert.equal(formDraftSchema.safeParse({ kind: 'attemptFailure', reason: 7 }).success, false);
  assert.throws(() => storage.read('', visit, 'issue'));
});

void test('a quota write failure rejects without replacing a previously recoverable issue', async () => {
  const storage = new FormDrafts(new IDBFactory());
  await storage.save(owner, visit, issue(), 100);
  const original = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function () { throw new DOMException('No space', 'QuotaExceededError'); };
  try { await assert.rejects(storage.save(owner, visit, { ...issue(), description: 'New notes' }, 200)); }
  finally { IDBObjectStore.prototype.put = original; }
  const restored = await storage.read(owner, visit, 'issue', 300);
  assert.ok(restored?.kind === 'issue');
  assert.equal(restored.description, 'Left panel is scratched');
  assert.equal(await restored.photo?.blob.text(), 'private-photo');
});

void test('acknowledging a synced issue clears the matching saved form even after storage is reopened', async () => {
  const factory = new IDBFactory();
  const storage = new FormDrafts(factory);
  await storage.save(owner, visit, issue(), 100);
  assert.equal(await storage.markPending(owner, visit, 'issue', requestId), true);
  assert.equal(await new FormDrafts(factory).acknowledge(owner, visit, 'issue', requestId), true);
  assert.equal(await storage.read(owner, visit, 'issue', 200), null);
});

void test('a reopened queued form retains its original receipt and matching acknowledgement preserves later edits and photo bytes', async () => {
  const factory = new IDBFactory();
  const storage = new FormDrafts(factory);
  await storage.save(owner, visit, issue(), 100);
  await storage.markPending(owner, visit, 'issue', requestId);
  // A second click cannot replace the receipt of a command that is still awaiting synchronization.
  assert.equal(await new FormDrafts(factory).markPending(owner, visit, 'issue', nextRequestId), true);
  assert.equal(await storage.acknowledge(owner, visit, 'issue', nextRequestId), false);
  await storage.save(owner, visit, { ...issue(), description: 'New observation after the queued report' }, 150);
  assert.equal(await storage.acknowledge(owner, visit, 'issue', requestId), true);
  const retained = await storage.read(owner, visit, 'issue', 200);
  assert.ok(retained?.kind === 'issue');
  assert.equal(retained.description, 'New observation after the queued report');
  assert.equal(await retained.photo?.blob.text(), 'private-photo');
  await storage.markPending(owner, visit, 'issue', nextRequestId);
  assert.equal(await storage.acknowledge(owner, visit, 'issue', nextRequestId), true);
  assert.equal(await storage.read(owner, visit, 'issue', 200), null);
});

void test('explicit pending-command discard preserves absence notes and permits a later submission receipt', async () => {
  const storage = new FormDrafts(new IDBFactory());
  await storage.save(owner, visit, { kind: 'attemptFailure', reason: 'Customer absent after calling' }, 100);
  await storage.markPending(owner, visit, 'attemptFailure', requestId);
  assert.equal(await storage.releasePending(other, visit, 'attemptFailure', requestId), false);
  assert.equal(await storage.releasePending(owner, visit, 'attemptFailure', nextRequestId), false);
  assert.equal(await storage.releasePending(owner, visit, 'attemptFailure', requestId), true);
  assert.deepEqual(await storage.read(owner, visit, 'attemptFailure', 200), { kind: 'attemptFailure', reason: 'Customer absent after calling' });
  await storage.markPending(owner, visit, 'attemptFailure', nextRequestId);
  // A late cleanup from an earlier failed enqueue cannot release a newer submission.
  assert.equal(await storage.releasePending(owner, visit, 'attemptFailure', requestId), false);
  assert.equal(await storage.acknowledge(owner, visit, 'attemptFailure', nextRequestId), true);
  assert.equal(await storage.read(owner, visit, 'attemptFailure', 200), null);
});

void test('binding a queued command preserves later edits when acknowledgement arrives', async () => {
  const storage = new FormDrafts(new IDBFactory());
  await storage.save(owner, visit, issue(), 100);
  assert.equal(await storage.bindQueued(owner, visit, 'issue', requestId), true);
  await storage.save(owner, visit, { ...issue(), description: 'Work entered after this command was queued' }, 200);
  assert.equal(await storage.acknowledge(owner, visit, 'issue', requestId), true);
  const retained = await storage.read(owner, visit, 'issue', 300);
  assert.ok(retained?.kind === 'issue');
  assert.equal(retained.description, 'Work entered after this command was queued');
  assert.equal(await retained.photo?.blob.text(), 'private-photo');
});

void test('a proven new enqueue can repair an orphan receipt and acknowledge the current form', async () => {
  const storage = new FormDrafts(new IDBFactory());
  await storage.save(owner, visit, issue(), 100);
  await storage.markPending(owner, visit, 'issue', requestId);
  await storage.save(owner, visit, { ...issue(), description: 'Corrected form after a failed enqueue' }, 200);
  assert.equal(await storage.bindQueued(owner, visit, 'issue', nextRequestId), true);
  assert.equal(await storage.acknowledge(owner, visit, 'issue', requestId), false);
  const bound = await storage.read(owner, visit, 'issue', 300);
  assert.ok(bound?.kind === 'issue');
  assert.equal(bound.description, 'Corrected form after a failed enqueue');
  assert.equal(await storage.acknowledge(owner, visit, 'issue', nextRequestId), true);
  assert.equal(await storage.read(owner, visit, 'issue', 300), null);
});

void test('binding an existing queued ID never rebases its receipt onto newer edits', async () => {
  const factory = new IDBFactory();
  const first = new FormDrafts(factory);
  const reopened = new FormDrafts(factory);
  await first.save(owner, visit, issue(), 100);
  await first.markPending(owner, visit, 'issue', requestId);
  await first.save(owner, visit, { ...issue(), description: 'New private edits' }, 200);
  assert.equal(await reopened.bindQueued(owner, visit, 'issue', requestId), true);
  assert.equal(await reopened.bindQueued(owner, visit, 'issue', requestId), true);
  assert.equal(await reopened.acknowledge(owner, visit, 'issue', requestId), true);
  const retained = await first.read(owner, visit, 'issue', 300);
  assert.ok(retained?.kind === 'issue');
  assert.equal(retained.description, 'New private edits');
});

void test('queued binding does not create missing drafts or touch another participant, visit or form kind', async () => {
  const storage = new FormDrafts(new IDBFactory());
  await storage.save(other, visit, issue(), 100);
  await storage.markPending(other, visit, 'issue', requestId);
  assert.equal(await storage.bindQueued(owner, visit, 'issue', nextRequestId), false);
  assert.equal(await storage.bindQueued(other, nextVisit, 'issue', nextRequestId), false);
  assert.equal(await storage.bindQueued(other, visit, 'attemptFailure', nextRequestId), false);
  assert.equal(await storage.acknowledge(other, visit, 'issue', nextRequestId), false);
  const retained = await storage.read(other, visit, 'issue', 200);
  assert.ok(retained?.kind === 'issue');
  assert.equal(retained.description, issue().description);
  assert.equal(await retained.photo?.blob.text(), 'private-photo');
  assert.equal(await storage.acknowledge(other, visit, 'issue', requestId), true);
});
