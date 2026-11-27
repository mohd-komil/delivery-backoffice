import assert from 'node:assert/strict';
import test from 'node:test';
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import {
  OfflineOutbox, isOutboxDestination, outboxLifetimeMs, syncOutbox,
  type OutboxInput, type QueuedCommand,
} from '../src/shared/offline/outbox';

const owner = 'a9de96f7-6137-4ab4-8222-38b4a9ec9650';
const other = '30241f92-3c0c-419b-8d4a-c04fb247800f';
const visitId = '08565396-8ab7-42f3-9b5a-cf2348fb0672';
const routeId = '2970acae-92b6-46b7-bdf9-987cb414f941';
const requestId = 'b901f3bc-e685-4654-9c1d-72fc63ff2833';
const secondRequest = 'f1e2e34d-3ec5-4cae-9a71-39db947c2d14';
const leaseId = 'ed04942c-2132-4819-95c6-2d091a9ec596';
const secondLease = '7d306dd7-4f15-423b-a617-fdb89a243412';
const clock = 1_000;
const database = 'outbox-test';

function input(overrides: Partial<OutboxInput> = {}): OutboxInput {
  return { ownerId: owner, path: `/visits/${visitId}/start`, method: 'POST',
    body: `{ "requestId": "${requestId}", "version": 7, "note": "Via Etnea – Catania" }`, ...overrides };
}

function routeInput(): OutboxInput {
  return input({ path: `/routes/${routeId}/depart`, body: JSON.stringify({ requestId: secondRequest, version: 3 }) });
}

function verifyOwner() { return Promise.resolve({ ok: true, ownerId: owner } as const); }

async function replaceStored(factory: IDBFactory, command: unknown, storeName = 'commands') {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open(database, 2);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('Cannot open test outbox'));
  });
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(storeName, 'readwrite');
    transaction.objectStore(storeName).put(command);
    transaction.oncomplete = () => { db.close(); resolve(); };
    transaction.onabort = () => { db.close(); reject(new Error('Cannot write test outbox')); };
  });
}

void test('a restarted device restores the exact bytes, request ID and aggregate, with no credentials', async () => {
  const factory = new IDBFactory();
  const submitted = input();
  await new OfflineOutbox(factory, database).enqueue(submitted, clock);
  const [restored] = await new OfflineOutbox(factory, database).list(owner, clock + 1);
  assert.ok(restored);
  assert.equal(restored.body, submitted.body);
  assert.equal(restored.requestId, requestId);
  assert.equal(restored.version, 7);
  assert.equal(restored.aggregateKind, 'visit');
  assert.equal(restored.aggregateId, visitId);
  assert.equal(restored.status, 'queued');
  assert.equal('headers' in restored, false);
  assert.equal('cookie' in restored, false);
  assert.equal('session' in restored, false);
});

void test('strict destinations and bounded exact JSON envelopes reject unsafe or malformed commands', async () => {
  const outbox = new OfflineOutbox(new IDBFactory());
  for (const path of [`/visits/${visitId}/start?next=https://other.test`, '/auth/logout',
    `/visits/${visitId}/../start`, `/routes/${routeId}/return#extra`, '/visits/not-a-uuid/start']) {
    assert.equal(isOutboxDestination(path, 'POST'), false);
    await assert.rejects(outbox.enqueue(input({ path }), clock));
  }
  assert.equal(isOutboxDestination(input().path, 'DELETE'), false);
  assert.equal(isOutboxDestination(`/visits/${visitId}/checklist/${routeId}`, 'PATCH'), true);
  assert.equal(isOutboxDestination(`/routes/${routeId}/return`, 'POST'), true);
  assert.equal(isOutboxDestination(input().path, 'PATCH'), false);
  for (const body of ['null', '{}', '[]', '{', JSON.stringify({ version: 0, requestId }),
    JSON.stringify({ version: 1, requestId: 'invalid' }), JSON.stringify({ version: 1, requestId, note: 'é'.repeat(9_000) })]) {
    await assert.rejects(outbox.enqueue(input({ body }), clock));
  }
  assert.deepEqual(await outbox.list(owner, clock), []);
});

