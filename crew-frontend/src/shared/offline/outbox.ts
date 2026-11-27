import { z } from 'zod';

const databaseName = 'mohd-crew-outbox';
const storeName = 'commands';
const receiptStoreName = 'receipts';
const maximumCommands = 100;
const maximumOwnerBytes = 64 * 1024 * 1024;
const leaseDurationMs = 60_000;
const maximumAutomaticAttempts = 8;
const maximumReceiptResponseBytes = 2 * 1024 * 1024;
export const outboxLifetimeMs = 7 * 24 * 60 * 60 * 1000;
export const outboxChangedEvent = 'crew-outbox-changed';
const channelName = 'mohd-crew-outbox-changes';

const errorSchema = z.object({
  status: z.number().int().min(0).max(599),
  code: z.string().regex(/^[A-Z0-9_]{1,100}$/).optional(),
}).strict();
const envelopeSchema = z.object({ version: z.number().int().positive(), requestId: z.uuid() }).passthrough();
const commandSchema = z.object({
  schema: z.literal(1), key: z.string().max(73), aggregateKey: z.string().max(80),
  ownerId: z.uuid(), requestId: z.uuid(), version: z.number().int().positive(),
  aggregateKind: z.enum(['visit', 'route']), aggregateId: z.uuid(),
  path: z.string().max(130), method: z.enum(['POST', 'PATCH']), body: z.string().max(32 * 1024 * 1024),
  createdAtMs: z.number().int().nonnegative(), updatedAtMs: z.number().int().nonnegative(),
  status: z.enum(['queued', 'sending', 'review', 'auth']), attempts: z.number().int().min(0).max(1_000_000),
  nextAttemptAtMs: z.number().int().nonnegative(), leaseId: z.uuid().nullable(), leaseUntilMs: z.number().int().nonnegative().nullable(),
  lastError: errorSchema.nullable(),
}).strict();
function validResponseJson(value: string): boolean {
  if (value.length > maximumReceiptResponseBytes || new TextEncoder().encode(value).byteLength > maximumReceiptResponseBytes) return false;
  try { JSON.parse(value); return true; }
  catch { return false; }
}
const receiptSchema = z.object({ command: commandSchema, confirmedAtMs: z.number().int().nonnegative(),
  responseJson: z.string().max(maximumReceiptResponseBytes).refine(validResponseJson).optional() }).strict();

export type QueuedCommand = z.infer<typeof commandSchema>;
export type OutboxReceipt = z.infer<typeof receiptSchema>;
export type OutboxInput = Pick<QueuedCommand, 'ownerId' | 'path' | 'method' | 'body'>;
export type OutboxSendResult = { ok: true; responseJson?: string } | { ok: false; status: number; code?: string };
export type OutboxOwnerVerification = { ok: true; ownerId: string } | { ok: false; status: number };
export type EnqueueResult = { kind: 'queued' | 'existing' | 'conflict'; command: QueuedCommand };

function nowValue(now: number) {
  if (!Number.isSafeInteger(now) || now < 0) throw new Error('Invalid outbox time');
  return now;
}

function destination(path: string, method: OutboxInput['method']) {
  const route = /^\/routes\/([^/]+)\/(depart|returning|return)$/.exec(path);
  if (route && method === 'POST' && z.uuid().safeParse(route[1]).success && route[1]) {
    return { aggregateKind: 'route', aggregateId: route[1], limit: 16 * 1024 } as const;
  }
  const visit = /^\/visits\/([^/]+)\/(start|finish|attempt-failure|issues)$/.exec(path);
  if (visit && method === 'POST' && z.uuid().safeParse(visit[1]).success && visit[1]) {
    const limit = visit[2] === 'finish' ? 32 * 1024 * 1024 : visit[2] === 'issues' ? 8 * 1024 * 1024 : 16 * 1024;
    return { aggregateKind: 'visit', aggregateId: visit[1], limit } as const;
  }
  const checklist = /^\/visits\/([^/]+)\/checklist\/([^/]+)$/.exec(path);
  if (checklist && method === 'PATCH' && z.uuid().safeParse(checklist[1]).success
    && z.uuid().safeParse(checklist[2]).success && checklist[1]) {
    return { aggregateKind: 'visit', aggregateId: checklist[1], limit: 16 * 1024 } as const;
  }
  throw new Error('Unsupported outbox destination');
}

