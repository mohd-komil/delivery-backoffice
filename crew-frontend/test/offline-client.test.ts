import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { z } from 'zod';
import { getCrewUser, request, signIn } from '../src/shared/api/client';
import { crewUserSchema, visitDetailSchema } from '../src/shared/api/contracts';
import { OfflineOutbox } from '../src/shared/offline/outbox';
import { cachedResources } from '../src/shared/offline/resource-cache';
import { activateOfflineOwner, reportOfflineStatus, suspendOfflineSending, synchronizeOffline } from '../src/shared/offline/runtime';

const owner = { id: 'a9de96f7-6137-4ab4-8222-38b4a9ec9650', name: 'DEMO crew A', role: 'crew' } as const;
const other = { id: '30241f92-3c0c-419b-8d4a-c04fb247800f', name: 'DEMO crew B', role: 'crew' } as const;
const visit = '08565396-8ab7-42f3-9b5a-cf2348fb0672';
const requestId = 'b901f3bc-e685-4654-9c1d-72fc63ff2833';
const actionPath = `/visits/${visit}/start`;
const readSchema = z.object({ visits: z.array(z.string()) }).strict();
const actionSchema = z.object({ accepted: z.literal(true) }).strict();
const exactBody = `{ "version": 7, "requestId": "${requestId}", "note": "Catania – Via Etnea" }`;
const action = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: exactBody };

function urlPath(url: RequestInfo | URL): string {
  return typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
}

