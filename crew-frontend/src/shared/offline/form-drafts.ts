import { z } from 'zod';

const databaseName = 'mohd-crew-action-drafts';
const storeName = 'forms';
export const formDraftLifetimeMs = 7 * 24 * 60 * 60 * 1000;
const operations = new WeakMap<IDBFactory, Promise<unknown>>();
const photoSchema = z.object({
  blob: z.instanceof(Blob).refine((blob) => blob.size > 0 && blob.size <= 5 * 1024 * 1024 && ['image/jpeg', 'image/png'].includes(blob.type)),
  name: z.string().min(1).max(255).regex(/\.(jpe?g|png)$/iu),
  lastModified: z.number().finite().nonnegative(),
}).strict();
export const formDraftSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('issue'), type: z.string().max(32), description: z.string().max(2000), itemId: z.number().int().positive().nullable(), photo: photoSchema.nullable() }).strict(),
  z.object({ kind: z.literal('attemptFailure'), reason: z.string().max(2000) }).strict(),
]);
export type FormDraft = z.infer<typeof formDraftSchema>;
export type IssueFormDraft = Extract<FormDraft, { kind: 'issue' }>;
export type AttemptFormDraft = Extract<FormDraft, { kind: 'attemptFailure' }>;
const recordSchema = z.object({
  key: z.string(), ownerId: z.string().uuid(), visitId: z.string().uuid(), updatedAt: z.number().finite().nonnegative(), value: formDraftSchema,
  revision: z.number().int().nonnegative().default(0),
  pending: z.object({ requestId: z.string().uuid(), revision: z.number().int().nonnegative() }).strict().nullable().default(null),
}).strict();

function scope(ownerId: string, visitId: string, kind: FormDraft['kind']) {
  z.string().uuid().parse(ownerId);
  z.string().uuid().parse(visitId);
  return JSON.stringify([ownerId, visitId, kind]);
}

function openDatabase(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(databaseName, 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(storeName, { keyPath: 'key' });
      store.createIndex('ownerId', 'ownerId');
    };
    request.onerror = request.onblocked = () => reject(new Error('Form draft storage unavailable'));
    request.onsuccess = () => resolve(request.result);
  });
}

/** Private unsent form input only; reading a draft never sends an API command. */
export class FormDrafts {
  constructor(private readonly factory: IDBFactory) {}

  private transaction<T>(operation: (store: IDBObjectStore, set: (result: T) => void) => void): Promise<T> {
    const previous = operations.get(this.factory) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(async () => {
      const database = await openDatabase(this.factory);
      return new Promise<T>((resolve, reject) => {
        const tx = database.transaction(storeName, 'readwrite');
        let result: T;
        let assigned = false;
        tx.oncomplete = () => { database.close(); if (assigned) resolve(result); else reject(new Error('Form draft read failed')); };
        tx.onabort = tx.onerror = () => { database.close(); reject(new Error('Form draft storage failed')); };
        try { operation(tx.objectStore(storeName), (value) => { result = value; assigned = true; }); }
        catch { tx.abort(); }
      });
    });
    operations.set(this.factory, next);
    return next;
  }

  read(ownerId: string, visitId: string, kind: FormDraft['kind'], now = Date.now()): Promise<FormDraft | null> {
    const key = scope(ownerId, visitId, kind);
    return this.transaction((store, set) => {
      const request = store.get(key);
      request.onsuccess = () => {
        const raw: unknown = request.result;
        const parsed = recordSchema.safeParse(raw);
        if (!parsed.success || parsed.data.key !== key || parsed.data.ownerId !== ownerId || parsed.data.visitId !== visitId
          || parsed.data.value.kind !== kind || now - parsed.data.updatedAt > formDraftLifetimeMs || parsed.data.updatedAt > now + 60000) {
          if (raw !== undefined) store.delete(key);
          set(null); return;
        }
        set(parsed.data.value);
      };
    });
  }

  save(ownerId: string, visitId: string, draft: FormDraft, now = Date.now()): Promise<boolean> {
    const value = formDraftSchema.parse(draft);
    const key = scope(ownerId, visitId, value.kind);
    if (!Number.isFinite(now) || now < 0) return Promise.reject(new Error('Invalid form draft time'));
    return this.transaction((store, set) => {
      const cursor = store.openCursor();
      cursor.onsuccess = () => {
        const current = cursor.result;
        if (!current) return;
        const raw: unknown = current.value;
        const entry = recordSchema.safeParse(raw);
        if (entry.success && now - entry.data.updatedAt > formDraftLifetimeMs) current.delete();
        current.continue();
      };
      const existing = store.get(key);
      existing.onsuccess = () => {
        const raw: unknown = existing.result;
        const previous = recordSchema.safeParse(raw);
        const valid = previous.success && previous.data.key === key && previous.data.ownerId === ownerId
          && previous.data.visitId === visitId && previous.data.value.kind === value.kind
          && now - previous.data.updatedAt <= formDraftLifetimeMs && previous.data.updatedAt <= now + 60000;
        store.put({ key, ownerId, visitId, value, updatedAt: now,
          revision: valid ? previous.data.revision + 1 : 1, pending: valid ? previous.data.pending : null });
        set(true);
      };
    });
  }