export function isOutboxDestination(path: string, method: string): boolean {
  if (method !== 'POST' && method !== 'PATCH') return false;
  try { destination(path, method); return true; }
  catch { return false; }
}

function bodyEnvelope(body: string, limit: number) {
  if (body.length > limit || new TextEncoder().encode(body).byteLength > limit) throw new Error('Outbox command is too large');
  let value: unknown;
  try { value = JSON.parse(body); } catch { throw new Error('Invalid outbox JSON'); }
  const parsed = envelopeSchema.safeParse(value);
  if (!parsed.success) throw new Error('Invalid outbox command envelope');
  return parsed.data;
}

/** Device storage never establishes authorization. The server validates every command again. */
function readCommand(value: unknown): QueuedCommand {
  const parsed = commandSchema.safeParse(value);
  if (!parsed.success) throw new Error('Stored outbox command is invalid');
  const command = parsed.data;
  const target = destination(command.path, command.method);
  const envelope = bodyEnvelope(command.body, target.limit);
  if (command.key !== `${command.ownerId}/${command.requestId}`
    || command.aggregateKey !== `${command.ownerId}/${target.aggregateKind}/${target.aggregateId}`
    || command.aggregateKind !== target.aggregateKind || command.aggregateId !== target.aggregateId
    || command.requestId !== envelope.requestId || command.version !== envelope.version
    || command.updatedAtMs < command.createdAtMs
    || (command.status === 'sending' ? command.leaseId === null || command.leaseUntilMs === null : command.leaseId !== null || command.leaseUntilMs !== null)) {
    throw new Error('Stored outbox command does not match its scope');
  }
  return command;
}

function readReceipt(value: unknown): OutboxReceipt {
  const parsed = receiptSchema.safeParse(value);
  if (!parsed.success) throw new Error('Stored outbox receipt is invalid');
  const command = readCommand(parsed.data.command);
  if (command.status !== 'sending' || parsed.data.confirmedAtMs < command.updatedAtMs) {
    throw new Error('Stored outbox receipt is inconsistent');
  }
  return { command, confirmedAtMs: parsed.data.confirmedAtMs,
    ...(parsed.data.responseJson === undefined ? {} : { responseJson: parsed.data.responseJson }) };
}

function storedBytes(command: QueuedCommand, responseJson = ''): number {
  const encoder = new TextEncoder();
  return encoder.encode(command.body).byteLength + encoder.encode(responseJson).byteLength;
}

function review(command: QueuedCommand, code: string, now: number): QueuedCommand {
  if (command.status === 'review' && command.lastError?.code === code) return command;
  return { ...command, status: 'review', updatedAtMs: Math.max(command.updatedAtMs, now),
    leaseId: null, leaseUntilMs: null, lastError: { status: 0, code } };
}

function current(command: QueuedCommand, now: number) {
  if (command.createdAtMs > now + 60_000) return review(command, 'OUTBOX_CLOCK_CHANGED', now);
  if (now - command.createdAtMs > outboxLifetimeMs) return review(command, 'OUTBOX_EXPIRED', now);
  if (command.status === 'sending' && command.leaseUntilMs !== null && command.leaseUntilMs <= now) {
    return { ...command, status: 'queued', leaseId: null, leaseUntilMs: null, nextAttemptAtMs: now,
      updatedAtMs: Math.max(command.updatedAtMs, now) } satisfies QueuedCommand;
  }
  return command;
}

function notify() {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(outboxChangedEvent));
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const channel = new BroadcastChannel(channelName);
      channel.postMessage('changed');
      channel.close();
    }
  } catch { /* Local subscriptions remain available when cross-tab messaging is unavailable. */ }
}

export function subscribeOutbox(listener: () => void) {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(outboxChangedEvent, listener);
  let channel: BroadcastChannel | undefined;
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel(channelName);
      channel.onmessage = (event: MessageEvent<unknown>) => { if (event.data === 'changed') listener(); };
    }
  } catch { /* Other tabs will refresh on their next visibility or network event. */ }
  return () => { window.removeEventListener(outboxChangedEvent, listener); channel?.close(); };
}

