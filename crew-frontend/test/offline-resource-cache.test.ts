import assert from 'node:assert/strict';
import test from 'node:test';
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { OfflineResources, RESOURCE_CACHE_TTL_MS, isCacheableCrewResource } from '../src/shared/offline/resource-cache';

const owner = 'a9de96f7-6137-4ab4-8222-38b4a9ec9650';
const other = '30241f92-3c0c-419b-8d4a-c04fb247800f';
const visit = '08565396-8ab7-42f3-9b5a-cf2348fb0672';
const user = { id: owner, name: 'Crew Catania', role: 'crew' } as const;
const now = 1_000_000;

async function replaceEntry(factory: IDBFactory, value: unknown): Promise<void> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open('mohd-crew-offline-resources', 1);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction('resources', 'readwrite');
    transaction.objectStore('resources').put(value);
    transaction.oncomplete = () => { database.close(); resolve(); };
    transaction.onabort = () => { database.close(); reject(transaction.error); };
  });
}

void test('only exact, bounded read endpoints can be cached', () => {
  for (const path of ['/auth/me', '/visits', '/routes', `/visits/${visit}`, `/routes/${visit}`]) assert.equal(isCacheableCrewResource(path), true);
  for (const path of ['/auth/login', '/auth/logout', '/api/visits', '/visits?all=true', '/visits/', '/visits/not-a-uuid',
    `/visits/${visit}/documents`, `/routes/${visit}/depart`, 'https://example.org/visits', '//example.org/visits', '/visits#test']) {
    assert.equal(isCacheableCrewResource(path), false, path);
  }
});

void test('a restarted app reads only the active owner snapshot and timestamp', async () => {
  const factory = new IDBFactory();
  const cache = new OfflineResources(factory);
  await assert.rejects(cache.save(owner, '/visits', { visits: [] }, now), /verified owner/);
  await cache.rememberIdentity(user, now);
  await cache.save(owner, '/visits', { visits: [{ id: visit }] }, now + 1);
  const restarted = new OfflineResources(factory);
  assert.deepEqual(await restarted.identity(now + 2), { user, verifiedAt: now });
  assert.deepEqual(await restarted.read(owner, '/visits', now + 2), { value: { visits: [{ id: visit }] }, savedAt: now + 1 });
  assert.equal(await restarted.read(other, '/visits', now + 2), null);
});

void test('snapshot and remembered identity expire after 24 hours and reject future timestamps', async () => {
  const cache = new OfflineResources(new IDBFactory());
  await cache.rememberIdentity(user, now);
  await cache.save(owner, '/routes', { routes: [] }, now);
  assert.ok(await cache.read(owner, '/routes', now + RESOURCE_CACHE_TTL_MS - 1));
  assert.equal(await cache.read(owner, '/routes', now + RESOURCE_CACHE_TTL_MS), null);
  assert.equal(await cache.identity(now + RESOURCE_CACHE_TTL_MS), null);
  assert.equal(await cache.identity(now - 1), null);
  assert.equal(await cache.read(owner, '/routes', now - 1), null);
});

void test('switching accounts removes read snapshots and rejects late old-account writes', async () => {
  const cache = new OfflineResources(new IDBFactory());
  await cache.rememberIdentity(user, now);
  await cache.save(owner, '/visits', { private: true }, now);
  await cache.rememberIdentity({ ...user, id: other }, now + 1);
  assert.equal(await cache.read(owner, '/visits', now + 2), null);
  await assert.rejects(cache.save(owner, '/visits', { late: true }, now + 2), /verified owner/);
  await cache.save(other, '/routes', { routes: [] }, now + 2);
  await cache.clearOwner(owner);
  assert.ok(await cache.read(other, '/routes', now + 3));
  await cache.clearOwner(other);
  assert.equal(await cache.identity(now + 4), null);
  assert.equal(await cache.read(other, '/routes', now + 4), null);
});

void test('only 100 recent resources remain, and oversize records do not replace a snapshot', async () => {
  const cache = new OfflineResources(new IDBFactory());
  await cache.rememberIdentity(user, now);
  const path = (index: number) => `/visits/${index.toString(16).padStart(8, '0')}-8ab7-42f3-9b5a-cf2348fb0672`;
  for (let index = 0; index < 101; index += 1) await cache.save(owner, path(index), { index }, now + index);
  assert.equal(await cache.read(owner, path(0), now + 102), null);
  assert.ok(await cache.read(owner, path(100), now + 102));
  await assert.rejects(cache.save(owner, path(100), 'x'.repeat(2 * 1024 * 1024), now + 103), /storage limit/);
  assert.deepEqual((await cache.read(owner, path(100), now + 104))?.value, { index: 100 });
});