  markPending(ownerId: string, visitId: string, kind: FormDraft['kind'], requestId: string): Promise<boolean> {
    const key = scope(ownerId, visitId, kind);
    z.string().uuid().parse(requestId);
    return this.transaction((store, set) => {
      const request = store.get(key);
      request.onsuccess = () => {
        const raw: unknown = request.result;
        const parsed = recordSchema.safeParse(raw);
        if (!parsed.success || parsed.data.ownerId !== ownerId || parsed.data.visitId !== visitId || parsed.data.value.kind !== kind) { set(false); return; }
        if (parsed.data.pending) { set(true); return; }
        store.put({ ...parsed.data, pending: { requestId, revision: parsed.data.revision } });
        set(true);
      };
    });
  }

  /** Runtime-only: a successful non-conflict enqueue proves a different pending ID is orphaned. */
  bindQueued(ownerId: string, visitId: string, kind: FormDraft['kind'], requestId: string): Promise<boolean> {
    const key = scope(ownerId, visitId, kind);
    z.string().uuid().parse(requestId);
    return this.transaction((store, set) => {
      const request = store.get(key);
      request.onsuccess = () => {
        const raw: unknown = request.result;
        const parsed = recordSchema.safeParse(raw);
        if (!parsed.success || parsed.data.ownerId !== ownerId || parsed.data.visitId !== visitId || parsed.data.value.kind !== kind) { set(false); return; }
        if (parsed.data.pending?.requestId === requestId) { set(true); return; }
        store.put({ ...parsed.data, pending: { requestId, revision: parsed.data.revision } });
        set(true);
      };
    });
  }

  /** A confirmed command only clears its original draft; edits made while queued survive. */
  acknowledge(ownerId: string, visitId: string, kind: FormDraft['kind'], requestId: string): Promise<boolean> {
    const key = scope(ownerId, visitId, kind);
    z.string().uuid().parse(requestId);
    return this.transaction((store, set) => {
      const request = store.get(key);
      request.onsuccess = () => {
        const raw: unknown = request.result;
        const parsed = recordSchema.safeParse(raw);
        if (!parsed.success || parsed.data.ownerId !== ownerId || parsed.data.visitId !== visitId
          || parsed.data.value.kind !== kind || parsed.data.pending?.requestId !== requestId) { set(false); return; }
        if (parsed.data.pending.revision === parsed.data.revision) store.delete(key);
        else store.put({ ...parsed.data, pending: null });
        set(true);
      };
    });
  }

  remove(ownerId: string, visitId: string, kind: FormDraft['kind']): Promise<boolean> {
    const key = scope(ownerId, visitId, kind);
    return this.transaction((store, set) => { store.delete(key); set(true); });
  }

  /** An explicit command discard keeps form fields available for the crew to review. */
  releasePending(ownerId: string, visitId: string, kind: FormDraft['kind'], requestId: string): Promise<boolean> {
    const key = scope(ownerId, visitId, kind);
    z.string().uuid().parse(requestId);
    return this.transaction((store, set) => {
      const request = store.get(key);
      request.onsuccess = () => {
        const raw: unknown = request.result;
        const parsed = recordSchema.safeParse(raw);
        if (!parsed.success || parsed.data.ownerId !== ownerId || parsed.data.visitId !== visitId
          || parsed.data.value.kind !== kind || parsed.data.pending?.requestId !== requestId) { set(false); return; }
        store.put({ ...parsed.data, pending: null });
        set(true);
      };
    });
  }

  clearOwner(ownerId: string): Promise<boolean> {
    z.string().uuid().parse(ownerId);
    return this.transaction((store, set) => {
      const request = store.index('ownerId').openCursor(ownerId);
      request.onsuccess = () => { const current = request.result; if (current) { current.delete(); current.continue(); } };
      set(true);
    });
  }
}

export function deviceFormDrafts() { return typeof indexedDB === 'undefined' ? null : new FormDrafts(indexedDB); }