async function openDatabase(factory: IDBFactory, name: string) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open(name, 2);
    let blocked = false;
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(storeName)) {
        const store = request.result.createObjectStore(storeName, { keyPath: 'key' });
        store.createIndex('ownerId', 'ownerId');
        store.createIndex('aggregateKey', 'aggregateKey', { unique: true });
      }
      if (!request.result.objectStoreNames.contains(receiptStoreName)) {
        const receipts = request.result.createObjectStore(receiptStoreName, { keyPath: 'command.key' });
        receipts.createIndex('ownerId', 'command.ownerId');
        receipts.createIndex('aggregateKey', 'command.aggregateKey', { unique: true });
      }
    };
    request.onerror = () => reject(new Error('Outbox storage unavailable'));
    request.onblocked = () => { blocked = true; reject(new Error('Outbox storage blocked')); };
    request.onsuccess = () => { if (blocked) request.result.close(); else resolve(request.result); };
  });
}

type Change<T> = { next: QueuedCommand | null; result: T; receipt?: OutboxReceipt };

export class OfflineOutbox {
  constructor(private readonly factory: IDBFactory, private readonly name = databaseName) {}

  private async transaction<T>(operation: (store: IDBObjectStore, set: (value: T) => void, fail: () => void, receipts: IDBObjectStore) => void): Promise<T> {
    const db = await openDatabase(this.factory, this.name);
    return new Promise((resolve, reject) => {
      const tx = db.transaction([storeName, receiptStoreName], 'readwrite');
      let assigned = false;
      let result: T;
      const fail = () => { try { tx.abort(); } catch { reject(new Error('Outbox storage failed')); db.close(); } };
      tx.oncomplete = () => { db.close(); if (assigned) resolve(result); else reject(new Error('Outbox operation did not complete')); };
      tx.onabort = tx.onerror = () => { db.close(); reject(new Error('Outbox storage failed')); };
      try { operation(tx.objectStore(storeName), (value) => { result = value; assigned = true; }, fail, tx.objectStore(receiptStoreName)); }
      catch { fail(); }
    });
  }

  private async update<T>(ownerId: string, requestId: string, absent: T, transform: (command: QueuedCommand) => Change<T>) {
    z.uuid().parse(ownerId); z.uuid().parse(requestId);
    const result = await this.transaction<T>((store, set, fail, receipts) => {
      const request = store.get(`${ownerId}/${requestId}`);
      request.onsuccess = () => {
        try {
          const raw: unknown = request.result;
          if (raw === undefined) { set(absent); return; }
          const command = readCommand(raw);
          if (command.ownerId !== ownerId || command.requestId !== requestId) throw new Error('Outbox owner mismatch');
          const change = transform(command);
          if (change.receipt) receipts.add(readReceipt(change.receipt));
          if (change.next === null) store.delete(command.key);
          else store.put(readCommand(change.next));
          set(change.result);
        } catch { fail(); }
      };
    });
    notify();
    return result;
  }

  async enqueue(input: OutboxInput, now = Date.now()): Promise<EnqueueResult> {
    nowValue(now); z.uuid().parse(input.ownerId);
    const target = destination(input.path, input.method);
    const envelope = bodyEnvelope(input.body, target.limit);
    const command = readCommand({ schema: 1, key: `${input.ownerId}/${envelope.requestId}`,
      aggregateKey: `${input.ownerId}/${target.aggregateKind}/${target.aggregateId}`,
      ownerId: input.ownerId, requestId: envelope.requestId, version: envelope.version,
      aggregateKind: target.aggregateKind, aggregateId: target.aggregateId, path: input.path, method: input.method, body: input.body,
      createdAtMs: now, updatedAtMs: now, status: 'queued', attempts: 0, nextAttemptAtMs: now,
      leaseId: null, leaseUntilMs: null, lastError: null });
    const result = await this.transaction<EnqueueResult>((store, set, fail, receipts) => {
      const checkCapacity = () => {
        let count = 0;
        let bytes = new TextEncoder().encode(command.body).byteLength;
        const sources = [
          { store, read: (raw: unknown) => { const entry = readCommand(raw); return { command: entry, bytes: storedBytes(entry) }; } },
          { store: receipts, read: (raw: unknown) => { const entry = readReceipt(raw); return { command: entry.command, bytes: storedBytes(entry.command, entry.responseJson) }; } },
        ];
        const scan = (index: number) => {
          const source = sources[index];
          if (!source) { store.add(command); set({ kind: 'queued', command }); return; }
          const request = source.store.index('ownerId').openCursor(input.ownerId);
          request.onsuccess = () => {
            try {
              const row = request.result;
              if (!row) { scan(index + 1); return; }
              const raw: unknown = row.value;
              const found = source.read(raw);
              if (found.command.ownerId !== input.ownerId) throw new Error('Outbox owner mismatch');
              count += 1; bytes += found.bytes;
              if (count >= maximumCommands || bytes > maximumOwnerBytes) throw new Error('Outbox capacity reached');
              row.continue();
            } catch { fail(); }
          };
        };
        scan(0);
      };
      const checkQueued = () => {
        const existing = store.index('aggregateKey').get(command.aggregateKey);
        existing.onsuccess = () => {
          try {
            const raw: unknown = existing.result;
            if (raw === undefined) { checkCapacity(); return; }
            const previous = current(readCommand(raw), now);
            store.put(previous);
            const same = previous.requestId === command.requestId && previous.path === command.path
              && previous.method === command.method && previous.body === command.body;
            set({ kind: same ? 'existing' : 'conflict', command: previous });
          } catch { fail(); }
        };
      };
      const accepted = receipts.index('aggregateKey').get(command.aggregateKey);
      accepted.onsuccess = () => {
        try {
          const raw: unknown = accepted.result;
          if (raw === undefined) { checkQueued(); return; }
          // Local form/report cleanup must complete before this aggregate accepts another action.
          set({ kind: 'conflict', command: readReceipt(raw).command });
        } catch { fail(); }
      };
    });
    notify();
    return result;
  }