void test('offline client preserves identity and durable command boundaries', { concurrency: false }, async (suite) => {
  const properties = new Map(['window', 'navigator', 'indexedDB'].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const factory = new IDBFactory();
  const connection = { onLine: true };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: new EventTarget() });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: connection });
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: factory });
  let now = 1_000;
  suite.mock.method(Date, 'now', () => now);
  const cache = cachedResources();
  assert.ok(cache);
  const outbox = new OfflineOutbox(factory);
  suite.beforeEach(async () => {
    now = 1_000;
    connection.onLine = true;
    activateOfflineOwner(null);
    suspendOfflineSending(false);
    reportOfflineStatus({ network: 'unknown', storageFailed: false });
    await cache.forgetIdentity();
    await outbox.clearOwner(owner.id);
    await outbox.clearOwner(other.id);
    await cache.rememberIdentity(owner, now);
    activateOfflineOwner(owner.id);
  });

  try {
    await suite.test('GET falls back to the active owner snapshot on network failure, with stale data marked', async (t) => {
      await cache.save(owner.id, '/visits', { visits: ['saved visit A'] }, now);
      const upstream = t.mock.method(globalThis, 'fetch', (_url: RequestInfo | URL, init?: RequestInit) => {
        assert.equal(new Headers(init?.headers).get('X-Crew-Participant-Id'), owner.id);
        return Promise.reject(new Error('Offline'));
      });
      const result = await request('/visits', readSchema);
      assert.deepEqual(result, { ok: true, data: { visits: ['saved visit A'] }, offline: true, savedAt: now });
      assert.equal(upstream.mock.callCount(), 1);
    });

    await suite.test('sign-in persists the second participant before a reload and never exposes the previous cache', async (t) => {
      await cache.save(owner.id, '/visits', { visits: ['private visit A'] }, now);
      await cache.save(owner.id, '/routes', { routes: ['private route A'] }, now);
      await cache.save(owner.id, `/visits/${visit}`, { name: 'private visit details A' }, now);
      await outbox.enqueue({ ownerId: owner.id, path: actionPath, method: 'POST', body: exactBody }, now);
      t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL) => {
        if (!urlPath(url).endsWith('/auth/login')) throw new Error('Synthetic outage');
        assert.equal(await cache.identity(now), null);
        return Response.json(other, { status: 201 });
      });
      assert.deepEqual(await signIn('b@example.test', 'synthetic-password'), { ok: true, data: other });

      activateOfflineOwner(null); // The login page navigates with a fresh application runtime.
      assert.deepEqual(await getCrewUser(new AbortController().signal), { ok: true, data: other, offline: true, savedAt: now });
      assert.equal(await cache.read(owner.id, '/visits', now), null);
      assert.equal(await cache.read(owner.id, '/routes', now), null);
      assert.equal(await cache.read(other.id, `/visits/${visit}`, now), null);
      assert.equal((await request('/visits', readSchema)).ok, false);
      assert.equal((await outbox.list(other.id, now)).length, 0);
      assert.equal((await outbox.list(owner.id, now))[0]?.body, exactBody);
      await cache.save(other.id, '/visits', { visits: ['private visit B'] }, now);
      assert.deepEqual(await request('/visits', readSchema),
        { ok: true, data: { visits: ['private visit B'] }, offline: true, savedAt: now });
    });

    await suite.test('an indeterminate login leaves no previous participant available offline', async (t) => {
      await cache.save(owner.id, '/visits', { visits: ['private visit A'] }, now);
      t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL) => {
        if (urlPath(url).endsWith('/auth/login')) assert.equal(await cache.identity(now), null);
        throw new Error('Synthetic outage before a login response was read');
      });
      assert.equal((await signIn('b@example.test', 'synthetic-password')).ok, false);
      activateOfflineOwner(null);
      assert.equal((await getCrewUser(new AbortController().signal)).ok, false);
      assert.equal(await cache.identity(now), null);
    });

    for (const status of [200, 401]) {
      await suite.test(`an old /auth/me ${status} cannot overwrite the next tab's persisted identity`, async (t) => {
        const reply = Promise.withResolvers<Response>();
        const sent = Promise.withResolvers<void>();
        t.mock.method(globalThis, 'fetch', () => {
          sent.resolve();
          return reply.promise;
        });
        const reading = getCrewUser(new AbortController().signal);
        await sent.promise;
        // A second application context has moved on, without delivering a broadcast yet.
        const revision = randomUUID();
        await cache.beginSignIn(revision);
        assert.equal(await cache.finishSignIn(revision, other, now), true);
        reply.resolve(Response.json(status === 200 ? owner : { code: 'SESSION_EXPIRED' }, { status }));
        assert.deepEqual(await reading, { ok: false, status: 401, code: 'CREW_ACCOUNT_CHANGED' });
        assert.equal((await cache.identity(now))?.user.id, other.id);
      });
    }

    await suite.test('401 never falls back to private cached data and does not authenticate from local metadata', async (t) => {
      await cache.save(owner.id, '/visits', { visits: ['private visit A'] }, now);
      t.mock.method(globalThis, 'fetch', () => Promise.resolve(Response.json({ code: 'SESSION_EXPIRED' }, { status: 401 })));
      assert.deepEqual(await request('/visits', readSchema), { ok: false, status: 401, code: 'SESSION_EXPIRED' });
      assert.equal(await cache.identity(now), null);
    });

    await suite.test('an in-flight response from A cannot reach B or enter B’s offline cache', async (t) => {
      let finish: ((response: Response) => void) | undefined;
      let started: (() => void) | undefined;
      const ready = new Promise<void>((resolve) => { started = resolve; });
      t.mock.method(globalThis, 'fetch', (_url: RequestInfo | URL, init?: RequestInit) => {
        assert.equal(new Headers(init?.headers).get('X-Crew-Participant-Id'), owner.id);
        started?.();
        return new Promise<Response>((resolve) => { finish = resolve; });
      });
      const reading = request('/visits', readSchema);
      await ready;
      activateOfflineOwner(other.id);
      await cache.rememberIdentity(other, now);
      assert.ok(finish);
      finish(Response.json({ visits: ['private visit A'] }));
      assert.deepEqual(await reading, { ok: false, status: 401, code: 'CREW_ACCOUNT_CHANGED' });
      assert.equal(await cache.read(other.id, '/visits', now), null);
      assert.equal((await cache.identity(now))?.user.id, other.id);
    });

    await suite.test('a completed network read is still discarded if its owner changes while device identity is loading', async (t) => {
      let release: (() => void) | undefined;
      let reached: (() => void) | undefined;
      const paused = new Promise<void>((resolve) => { release = resolve; });
      const ready = new Promise<void>((resolve) => { reached = resolve; });
      const identity = cache.identity.bind(cache);
      let first = true;
      t.mock.method(cache, 'identity', async (time?: number) => {
        if (first) { first = false; reached?.(); await paused; }
        return identity(time);
      });
      t.mock.method(globalThis, 'fetch', () => Promise.resolve(Response.json({ visits: ['private visit A'] })));
      const reading = request('/visits', readSchema);
      await ready;
      activateOfflineOwner(other.id);
      await cache.rememberIdentity(other, now);
      assert.ok(release);
      release();
      assert.deepEqual(await reading, { ok: false, status: 401, code: 'CREW_ACCOUNT_CHANGED' });
      assert.equal(await cache.read(other.id, '/visits', now), null);
    });

    await suite.test('a stale /auth/me response cannot reactivate a former account after asynchronous device lookup', async (t) => {
      let release: (() => void) | undefined;
      let reached: (() => void) | undefined;
      const paused = new Promise<void>((resolve) => { release = resolve; });
      const ready = new Promise<void>((resolve) => { reached = resolve; });
      const identity = cache.identity.bind(cache);
      let first = true;
      t.mock.method(cache, 'identity', async (time?: number) => {
        if (first) { first = false; reached?.(); await paused; }
        return identity(time);
      });
      t.mock.method(globalThis, 'fetch', () => Promise.resolve(Response.json(owner)));
      const reading = request('/auth/me', crewUserSchema);
      await ready;
      activateOfflineOwner(other.id);
      await cache.rememberIdentity(other, now);
      assert.ok(release);
      release();
      assert.deepEqual(await reading, { ok: false, status: 401, code: 'CREW_ACCOUNT_CHANGED' });
      assert.equal((await cache.identity(now))?.user.id, other.id);
    });

    await suite.test('a lost response keeps the exact command, waits for backoff and retries its original bytes', async (t) => {
      const received: string[] = [];
      const effects = new Set<string>();
      t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL, init?: RequestInit) => {
        if (urlPath(url).endsWith('/auth/me')) return Response.json(owner);
        assert.equal(urlPath(url), `/api/crew${actionPath}`);
        assert.equal(init?.method, 'POST');
        assert.equal(init?.body, exactBody);
        assert.equal(new Headers(init.headers).get('X-Crew-Participant-Id'), owner.id);
        const [saved] = await new OfflineOutbox(factory).list(owner.id, now);
        assert.equal(saved?.body, exactBody);
        assert.equal(saved?.status, 'sending');
        received.push(String(init.body));
        effects.add(requestId);
        if (received.length === 1) throw new Error('Response lost after the server committed');
        return Response.json({ accepted: true });
      });
      assert.deepEqual(await request(actionPath, actionSchema, action), { ok: false, status: 0, code: 'OFFLINE_QUEUED' });
      assert.equal((await outbox.list(owner.id, now))[0]?.body, exactBody);
      await request(actionPath, actionSchema, action);
      assert.equal(received.length, 1);
      now += 1_000;
      assert.deepEqual(await request(actionPath, actionSchema, action), { ok: true, data: { accepted: true } });
      assert.deepEqual(received, [exactBody, exactBody]);
      assert.equal(effects.size, 1);
      assert.equal((await outbox.list(owner.id, now)).length, 0);
    });

    await suite.test('an account switched in the cookie is freshly detected before sending the saved action', async (t) => {
      const upstream = t.mock.method(globalThis, 'fetch', (url: RequestInfo | URL) => {
        assert.equal(urlPath(url), '/api/crew/auth/me');
        return Promise.resolve(Response.json(other));
      });
      assert.deepEqual(await request(actionPath, actionSchema, action), { ok: false, status: 403, code: 'CREW_ACCOUNT_CHANGED' });
      assert.equal(upstream.mock.callCount(), 1);
      const [saved] = await outbox.list(owner.id, now);
      assert.equal(saved?.body, exactBody);
      assert.equal(saved?.attempts, 0);
      assert.equal((await outbox.list(other.id, now)).length, 0);
    });

    await suite.test('offline clicks persist first and make no authentication or mutation request', async (t) => {
      connection.onLine = false;
      const upstream = t.mock.method(globalThis, 'fetch', () => Promise.reject(new Error('Unexpected network request')));
      assert.deepEqual(await request(actionPath, actionSchema, action), { ok: false, status: 0, code: 'OFFLINE_QUEUED' });
      const [saved] = await outbox.list(owner.id, now);
      assert.equal(saved?.body, exactBody);
      assert.equal(saved?.status, 'queued');
      assert.equal(upstream.mock.callCount(), 0);
    });

    await suite.test('reconnect synchronization validates the real visit contract before acknowledging and deleting a queued action', async (t) => {
      connection.onLine = false;
      assert.deepEqual(await request(actionPath, visitDetailSchema, action), { ok: false, status: 0, code: 'OFFLINE_QUEUED' });
      connection.onLine = true;
      const accepted = visitDetailSchema.parse({
        id: visit, pickingName: 'DEMO/CATANIA/OFFLINE', startsAt: '2026-11-23T08:00:00Z', endsAt: '2026-11-23T09:00:00Z',
        status: 'in_progress', confirmationStatus: 'customer_confirmed',
        destination: { address: 'Via Etnea 397', city: 'Catania', country: 'IT' }, crews: [], vehicles: [],
        version: 8, responsibleParticipant: { id: owner.id, name: owner.name }, canFinish: true, canStart: false,
        scopeReviewReason: null, workScope: null, actualStartedAt: '2026-11-23T08:01:00Z', unfinishedChecklistCount: 0,
        customer: { name: 'DEMO customer', contact: null, phones: [] },
        instructions: { floor: null, elevator: 'unknown', access: null, parking: null, restrictions: null, notes: null },
        items: [], tasks: [],
      });
      let sends = 0;
      t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL, init?: RequestInit) => {
        if (urlPath(url).endsWith('/auth/me')) return Response.json(owner);
        sends += 1;
        assert.equal(init?.body, exactBody);
        assert.equal(new Headers(init.headers).get('X-Crew-Participant-Id'), owner.id);
        assert.equal((await outbox.list(owner.id, now))[0]?.status, 'sending');
        return Response.json(accepted);
      });
      await synchronizeOffline(owner.id);
      assert.equal(sends, 1);
      assert.equal((await outbox.list(owner.id, now)).length, 0);
    });

    await suite.test('a fresh 401 pauses the saved command visibly without attempting its mutation', async (t) => {
      const upstream = t.mock.method(globalThis, 'fetch', (url: RequestInfo | URL) => {
        assert.equal(urlPath(url), '/api/crew/auth/me');
        return Promise.resolve(Response.json({ code: 'SESSION_EXPIRED' }, { status: 401 }));
      });
      assert.deepEqual(await request(actionPath, actionSchema, action), { ok: false, status: 401, code: 'SESSION_EXPIRED' });
      const [saved] = await outbox.list(owner.id, now);
      assert.equal(saved?.status, 'auth');
      assert.equal(saved?.body, exactBody);
      assert.equal(saved?.attempts, 0);
      assert.equal(upstream.mock.callCount(), 1);
    });

    await suite.test('a storage quota failure blocks even the first authentication request and never claims the action was saved', async (t) => {
      const upstream = t.mock.method(globalThis, 'fetch', () => Promise.reject(new Error('Unexpected network request')));
      const originalAdd = IDBObjectStore.prototype.add;
      IDBObjectStore.prototype.add = function () { throw new DOMException('No space', 'QuotaExceededError'); };
      try {
        assert.deepEqual(await request(actionPath, actionSchema, action), { ok: false, status: 0, code: 'OFFLINE_STORAGE_FAILED' });
        assert.equal(upstream.mock.callCount(), 0);
      } finally { IDBObjectStore.prototype.add = originalAdd; }
      assert.equal((await outbox.list(owner.id, now)).length, 0);
    });

    await suite.test('malformed 200 success remains ambiguous and keeps durable recovery bytes', async (t) => {
      t.mock.method(globalThis, 'fetch', (url: RequestInfo | URL) => Promise.resolve(
        urlPath(url).endsWith('/auth/me') ? Response.json(owner) : Response.json({ accepted: 'invalid' }),
      ));
      assert.deepEqual(await request(actionPath, actionSchema, action), { ok: false, status: 0, code: 'OFFLINE_QUEUED' });
      const [saved] = await outbox.list(owner.id, now);
      assert.equal(saved?.body, exactBody);
      assert.equal(saved?.status, 'queued');
      assert.equal(saved?.lastError?.status, 502);
    });

    await suite.test('an initial successful /auth/me caches a validated identity for the same owner', async (t) => {
      t.mock.method(globalThis, 'fetch', () => Promise.resolve(Response.json(owner)));
      assert.deepEqual(await request('/auth/me', crewUserSchema), { ok: true, data: owner });
      assert.equal((await cache.identity(now))?.user.id, owner.id);
    });
  } finally {
    activateOfflineOwner(null);
    suspendOfflineSending(false);
    for (const [name, descriptor] of properties) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
});
