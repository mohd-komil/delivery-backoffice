const databaseName = 'mohd-crew-private-drafts';
const storeName = 'reports';
export const privateDraftLifetimeMs = 7 * 24 * 60 * 60 * 1000;
export const draftSessionEndedEvent = 'crew-draft-session-ended';
export const draftSessionResumedEvent = 'crew-draft-session-resumed';
const operations = new WeakMap<IDBFactory, Promise<unknown>>();

type StoredDraft = { key: string; ownerId: string; updatedAt: number; value: unknown };

function envelope(value: unknown): StoredDraft | null {
  if (typeof value !== 'object' || value === null || !('key' in value) || typeof value.key !== 'string'
    || !('ownerId' in value) || typeof value.ownerId !== 'string' || !('updatedAt' in value)
    || typeof value.updatedAt !== 'number' || !Number.isFinite(value.updatedAt) || !('value' in value)) return null;
  return { key: value.key, ownerId: value.ownerId, updatedAt: value.updatedAt, value: value.value };
}

async function database(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(databaseName, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      const store = db.createObjectStore(storeName, { keyPath: 'key' });
      store.createIndex('ownerId', 'ownerId');
    };
    request.onerror = () => reject(new Error('Draft storage unavailable'));
    request.onblocked = () => reject(new Error('Draft storage blocked'));
    request.onsuccess = () => resolve(request.result);
  });
}

/** No sessions, credentials or API responses enter this database. Payloads need slice-level validation. */
export class PrivateDrafts {
  constructor(private readonly factory: IDBFactory) {}

  private transaction<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore, set: (value: T) => void) => void): Promise<T> {
    const previous = operations.get(this.factory) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(() => this.execute(mode, operation));
    operations.set(this.factory, next);
    return next;
  }

  private async execute<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore, set: (value: T) => void) => void): Promise<T> {
    const db = await database(this.factory);
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      let result: T;
      let assigned = false;
      tx.oncomplete = () => { db.close(); if (assigned) resolve(result); else reject(new Error('Draft read failed')); };
      tx.onabort = tx.onerror = () => { db.close(); reject(new Error('Draft storage failed')); };
      try { operation(tx.objectStore(storeName), (value) => { result = value; assigned = true; }); }
      catch { tx.abort(); }
    });
  }

  read(ownerId: string, visitId: string, now = Date.now()): Promise<unknown> {
    return this.transaction<unknown>('readwrite', (store, set) => {
      const request = store.get(`${ownerId}/${visitId}`);
      request.onsuccess = () => {
        const raw: unknown = request.result;
        const found = envelope(raw);
        if (!found || found.ownerId !== ownerId || found.key !== `${ownerId}/${visitId}`) { set(null); return; }
        if (now - found.updatedAt > privateDraftLifetimeMs || found.updatedAt > now + 60000) {
          store.delete(found.key); set(null); return;
        }
        set(found.value);
      };
    });
  }

  save(ownerId: string, visitId: string, value: unknown, now = Date.now()) {
    return this.transaction<boolean>('readwrite', (store, set) => {
      // Delete only expired entries, never another unsent report to make space.
      const cursor = store.openCursor();
      cursor.onsuccess = () => {
        const current = cursor.result;
        if (!current) return;
        const raw: unknown = current.value;
        const found = envelope(raw);
        if (found && now - found.updatedAt > privateDraftLifetimeMs) current.delete();
        current.continue();
      };
      store.put({ key: `${ownerId}/${visitId}`, ownerId, updatedAt: now, value } satisfies StoredDraft);
      set(true);
    });
  }

  remove(ownerId: string, visitId: string) {
    return this.transaction<boolean>('readwrite', (store, set) => { store.delete(`${ownerId}/${visitId}`); set(true); });
  }

  removeIf(ownerId: string, visitId: string, matches: (value: unknown) => boolean) {
    return this.transaction<boolean>('readwrite', (store, set) => {
      const request = store.get(`${ownerId}/${visitId}`);
      request.onsuccess = () => {
        const raw: unknown = request.result;
        const found = envelope(raw);
        const matched = found !== null && found.ownerId === ownerId && matches(found.value);
        if (matched) store.delete(`${ownerId}/${visitId}`);
        set(matched);
      };
    });
  }

  clearOwner(ownerId: string) {
    return this.transaction<boolean>('readwrite', (store, set) => {
      const cursor = store.index('ownerId').openCursor(ownerId);
      cursor.onsuccess = () => { const current = cursor.result; if (current) { current.delete(); current.continue(); } };
      set(true);
    });
  }
}

export function deviceDrafts() { return typeof indexedDB === 'undefined' ? null : new PrivateDrafts(indexedDB); }