  async list(ownerId: string, now = Date.now()): Promise<QueuedCommand[]> {
    z.uuid().parse(ownerId); nowValue(now);
    let changed = false;
    const result = await this.transaction<QueuedCommand[]>((store, set, fail) => {
      const commands: QueuedCommand[] = [];
      let bytes = 0;
      const request = store.index('ownerId').openCursor(ownerId);
      request.onsuccess = () => {
        try {
          const cursor = request.result;
          if (!cursor) { set(commands.sort((a, b) => a.createdAtMs - b.createdAtMs || a.requestId.localeCompare(b.requestId))); return; }
          const raw: unknown = cursor.value;
          const stored = readCommand(raw);
          if (stored.ownerId !== ownerId) throw new Error('Outbox owner mismatch');
          bytes += new TextEncoder().encode(stored.body).byteLength;
          if (commands.length >= maximumCommands || bytes > maximumOwnerBytes) throw new Error('Outbox capacity exceeded');
          const command = current(stored, now);
          commands.push(command);
          if (command !== stored) { cursor.update(command); changed = true; }
          cursor.continue();
        } catch { fail(); }
      };
    });
    if (changed) notify();
    return result;
  }

  /** Accepted commands remain durable until their matching report/form cleanup is committed. */
  async receipts(ownerId: string): Promise<OutboxReceipt[]> {
    z.uuid().parse(ownerId);
    return this.transaction<OutboxReceipt[]>((store, set, fail, receipts) => {
      const accepted: OutboxReceipt[] = [];
      let bytes = 0;
      let queuedCount = 0;
      const queued = store.index('ownerId').openCursor(ownerId);
      queued.onsuccess = () => {
        try {
          const cursor = queued.result;
          if (!cursor) return;
          const raw: unknown = cursor.value;
          const command = readCommand(raw);
          if (command.ownerId !== ownerId) throw new Error('Outbox receipt owner mismatch');
          queuedCount += 1;
          bytes += storedBytes(command);
          if (queuedCount + accepted.length > maximumCommands || bytes > maximumOwnerBytes + maximumReceiptResponseBytes) throw new Error('Outbox receipt capacity exceeded');
          cursor.continue();
        } catch { fail(); }
      };
      const request = receipts.index('ownerId').openCursor(ownerId);
      request.onsuccess = () => {
        try {
          const cursor = request.result;
          if (!cursor) { set(accepted.sort((a, b) => a.confirmedAtMs - b.confirmedAtMs || a.command.requestId.localeCompare(b.command.requestId))); return; }
          const raw: unknown = cursor.value;
          const receipt = readReceipt(raw);
          if (receipt.command.ownerId !== ownerId) throw new Error('Outbox receipt owner mismatch');
          bytes += storedBytes(receipt.command, receipt.responseJson);
          if (accepted.length + queuedCount >= maximumCommands || bytes > maximumOwnerBytes + maximumReceiptResponseBytes) throw new Error('Outbox receipt capacity exceeded');
          accepted.push(receipt);
          cursor.continue();
        } catch { fail(); }
      };
    });
  }

