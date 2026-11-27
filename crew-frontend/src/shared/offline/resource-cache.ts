import { z } from 'zod';
import { crewUserSchema, type CrewUser } from '../api/contracts';

const databaseName = 'mohd-crew-offline-resources';
export const RESOURCE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const maxRecordBytes = 2 * 1024 * 1024;
const maxOwnerBytes = 16 * 1024 * 1024;
const maxRecords = 100;
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const resourcePattern = new RegExp(`^/(?:auth/me|visits(?:/${uuid})?|routes(?:/${uuid})?)$`, 'i');
const identitySchema = z.object({
  key: z.literal('active'), ownerId: z.uuid(),
  user: crewUserSchema.extend({ name: z.string().max(300) }),
  verifiedAt: z.number().int().nonnegative(),
}).strict().refine((value) => value.ownerId === value.user.id);
const resourceSchema = z.object({
  key: z.string().max(200), ownerId: z.uuid(), path: z.string().max(150),
  savedAt: z.number().int().nonnegative(), body: z.string().max(maxRecordBytes),
}).strict().refine((value) => isCacheableCrewResource(value.path) && value.key === `${value.ownerId}:${value.path}`);

export function isCacheableCrewResource(path: string): boolean {
  return resourcePattern.test(path);
}

function result<T>(request: IDBRequest<T>): Promise<unknown> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => { const value: unknown = request.result; resolve(value); };
    request.onerror = () => reject(request.error ?? new Error('Offline storage request failed.'));
  });
}

function complete(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('Offline storage transaction aborted.'));
    transaction.onerror = () => reject(transaction.error ?? new Error('Offline storage transaction failed.'));
  });
}

function fresh(savedAt: number, now: number): boolean {
  return savedAt <= now && now - savedAt < RESOURCE_CACHE_TTL_MS;
}

/** Read-only API snapshots. Identity here is presentation metadata, never authorization. */
export class OfflineResources {
  private database: Promise<IDBDatabase> | undefined;

  constructor(private readonly factory: IDBFactory) {}

  private open(): Promise<IDBDatabase> {
    if (!this.database) {
      this.database = new Promise((resolve, reject) => {
        const request = this.factory.open(databaseName, 1);
        request.onupgradeneeded = () => {
          request.result.createObjectStore('resources', { keyPath: 'key' });
          request.result.createObjectStore('state', { keyPath: 'key' });
        };
        request.onsuccess = () => {
          const database = request.result;
          database.onversionchange = () => { database.close(); this.database = undefined; };
          resolve(database);
        };
        request.onerror = () => { this.database = undefined; reject(request.error ?? new Error('Offline storage is unavailable.')); };
        request.onblocked = () => { this.database = undefined; reject(new Error('Offline storage is blocked by another tab.')); };
      });
    }
    return this.database;
  }

  async rememberIdentity(user: CrewUser, now = Date.now()): Promise<void> {
    const identity = identitySchema.parse({ key: 'active', ownerId: user.id, user, verifiedAt: now });
    const database = await this.open();
    const transaction = database.transaction(['state', 'resources'], 'readwrite');
    const done = complete(transaction);
    // Attach rejection immediately even when parsing or quota errors abort a request.
    void done.catch(() => undefined);
    const state = transaction.objectStore('state');
    const prior = identitySchema.safeParse(await result(state.get('active')));
    try {
      if (!prior.success || prior.data.ownerId !== user.id) transaction.objectStore('resources').clear();
      state.put(identity);
    } catch (error) { transaction.abort(); throw error; }
    await done;
  }

  async identity(now = Date.now()): Promise<{ user: CrewUser; verifiedAt: number } | null> {
    const database = await this.open();
    const transaction = database.transaction('state', 'readonly');
    const parsed = identitySchema.safeParse(await result(transaction.objectStore('state').get('active')));
    return parsed.success && fresh(parsed.data.verifiedAt, now)
      ? { user: parsed.data.user, verifiedAt: parsed.data.verifiedAt } : null;
  }

  async save(ownerId: string, path: string, value: unknown, now = Date.now()): Promise<void> {
    z.uuid().parse(ownerId);
    if (!isCacheableCrewResource(path)) throw new Error('This API resource cannot be stored offline.');
    const body = JSON.stringify(value);
    if (typeof body !== 'string' || new TextEncoder().encode(body).byteLength > maxRecordBytes) {
      throw new Error('Offline resource exceeds the storage limit.');
    }
    const entry = resourceSchema.parse({ key: `${ownerId}:${path}`, ownerId, path, savedAt: now, body });
    const database = await this.open();
    const transaction = database.transaction(['state', 'resources'], 'readwrite');
    const done = complete(transaction);
    void done.catch(() => undefined);
    const active = identitySchema.safeParse(await result(transaction.objectStore('state').get('active')));
    if (!active.success || active.data.ownerId !== ownerId || !fresh(active.data.verifiedAt, now)) {
      await done;
      throw new Error('Offline resource has no current verified owner.');
    }
    const resources = transaction.objectStore('resources');
    const stored = await result(resources.getAll());
    const entries = z.array(z.unknown()).parse(stored);
    const valid = [];
    for (const candidate of entries) {
      const parsed = resourceSchema.safeParse(candidate);
      if (parsed.success && parsed.data.ownerId === ownerId && fresh(parsed.data.savedAt, now) && parsed.data.key !== entry.key) {
        valid.push(parsed.data);
      }
    }
    valid.sort((left, right) => left.savedAt - right.savedAt);
    let bytes = valid.reduce((sum, candidate) => sum + new TextEncoder().encode(candidate.body).byteLength, 0)
      + new TextEncoder().encode(body).byteLength;
    while (valid.length >= maxRecords || bytes > maxOwnerBytes) {
      const oldest = valid.shift();
      if (!oldest) break;
      bytes -= new TextEncoder().encode(oldest.body).byteLength;
    }
    // The store holds only the active owner's bounded, unexpired resources.
    try {
      resources.clear();
      for (const candidate of valid) resources.put(candidate);
      resources.put(entry);
    } catch (error) { transaction.abort(); throw error; }
    await done;
  }