void test('the same exact request is reused; a changed payload or a later action never replaces unresolved work', async () => {
  const outbox = new OfflineOutbox(new IDBFactory());
  assert.equal((await outbox.enqueue(input(), clock)).kind, 'queued');
  assert.equal((await outbox.enqueue(input(), clock + 1)).kind, 'existing');
  assert.equal((await outbox.enqueue(input({ body: JSON.stringify({ version: 7, requestId }) }), clock + 2)).kind, 'conflict');
  const next = input({ path: `/visits/${visitId}/finish`, body: JSON.stringify({ version: 8, requestId: secondRequest }) });
  const conflict = await outbox.enqueue(next, clock + 3);
  assert.equal(conflict.kind, 'conflict');
  assert.equal(conflict.command.body, input().body);
  assert.equal((await outbox.list(owner, clock + 4)).length, 1);
});

void test('two tabs atomically serialize per aggregate, while separate aggregates and owners stay independent', async () => {
  const factory = new IDBFactory();
  const first = new OfflineOutbox(factory);
  const second = new OfflineOutbox(factory);
  const results = await Promise.all([first.enqueue(input(), clock), second.enqueue(input({
    body: JSON.stringify({ requestId: secondRequest, version: 7 }),
  }), clock)]);
  assert.deepEqual(results.map((result) => result.kind).sort(), ['conflict', 'queued']);
  await first.enqueue(routeInput(), clock);
  await second.enqueue(input({ ownerId: other }), clock);
  assert.equal((await first.list(owner, clock)).length, 2);
  assert.equal((await second.list(other, clock)).length, 1);
  await first.clearOwner(owner);
  assert.equal((await first.list(owner, clock)).length, 0);
  assert.equal((await second.list(other, clock)).length, 1);
});

void test('quota failure rejects enqueue and a failed durable claim blocks the network', async () => {
  const outbox = new OfflineOutbox(new IDBFactory());
  const originalAdd = IDBObjectStore.prototype.add;
  IDBObjectStore.prototype.add = function () { throw new DOMException('No space', 'QuotaExceededError'); };
  try { await assert.rejects(outbox.enqueue(input(), clock)); }
  finally { IDBObjectStore.prototype.add = originalAdd; }
  assert.equal((await outbox.list(owner, clock)).length, 0);
  await outbox.enqueue(input(), clock);
  let sends = 0;
  const originalPut = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function () { throw new DOMException('No space', 'QuotaExceededError'); };
  try {
    const result = await syncOutbox({ outbox, ownerId: owner, leaseId, now: () => clock, verifyOwner,
      send: () => { sends += 1; return Promise.resolve({ ok: true }); } });
    assert.equal(result.stopped, 'storage');
    assert.equal(sends, 0);
  } finally { IDBObjectStore.prototype.put = originalPut; }
  assert.equal((await outbox.list(owner, clock))[0]?.status, 'queued');
});

void test('only one tab claims a command and an expired sender cannot settle another tab’s lease', async () => {
  const factory = new IDBFactory();
  const first = new OfflineOutbox(factory);
  const second = new OfflineOutbox(factory);
  await first.enqueue(input(), clock);
  const claims = await Promise.all([first.claim(owner, requestId, leaseId, clock), second.claim(owner, requestId, secondLease, clock)]);
  assert.equal(claims.filter((claim) => claim !== null).length, 1);
  const active = claims.find((claim) => claim !== null);
  assert.ok(active);
  assert.equal(await first.claim(owner, requestId, secondLease, clock + 59_999), null);
  const afterRestart = await second.claim(owner, requestId, secondLease, clock + 60_000);
  assert.equal(afterRestart?.leaseId, secondLease);
  assert.equal(afterRestart?.attempts, 2);
  assert.equal(await first.settle(owner, requestId, active.leaseId ?? leaseId, { ok: true }, clock + 60_001), false);
  assert.equal((await first.list(owner, clock + 60_001)).length, 1);
  assert.equal(await second.settle(owner, requestId, secondLease, { ok: true }, clock + 60_002), true);
  assert.equal((await first.list(owner, clock + 60_002)).length, 0);
});