void test('quota failure is reported and an existing snapshot is preserved atomically', async () => {
  const cache = new OfflineResources(new IDBFactory());
  await cache.rememberIdentity(user, now);
  await cache.save(owner, '/visits', { visits: [visit] }, now);
  const originalPut = IDBObjectStore.prototype.put;
  try {
    IDBObjectStore.prototype.put = function () { throw new DOMException('Full device storage', 'QuotaExceededError'); };
    await assert.rejects(cache.save(owner, '/visits', { visits: [] }, now + 1), { name: 'QuotaExceededError' });
  } finally { IDBObjectStore.prototype.put = originalPut; }
  assert.deepEqual((await cache.read(owner, '/visits', now + 2))?.value, { visits: [visit] });
});

void test('forgetting a different owner does not unlock or erase the active identity', async () => {
  const cache = new OfflineResources(new IDBFactory());
  await cache.rememberIdentity(user, now);
  await cache.forgetIdentity(other);
  assert.deepEqual((await cache.identity(now + 1))?.user, user);
  await cache.forgetIdentity(owner);
  assert.equal(await cache.identity(now + 1), null);
});

void test('malformed local snapshot bodies, metadata and owner fields are never trusted on read', async () => {
  const factory = new IDBFactory();
  const cache = new OfflineResources(factory);
  await cache.rememberIdentity(user, now);
  const envelope = { key: `${owner}:/visits`, ownerId: owner, path: '/visits', savedAt: now, body: '{"visits":[]}' };
  for (const invalid of [{ ...envelope, body: '{broken' }, { ...envelope, ownerId: other },
    { ...envelope, path: '/documents/private' }, { ...envelope, savedAt: '2026-11-23' }, { ...envelope, extra: 'unexpected' }]) {
    await replaceEntry(factory, invalid);
    assert.equal(await cache.read(owner, '/visits', now + 1), null);
  }
});

void test('confirmed revocation and a fresh list remove detail snapshots without crossing owners or resource types', async () => {
  const cache = new OfflineResources(new IDBFactory());
  await cache.rememberIdentity(user, now);
  await cache.save(owner, `/visits/${visit}`, { id: visit }, now);
  await cache.save(owner, `/routes/${visit}`, { id: visit }, now);
  await cache.remove(other, `/visits/${visit}`);
  assert.ok(await cache.read(owner, `/visits/${visit}`, now + 1));
  await cache.reconcile(other, 'visits', []);
  assert.ok(await cache.read(owner, `/visits/${visit}`, now + 1));
  await cache.reconcile(owner, 'visits', [visit]);
  assert.ok(await cache.read(owner, `/visits/${visit}`, now + 1));
  await cache.reconcile(owner, 'visits', []);
  assert.equal(await cache.read(owner, `/visits/${visit}`, now + 1), null);
  assert.ok(await cache.read(owner, `/routes/${visit}`, now + 1));
  await cache.remove(owner, `/routes/${visit}`);
  assert.equal(await cache.read(owner, `/routes/${visit}`, now + 1), null);
});

void test('revoked details are removed atomically and a fresh list reconciles only its own resource', async () => {
  const cache = new OfflineResources(new IDBFactory());
  await cache.rememberIdentity(user, now);
  await cache.save(owner, `/visits/${visit}`, { private: 'visit' }, now);
  await cache.save(owner, `/routes/${visit}`, { private: 'route' }, now);
  await cache.save(owner, '/visits', { visits: [] }, now);
  await cache.remove(other, `/visits/${visit}`);
  assert.ok(await cache.read(owner, `/visits/${visit}`, now + 1));
  await cache.reconcile(owner, 'visits', []);
  assert.equal(await cache.read(owner, `/visits/${visit}`, now + 1), null);
  assert.ok(await cache.read(owner, '/visits', now + 1));
  assert.ok(await cache.read(owner, `/routes/${visit}`, now + 1));
  await cache.reconcile(owner, 'routes', [visit]);
  assert.ok(await cache.read(owner, `/routes/${visit}`, now + 1));
  await cache.remove(owner, `/routes/${visit}`);
  assert.equal(await cache.read(owner, `/routes/${visit}`, now + 1), null);
});