  /** Call only after cleanup matched to this owner/request has succeeded. */
  async removeReceipt(ownerId: string, requestId: string): Promise<boolean> {
    z.uuid().parse(ownerId); z.uuid().parse(requestId);
    const removed = await this.transaction<boolean>((_store, set, fail, receipts) => {
      const request = receipts.get(`${ownerId}/${requestId}`);
      request.onsuccess = () => {
        try {
          const raw: unknown = request.result;
          if (raw === undefined) { set(false); return; }
          const receipt = readReceipt(raw);
          if (receipt.command.ownerId !== ownerId || receipt.command.requestId !== requestId) throw new Error('Outbox receipt owner mismatch');
          receipts.delete(receipt.command.key);
          set(true);
        } catch { fail(); }
      };
    });
    if (removed) notify();
    return removed;
  }

  claim(ownerId: string, requestId: string, leaseId: string, now = Date.now(), force = false) {
    z.uuid().parse(leaseId); nowValue(now);
    return this.update<QueuedCommand | null>(ownerId, requestId, null, (stored) => {
      const command = current(stored, now);
      if (command.status !== 'queued' || (!force && command.nextAttemptAtMs > now)) return { next: command, result: null };
      if (command.attempts >= maximumAutomaticAttempts) return { next: review(command, 'OUTBOX_RETRY_LIMIT', now), result: null };
      const next: QueuedCommand = { ...command, status: 'sending', attempts: command.attempts + 1,
        updatedAtMs: Math.max(command.updatedAtMs, now), leaseId, leaseUntilMs: now + leaseDurationMs };
      return { next, result: next };
    });
  }

  settle(ownerId: string, requestId: string, leaseId: string, result: OutboxSendResult, now = Date.now()) {
    z.uuid().parse(leaseId); nowValue(now);
    return this.update(ownerId, requestId, false, (command) => {
      if (command.status !== 'sending' || command.leaseId !== leaseId) return { next: command, result: false };
      if (result.ok) return { next: null, result: true,
        receipt: { command, confirmedAtMs: Math.max(command.updatedAtMs, now),
          ...(result.responseJson === undefined ? {} : { responseJson: result.responseJson }) } };
      const error = errorSchema.safeParse({ status: result.status, ...(result.code === undefined ? {} : { code: result.code }) });
      const statusOnly = errorSchema.safeParse({ status: result.status });
      const lastError = error.success ? error.data : statusOnly.success ? statusOnly.data : { status: 502 };
      const retryable = lastError.status === 0 || lastError.status === 429 || lastError.status >= 500;
      const status = lastError.status === 401 ? 'auth' : retryable ? 'queued' : 'review';
      const delay = Math.min(5 * 60_000, 1_000 * 2 ** Math.min(command.attempts - 1, 9));
      return { next: { ...command, status, leaseId: null, leaseUntilMs: null, lastError,
        nextAttemptAtMs: retryable ? now + delay : now, updatedAtMs: Math.max(command.updatedAtMs, now) }, result: true };
    });
  }

  release(ownerId: string, requestId: string, leaseId: string, now = Date.now()) {
    z.uuid().parse(leaseId); nowValue(now);
    return this.update(ownerId, requestId, false, (command) => command.status === 'sending' && command.leaseId === leaseId
      ? { next: { ...command, status: 'queued', leaseId: null, leaseUntilMs: null,
        nextAttemptAtMs: now, updatedAtMs: Math.max(command.updatedAtMs, now) }, result: true }
      : { next: command, result: false });
  }

  pauseAuth(ownerId: string, requestId: string, now = Date.now()) {
    nowValue(now);
    return this.update(ownerId, requestId, false, (command) => {
      const previous = current(command, now);
      if (previous.status !== 'queued' && previous.status !== 'auth') return { next: previous, result: false };
      return { next: { ...previous, status: 'auth', lastError: { status: 401 },
        updatedAtMs: Math.max(previous.updatedAtMs, now) }, result: true };
    });
  }