void test('a lost response retries identical bytes after backoff and preserves server idempotency across restarts', async () => {
  const factory = new IDBFactory();
  let outbox = new OfflineOutbox(factory);
  await outbox.enqueue(input(), clock);
  const received: string[] = [];
  const effects = new Set<string>();
  let currentTime = clock;
  const send = (command: QueuedCommand) => {
    received.push(command.body);
    effects.add(command.requestId);
    if (received.length === 1) return Promise.reject(new Error('Connection lost after commit'));
    return Promise.resolve({ ok: true } as const);
  };
  const first = await syncOutbox({ outbox, ownerId: owner, leaseId, verifyOwner, send, now: () => currentTime });
  assert.equal(first.stopped, 'network');
  assert.equal(first.remaining, 1);
  const [pending] = await outbox.list(owner, currentTime);
  assert.equal(pending?.nextAttemptAtMs, clock + 1_000);
  outbox = new OfflineOutbox(factory);
  currentTime = clock + 999;
  await syncOutbox({ outbox, ownerId: owner, leaseId: secondLease, verifyOwner, send, now: () => currentTime });
  assert.equal(received.length, 1);
  currentTime += 1;
  assert.equal((await syncOutbox({ outbox, ownerId: owner, leaseId: secondLease, verifyOwner, send, now: () => currentTime })).sent, 1);
  assert.deepEqual(received, [input().body, input().body]);
  assert.equal(effects.size, 1);
  assert.equal((await outbox.list(owner, currentTime)).length, 0);
});

void test('discard atomically refuses a command held by another tab until its send finishes', async () => {
  const factory = new IDBFactory();
  const sender = new OfflineOutbox(factory);
  const anotherTab = new OfflineOutbox(factory);
  await sender.enqueue(input(), clock);
  await sender.claim(owner, requestId, leaseId, clock);
  assert.equal(await anotherTab.remove(owner, requestId, clock + 1), false);
  const [pending] = await sender.list(owner, clock + 1);
  assert.equal(pending?.status, 'sending');
  assert.equal(pending?.body, input().body);
  assert.equal(await sender.settle(owner, requestId, leaseId, { ok: false, status: 0 }, clock + 2), true);
  assert.equal(await anotherTab.remove(owner, requestId, clock + 3), true);
  assert.equal(await anotherTab.remove(owner, requestId, clock + 4), false);
});

void test('429, 5xx and malformed-success ambiguity retain the original command; the retry ceiling surfaces review', async () => {
  const outbox = new OfflineOutbox(new IDBFactory());
  await outbox.enqueue(input(), clock);
  let time = clock;
  const delays = [1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 64_000, 128_000];
  for (const [index, delay] of delays.entries()) {
    const claimed = await outbox.claim(owner, requestId, leaseId, time);
    assert.ok(claimed);
    assert.equal(claimed.body, input().body);
    await outbox.settle(owner, requestId, leaseId, { ok: false, status: index === 0 ? 429 : 502, code: 'INVALID_RESPONSE' }, time);
    const [pending] = await outbox.list(owner, time);
    assert.equal(pending?.nextAttemptAtMs, time + delay);
    time += delay;
  }
  assert.equal(await outbox.claim(owner, requestId, leaseId, time), null);
  const [paused] = await outbox.list(owner, time);
  assert.equal(paused?.status, 'review');
  assert.equal(paused?.lastError?.code, 'OUTBOX_RETRY_LIMIT');
});

void test('a stale, expired or changed owner never transmits another owner’s command', async () => {
  const outbox = new OfflineOutbox(new IDBFactory());
  await outbox.enqueue(input(), clock);
  let sends = 0;
  const send = () => { sends += 1; return Promise.resolve({ ok: true } as const); };
  const changed = await syncOutbox({ outbox, ownerId: owner, leaseId, now: () => clock, send,
    verifyOwner: () => Promise.resolve({ ok: true, ownerId: other }) });
  assert.equal(changed.stopped, 'owner');
  const expired = await syncOutbox({ outbox, ownerId: owner, leaseId, now: () => clock, send,
    verifyOwner: () => Promise.resolve({ ok: false, status: 401 }) });
  assert.equal(expired.stopped, 'auth');
  assert.equal(sends, 0);
  assert.equal((await outbox.list(owner, clock))[0]?.status, 'auth');
  assert.equal((await outbox.list(owner, clock))[0]?.body, input().body);
});