  async read(ownerId: string, path: string, now = Date.now()): Promise<{ value: unknown; savedAt: number } | null> {
    if (!z.uuid().safeParse(ownerId).success || !isCacheableCrewResource(path)) return null;
    const database = await this.open();
    const transaction = database.transaction(['state', 'resources'], 'readonly');
    const active = identitySchema.safeParse(await result(transaction.objectStore('state').get('active')));
    if (!active.success || active.data.ownerId !== ownerId || !fresh(active.data.verifiedAt, now)) return null;
    const parsed = resourceSchema.safeParse(await result(transaction.objectStore('resources').get(`${ownerId}:${path}`)));
    if (!parsed.success || parsed.data.ownerId !== ownerId || parsed.data.path !== path || !fresh(parsed.data.savedAt, now)
      || new TextEncoder().encode(parsed.data.body).byteLength > maxRecordBytes) return null;
    try {
      const value: unknown = JSON.parse(parsed.data.body);
      return { value, savedAt: parsed.data.savedAt };
    } catch { return null; }
  }

  async forgetIdentity(ownerId?: string): Promise<void> {
    const database = await this.open();
    const transaction = database.transaction('state', 'readwrite');
    const done = complete(transaction);
    void done.catch(() => undefined);
    const store = transaction.objectStore('state');
    const active = identitySchema.safeParse(await result(store.get('active')));
    if (!ownerId || !active.success || active.data.ownerId === ownerId) store.delete('active');
    await done;
  }

  async remove(ownerId: string, path: string): Promise<void> {
    z.uuid().parse(ownerId);
    if (!isCacheableCrewResource(path)) throw new Error('This API resource cannot be stored offline.');
    const database = await this.open();
    const transaction = database.transaction('resources', 'readwrite');
    const done = complete(transaction);
    transaction.objectStore('resources').delete(`${ownerId}:${path}`);
    await done;
  }

  /** A fresh list invalidates detail snapshots that are no longer visible to its owner. */
  async reconcile(ownerId: string, resource: 'visits' | 'routes', visibleIds: readonly string[]): Promise<void> {
    z.uuid().parse(ownerId);
    const ids = new Set(z.array(z.uuid()).max(10_000).parse(visibleIds));
    const database = await this.open();
    const transaction = database.transaction(['state', 'resources'], 'readwrite');
    const done = complete(transaction);
    void done.catch(() => undefined);
    const active = identitySchema.safeParse(await result(transaction.objectStore('state').get('active')));
    if (!active.success || active.data.ownerId !== ownerId) { await done; return; }
    const request = transaction.objectStore('resources').openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      const raw: unknown = cursor.value;
      const parsed = resourceSchema.safeParse(raw);
      if (parsed.success && parsed.data.ownerId === ownerId && parsed.data.path.startsWith(`/${resource}/`)
        && !ids.has(parsed.data.path.slice(resource.length + 2))) cursor.delete();
      cursor.continue();
    };
    await done;
  }

  async clearOwner(ownerId: string): Promise<void> {
    z.uuid().parse(ownerId);
    const database = await this.open();
    const transaction = database.transaction(['state', 'resources'], 'readwrite');
    const done = complete(transaction);
    void done.catch(() => undefined);
    const resources = transaction.objectStore('resources');
    const cursor = resources.openCursor();
    cursor.onsuccess = () => {
      const current = cursor.result;
      if (!current) return;
      const raw: unknown = current.value;
      const parsed = resourceSchema.safeParse(raw);
      if (!parsed.success || parsed.data.ownerId === ownerId) current.delete();
      current.continue();
    };
    const state = transaction.objectStore('state');
    const active = identitySchema.safeParse(await result(state.get('active')));
    if (!active.success || active.data.ownerId === ownerId) state.delete('active');
    await done;
  }
}

let browserCache: OfflineResources | undefined;
export function cachedResources(): OfflineResources | null {
  if (typeof indexedDB === 'undefined') return null;
  browserCache ??= new OfflineResources(indexedDB);
  return browserCache;
}