  retry(ownerId: string, requestId: string, now = Date.now()) {
    nowValue(now);
    return this.update(ownerId, requestId, false, (stored) => {
      const command = current(stored, now);
      if (command.status === 'sending' || command.lastError?.code === 'OUTBOX_EXPIRED' || command.lastError?.code === 'OUTBOX_CLOCK_CHANGED') {
        return { next: command, result: false };
      }
      return { next: { ...command, status: 'queued', attempts: 0, nextAttemptAtMs: now,
        leaseId: null, leaseUntilMs: null, lastError: null, updatedAtMs: Math.max(command.updatedAtMs, now) }, result: true };
    });
  }

  remove(ownerId: string, requestId: string, now = Date.now()) {
    nowValue(now);
    return this.update(ownerId, requestId, false, (command) =>
      command.status === 'sending' && command.leaseUntilMs !== null && command.leaseUntilMs > now
        ? { next: command, result: false } : { next: null, result: true });
  }

  async clearOwner(ownerId: string) {
    z.uuid().parse(ownerId);
    await this.transaction<boolean>((store, set, fail, receipts) => {
      let pending = 2;
      for (const source of [store, receipts]) {
        const request = source.index('ownerId').openCursor(ownerId);
        request.onsuccess = () => {
          try {
            const cursor = request.result;
            if (cursor) { cursor.delete(); cursor.continue(); }
            else { pending -= 1; if (pending === 0) set(true); }
          } catch { fail(); }
        };
      }
    });
    notify();
  }
}

export function deviceOutbox() {
  try { return typeof indexedDB === 'undefined' ? null : new OfflineOutbox(indexedDB); }
  catch { return null; }
}

export type OutboxSyncOptions = {
  outbox: OfflineOutbox; ownerId: string; leaseId: string;
  verifyOwner: () => Promise<OutboxOwnerVerification>;
  /** Only return ok:true after validating the endpoint's success response. Send body unchanged. */
  send: (command: QueuedCommand) => Promise<OutboxSendResult>;
  onConfirmed?: (command: QueuedCommand) => Promise<boolean>;
  now?: () => number; isActive?: () => boolean; force?: boolean;
};
export type OutboxSyncResult = { sent: number; remaining: number; stopped: 'done' | 'owner' | 'auth' | 'network' | 'inactive' | 'storage' };

/** No background sender receives credentials from storage; it verifies the live session before each command. */
export async function syncOutbox(options: OutboxSyncOptions): Promise<OutboxSyncResult> {
  const now = options.now ?? Date.now;
  const active = options.isActive ?? (() => true);
  let sent = 0;
  const finish = async (stopped: OutboxSyncResult['stopped']): Promise<OutboxSyncResult> => {
    try { return { sent, remaining: (await options.outbox.list(options.ownerId, now())).length, stopped }; }
    catch { return { sent, remaining: -1, stopped: 'storage' }; }
  };
  try {
    const commands = await options.outbox.list(options.ownerId, now());
    for (const command of commands) {
      if (!active()) return finish('inactive');
      if (command.status !== 'queued' && command.status !== 'auth') continue;
      if (command.status === 'queued' && !options.force && command.nextAttemptAtMs > now()) continue;
      let owner: OutboxOwnerVerification;
      try { owner = await options.verifyOwner(); } catch { return finish('network'); }
      if (!owner.ok) {
        if (owner.status === 401) await options.outbox.pauseAuth(options.ownerId, command.requestId, now());
        return finish(owner.status === 401 || owner.status === 403 ? 'auth' : 'network');
      }
      if (owner.ownerId !== options.ownerId) return finish('owner');
      if (!active()) return finish('inactive');
      if (command.status === 'auth') await options.outbox.retry(options.ownerId, command.requestId, now());
      const claimed = await options.outbox.claim(options.ownerId, command.requestId, options.leaseId, now(), options.force);
      if (!claimed) continue;
      if (!active()) { await options.outbox.release(options.ownerId, command.requestId, options.leaseId, now()); return finish('inactive'); }
      let result: OutboxSendResult;
      try { result = await options.send(claimed); } catch { result = { ok: false, status: 0 }; }
      const settled = await options.outbox.settle(options.ownerId, command.requestId, options.leaseId, result, now());
      if (result.ok) {
        if (!settled) return finish('storage');
        sent += 1;
        if (options.onConfirmed && !await options.onConfirmed(claimed)) return finish('storage');
      }
      else if (result.status === 401) return finish('auth');
      else if (result.status === 0 || result.status === 429 || result.status >= 500) return finish('network');
    }
    return finish('done');
  } catch { return { sent, remaining: -1, stopped: 'storage' }; }
}