void test('401 pauses and resumes only after a fresh verified session of the same owner', async () => {
  const outbox = new OfflineOutbox(new IDBFactory());
  await outbox.enqueue(input(), clock);
  let sends = 0;
  const send = () => {
    sends += 1;
    return Promise.resolve(sends === 1 ? { ok: false, status: 401 } as const : { ok: true } as const);
  };
  assert.equal((await syncOutbox({ outbox, ownerId: owner, leaseId, verifyOwner, send, now: () => clock })).stopped, 'auth');
  assert.equal((await outbox.list(owner, clock))[0]?.status, 'auth');
  await syncOutbox({ outbox, ownerId: owner, leaseId, send, now: () => clock,
    verifyOwner: () => Promise.resolve({ ok: true, ownerId: other }) });
  assert.equal(sends, 1);
  assert.equal((await syncOutbox({ outbox, ownerId: owner, leaseId, verifyOwner, send, now: () => clock })).sent, 1);
  assert.equal(sends, 2);
});

void test('400/403/404/409 require explicit review and cannot be silently rebased or auto-resubmitted', async () => {
  for (const status of [400, 403, 404, 409]) {
    const outbox = new OfflineOutbox(new IDBFactory());
    await outbox.enqueue(input(), clock);
    await outbox.claim(owner, requestId, leaseId, clock);
    await outbox.settle(owner, requestId, leaseId, { ok: false, status }, clock);
    let sends = 0;
    await syncOutbox({ outbox, ownerId: owner, leaseId, verifyOwner, now: () => clock + 10_000,
      send: () => { sends += 1; return Promise.resolve({ ok: true }); } });
    assert.equal(sends, 0);
    assert.equal((await outbox.list(owner, clock))[0]?.status, 'review');
    assert.equal(await outbox.retry(owner, requestId, clock + 1), true);
    const [retry] = await outbox.list(owner, clock + 1);
    assert.equal(retry?.body, input().body);
    assert.equal(retry?.version, 7);
  }
});

void test('a navigation or session change after a durable claim releases it without transmitting', async () => {
  const outbox = new OfflineOutbox(new IDBFactory());
  await outbox.enqueue(input(), clock);
  let checks = 0;
  let sends = 0;
  const result = await syncOutbox({ outbox, ownerId: owner, leaseId, verifyOwner, now: () => clock,
    isActive: () => { checks += 1; return checks < 3; },
    send: () => { sends += 1; return Promise.resolve({ ok: true }); } });
  assert.equal(result.stopped, 'inactive');
  assert.equal(sends, 0);
  assert.equal((await outbox.list(owner, clock))[0]?.status, 'queued');
});

void test('an untrusted error code cannot turn a rejected 4xx command into an automatic retry', async () => {
  const outbox = new OfflineOutbox(new IDBFactory());
  await outbox.enqueue(input(), clock);
  await outbox.claim(owner, requestId, leaseId, clock);
  await outbox.settle(owner, requestId, leaseId, { ok: false, status: 409, code: 'unexpected-code' }, clock);
  const [paused] = await outbox.list(owner, clock);
  assert.equal(paused?.status, 'review');
  assert.deepEqual(paused?.lastError, { status: 409 });
});

void test('seven-day expiry is visible, retains recovery bytes and blocks sending or reactivating the stale action', async () => {
  const outbox = new OfflineOutbox(new IDBFactory());
  await outbox.enqueue(input(), clock);
  const expiredAt = clock + outboxLifetimeMs + 1;
  const [expired] = await outbox.list(owner, expiredAt);
  assert.equal(expired?.status, 'review');
  assert.equal(expired?.lastError?.code, 'OUTBOX_EXPIRED');
  assert.equal(expired?.body, input().body);
  assert.equal(await outbox.retry(owner, requestId, expiredAt), false);
  assert.equal(await outbox.claim(owner, requestId, leaseId, expiredAt, true), null);
  await outbox.remove(owner, requestId);
  assert.equal((await outbox.list(owner, expiredAt)).length, 0);
});

void test('a clock reversal pauses recovery instead of automatically sending with invalid lease times', async () => {
  const outbox = new OfflineOutbox(new IDBFactory());
  await outbox.enqueue(input(), clock + 120_000);
  const [paused] = await outbox.list(owner, clock);
  assert.equal(paused?.lastError?.code, 'OUTBOX_CLOCK_CHANGED');
  assert.equal(await outbox.retry(owner, requestId, clock), false);
});

void test('unknown stored rows cannot change destination, owner, method, request identity or schema', async () => {
  for (const mutate of [
    (command: QueuedCommand) => ({ ...command, schema: 2 }),
    (command: QueuedCommand) => ({ ...command, path: '/auth/logout' }),
    (command: QueuedCommand) => ({ ...command, ownerId: other }),
    (command: QueuedCommand) => ({ ...command, method: 'DELETE' }),
    (command: QueuedCommand) => ({ ...command, body: JSON.stringify({ requestId: secondRequest, version: 7 }) }),
    (command: QueuedCommand) => ({ ...command, body: JSON.stringify({ requestId, version: 8 }) }),
    (command: QueuedCommand) => ({ ...command, headers: { Authorization: 'unexpected' } }),
  ]) {
    const factory = new IDBFactory();
    const outbox = new OfflineOutbox(factory, database);
    const { command } = await outbox.enqueue(input(), clock);
    await replaceStored(factory, mutate(command));
    let sends = 0;
    const result = await syncOutbox({ outbox, ownerId: owner, leaseId, verifyOwner, now: () => clock,
      send: () => { sends += 1; return Promise.resolve({ ok: true }); } });
    // A changed owner is not in this owner's index, and therefore is never selected either.
    assert.equal(result.stopped === 'storage' || result.remaining === 0, true);
    assert.equal(sends, 0);
  }
});

void test('failed acknowledgement storage retains the command for exact idempotent recovery', async () => {
  const outbox = new OfflineOutbox(new IDBFactory());
  await outbox.enqueue(input(), clock);
  const originalDelete = IDBObjectStore.prototype.delete;
  IDBObjectStore.prototype.delete = function () { throw new DOMException('Write failed', 'UnknownError'); };
  try {
    const result = await syncOutbox({ outbox, ownerId: owner, leaseId, verifyOwner, now: () => clock,
      send: () => Promise.resolve({ ok: true }) });
    assert.equal(result.stopped, 'storage');
    assert.equal(result.sent, 0);
  } finally { IDBObjectStore.prototype.delete = originalDelete; }
  const [remaining] = await outbox.list(owner, clock + 60_000);
  assert.equal(remaining?.status, 'queued');
  assert.equal(remaining?.body, input().body);
  assert.equal((await outbox.receipts(owner)).length, 0, 'Receipt insertion rolls back when command removal fails.');
});

void test('a committed acknowledgement survives process loss and blocks a replacement action until cleanup completes', async () => {
  const factory = new IDBFactory();
  const original = new OfflineOutbox(factory);
  await original.enqueue(input(), clock);
  await original.claim(owner, requestId, leaseId, clock);
  assert.equal(await original.settle(owner, requestId, leaseId, { ok: true }, clock + 1), true);
  const restarted = new OfflineOutbox(factory);
  assert.equal((await restarted.list(owner, clock + 2)).length, 0);
  const [receipt] = await restarted.receipts(owner);
  assert.equal(receipt?.command.body, input().body);
  assert.equal(receipt?.command.requestId, requestId);
  assert.equal(receipt?.confirmedAtMs, clock + 1);
  assert.equal((await restarted.enqueue(input(), clock + 2)).kind, 'conflict');
  const replacement = input({ body: JSON.stringify({ requestId: secondRequest, version: 8 }) });
  const conflict = await restarted.enqueue(replacement, clock + 2);
  assert.equal(conflict.kind, 'conflict');
  assert.equal(conflict.command.requestId, requestId);
  assert.equal(await restarted.removeReceipt(other, requestId), false);
  assert.equal((await restarted.receipts(owner)).length, 1);
  assert.equal(await restarted.removeReceipt(owner, requestId), true);
  assert.equal(await restarted.removeReceipt(owner, requestId), false);
  assert.equal((await restarted.enqueue(replacement, clock + 3)).kind, 'queued');
});

void test('receipt storage quota failure cannot delete the original exact retry command', async () => {
  const outbox = new OfflineOutbox(new IDBFactory());
  await outbox.enqueue(input(), clock);
  await outbox.claim(owner, requestId, leaseId, clock);
  const originalAdd = IDBObjectStore.prototype.add;
  IDBObjectStore.prototype.add = function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
    if (this.name === 'receipts') throw new DOMException('No space', 'QuotaExceededError');
    return originalAdd.call(this, value, key);
  };
  try { await assert.rejects(outbox.settle(owner, requestId, leaseId, { ok: true }, clock + 1)); }
  finally { IDBObjectStore.prototype.add = originalAdd; }
  assert.equal((await outbox.receipts(owner)).length, 0);
  const [retry] = await outbox.list(owner, clock + 2);
  assert.equal(retry?.body, input().body);
  assert.equal(retry?.status, 'sending');
  assert.equal(await outbox.settle(owner, requestId, leaseId, { ok: true }, clock + 3), true);
  assert.equal((await outbox.receipts(owner)).length, 1);
});

void test('the v1 database upgrades without deleting pending work and gains durable receipt storage', async () => {
  const seed = await new OfflineOutbox(new IDBFactory()).enqueue(input(), clock);
  const factory = new IDBFactory();
  const oldDatabase = await new Promise<IDBDatabase>((resolve, reject) => {
    const opening = factory.open(database, 1);
    opening.onupgradeneeded = () => {
      const commands = opening.result.createObjectStore('commands', { keyPath: 'key' });
      commands.createIndex('ownerId', 'ownerId');
      commands.createIndex('aggregateKey', 'aggregateKey', { unique: true });
    };
    opening.onsuccess = () => resolve(opening.result);
    opening.onerror = () => reject(new Error('Cannot create previous outbox version'));
  });
  await new Promise<void>((resolve, reject) => {
    const transaction = oldDatabase.transaction('commands', 'readwrite');
    transaction.objectStore('commands').add(seed.command);
    transaction.oncomplete = () => { oldDatabase.close(); resolve(); };
    transaction.onabort = () => { oldDatabase.close(); reject(new Error('Cannot seed previous outbox version')); };
  });
  const upgraded = new OfflineOutbox(factory, database);
  assert.equal((await upgraded.list(owner, clock))[0]?.body, input().body);
  await upgraded.claim(owner, requestId, leaseId, clock);
  await upgraded.settle(owner, requestId, leaseId, { ok: true }, clock + 1);
  assert.equal((await upgraded.receipts(owner)).length, 1);
});

void test('owner cleanup clears both queue and receipt records without touching another owner’s accepted action', async () => {
  const outbox = new OfflineOutbox(new IDBFactory());
  for (const ownerId of [owner, other]) {
    await outbox.enqueue(input({ ownerId }), clock);
    await outbox.claim(ownerId, requestId, leaseId, clock);
    await outbox.settle(ownerId, requestId, leaseId, { ok: true }, clock + 1);
  }
  await outbox.enqueue(routeInput(), clock + 2);
  await outbox.clearOwner(owner);
  assert.equal((await outbox.list(owner, clock + 2)).length, 0);
  assert.equal((await outbox.receipts(owner)).length, 0);
  assert.equal((await outbox.receipts(other)).length, 1);
});

void test('optional confirmed response JSON survives restart with its original bytes for cache recovery', async () => {
  const factory = new IDBFactory();
  const outbox = new OfflineOutbox(factory);
  const responseJson = `{ "id": "${visitId}", "status": "in_progress" }`;
  await outbox.enqueue(input(), clock);
  await outbox.claim(owner, requestId, leaseId, clock);
  await outbox.settle(owner, requestId, leaseId, { ok: true, responseJson }, clock + 1);
  const [receipt] = await new OfflineOutbox(factory).receipts(owner);
  assert.equal(receipt?.responseJson, responseJson);
  assert.equal(receipt?.command.body, input().body);
});

void test('malformed or oversized confirmed response JSON aborts acknowledgement and cannot erase the retry copy', async () => {
  for (const responseJson of ['{', JSON.stringify('x'.repeat(2 * 1024 * 1024)), JSON.stringify('é'.repeat(1024 * 1024))]) {
    const outbox = new OfflineOutbox(new IDBFactory());
    await outbox.enqueue(input(), clock);
    await outbox.claim(owner, requestId, leaseId, clock);
    await assert.rejects(outbox.settle(owner, requestId, leaseId, { ok: true, responseJson }, clock + 1));
    assert.equal((await outbox.receipts(owner)).length, 0);
    assert.equal((await outbox.list(owner, clock + 2))[0]?.body, input().body);
  }
});

void test('unknown persisted receipts are validated before recovery or a replacement enqueue', async () => {
  const factory = new IDBFactory();
  const outbox = new OfflineOutbox(factory, database);
  await outbox.enqueue(input(), clock);
  await outbox.claim(owner, requestId, leaseId, clock);
  await outbox.settle(owner, requestId, leaseId, { ok: true }, clock + 1);
  const [receipt] = await outbox.receipts(owner);
  assert.ok(receipt);
  await replaceStored(factory, { ...receipt, responseJson: '{' }, 'receipts');
  await assert.rejects(outbox.receipts(owner));
  await assert.rejects(outbox.enqueue(input(), clock + 2));
});

void test('failed post-ACK cleanup preserves proof and stops before a second aggregate is sent', async () => {
  for (const throws of [false, true]) {
    const outbox = new OfflineOutbox(new IDBFactory());
    await outbox.enqueue(input(), clock);
    await outbox.enqueue(routeInput(), clock + 1);
    const sent: string[] = [];
    const result = await syncOutbox({ outbox, ownerId: owner, leaseId, verifyOwner, now: () => clock + 1,
      send: (command) => { sent.push(command.requestId); return Promise.resolve({ ok: true, responseJson: '{}' }); },
      onConfirmed: async (command) => {
        assert.equal(command.requestId, requestId);
        assert.equal((await outbox.receipts(owner))[0]?.command.requestId, requestId);
        if (throws) throw new Error('Matched form cleanup failed');
        return false;
      },
    });
    assert.equal(result.stopped, 'storage');
    assert.equal(result.sent, 1);
    assert.deepEqual(sent, [requestId]);
    assert.equal((await outbox.receipts(owner)).length, 1);
    const [remaining] = await outbox.list(owner, clock + 1);
    assert.equal(remaining?.requestId, secondRequest);
    assert.equal(remaining?.attempts, 0);
  }
});

void test('successful post-ACK cleanup completes before the next aggregate is transmitted', async () => {
  const outbox = new OfflineOutbox(new IDBFactory());
  await outbox.enqueue(input(), clock);
  await outbox.enqueue(routeInput(), clock + 1);
  const events: string[] = [];
  const result = await syncOutbox({ outbox, ownerId: owner, leaseId, verifyOwner, now: () => clock + 1,
    send: (command) => { events.push(`send/${command.requestId}`); return Promise.resolve({ ok: true }); },
    onConfirmed: async (command) => {
      events.push(`cleanup/${command.requestId}`);
      assert.equal((await outbox.receipts(owner)).length, 1);
      return outbox.removeReceipt(owner, command.requestId);
    },
  });
  assert.equal(result.stopped, 'done');
  assert.equal(result.sent, 2);
  assert.deepEqual(events, [`send/${requestId}`, `cleanup/${requestId}`, `send/${secondRequest}`, `cleanup/${secondRequest}`]);
  assert.equal((await outbox.receipts(owner)).length, 0);
});

void test('an ACK whose lease is no longer current cannot trigger form cleanup', async () => {
  const outbox = new OfflineOutbox(new IDBFactory());
   await outbox.enqueue(input(), clock);
  let callbacks = 0;
  const result = await syncOutbox({ outbox, ownerId: owner, leaseId, verifyOwner, now: () => clock,
    send: async () => { await outbox.release(owner, requestId, leaseId, clock); return { ok: true }; },
    onConfirmed: () => { callbacks += 1; return Promise.resolve(true); },
  });
  assert.equal(result.stopped, 'storage');
  assert.equal(callbacks, 0);
  assert.equal((await outbox.list(owner, clock)).length, 1);
  assert.equal((await outbox.receipts(owner)).length, 0);
});
