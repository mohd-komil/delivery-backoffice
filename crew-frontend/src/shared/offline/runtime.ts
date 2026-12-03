import { z, type ZodType } from 'zod';
import { crewUserSchema, visitDetailSchema } from '../api/contracts';
import { crewRouteSchema } from '../api/route-contracts';
import { networkRequest, type ApiResult } from '../api/transport';
import { createRequestId } from '../lib/request-id';
import { deviceOutbox, syncOutbox, type EnqueueResult, type OfflineOutbox, type OutboxSendResult, type QueuedCommand } from './outbox';
import { cachedResources } from './resource-cache';
import { deviceFormDrafts } from './form-drafts';
import { clearOfflinePageCache } from './navigation-cache';

export const offlineStatusEvent = 'crew-offline-status';
export const syncedEvent = 'crew-command-synced';
export const offlineAuthChangedEvent = 'crew-offline-auth-changed';
export const offlineAccountChangedEvent = 'crew-offline-account-changed';
export const refreshResourcesEvent = 'crew-resource-refresh';
const accountChannel = 'mohd-crew-account';
export type OfflineStatus = { network: 'unknown' | 'online' | 'offline' | 'unavailable'; storageFailed: boolean; pagePrepared: 'unknown' | 'ready' | 'failed' };
let status: OfflineStatus = { network: 'unknown', storageFailed: false, pagePrepared: 'unknown' };
let activeOwner: string | null = null;
let ownerEpoch = 0;
let suspended = false;
const acknowledgements = new Set<(command: QueuedCommand) => void | Promise<void>>();
const reportFinalizers = new Set<(command: QueuedCommand) => void | Promise<void>>();

export function offlineStatus() { return status; }
export function reportOfflineStatus(change: Partial<OfflineStatus>) {
  status = { ...status, ...change };
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(offlineStatusEvent));
}
export function reportNetworkFailure() {
  reportOfflineStatus({ network: typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'unavailable' });
}
export function activateOfflineOwner(ownerId: string | null) {
  if (activeOwner !== ownerId) { suspended = false; ownerEpoch += 1; }
  activeOwner = ownerId;
}
export function currentOfflineOwner() { return activeOwner; }
export function offlineOwnerEpoch() { return ownerEpoch; }
function resetAccountView() {
  activeOwner = null;
  ownerEpoch += 1;
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(offlineAccountChangedEvent));
}
export function notifyOfflineAccountChanged() {
  resetAccountView();
  if (typeof BroadcastChannel === 'undefined') return;
  const channel = new BroadcastChannel(accountChannel);
  channel.postMessage('changed');
  channel.close();
}
export function watchOfflineAccountChanges() {
  if (typeof BroadcastChannel === 'undefined') return;
  const channel = new BroadcastChannel(accountChannel);
  channel.onmessage = (event: MessageEvent<unknown>) => {
    if (event.data === 'changed') resetAccountView();
  };
  return () => channel.close();
}
export function suspendOfflineSending(value: boolean) {
  if (value && !suspended) ownerEpoch += 1;
  suspended = value;
}
export function offlineSendingSuspended() { return suspended; }
export function subscribeAcknowledgements(listener: (command: QueuedCommand) => void | Promise<void>, options: { reports?: boolean } = {}) {
  acknowledgements.add(listener);
  if (options.reports) reportFinalizers.add(listener);
  return () => { acknowledgements.delete(listener); reportFinalizers.delete(listener); };
}
export async function invalidateOfflineSession(ownerId: string | null) {
  activateOfflineOwner(null);
  try {
    const cache = cachedResources();
    if (ownerId) await cache?.clearOwner(ownerId);
    await cache?.forgetIdentity(ownerId ?? undefined);
    await clearOfflinePageCache();
  } catch { reportOfflineStatus({ storageFailed: true }); }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(offlineAuthChangedEvent));
}
function actionFormKind(path: string) {
  return path.endsWith('/issues') ? 'issue' : path.endsWith('/attempt-failure') ? 'attemptFailure' : null;
}
async function acknowledged(command: QueuedCommand) {
  if (command.path.endsWith('/finish') && reportFinalizers.size === 0) return false;
  const kind = actionFormKind(command.path);
  const forms = kind ? deviceFormDrafts() : null;
  if (kind && !forms) throw new Error('Device form storage unavailable');
  // Stop mounted report writers before queued device-cleanup transactions execute.
  const tasks = Array.from(acknowledgements, async (listener) => { await listener(command); });
  if (kind && forms) tasks.push(forms.acknowledge(command.ownerId, command.aggregateId, kind, command.requestId).then(() => undefined));
  await Promise.all(tasks);
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(syncedEvent));
  return true;
}
function confirmation(command: QueuedCommand, result: ApiResult<unknown>): OutboxSendResult {
  if (!result.ok) return result;
  const parsed = command.aggregateKind === 'route' ? crewRouteSchema.safeParse(result.data) : visitDetailSchema.safeParse(result.data);
  if (!parsed.success || parsed.data.id !== command.aggregateId) return { ok: true };
  const responseJson = JSON.stringify(parsed.data);
  return new TextEncoder().encode(responseJson).byteLength <= 2 * 1024 * 1024 ? { ok: true, responseJson } : { ok: true };
}
/** Accepted receipts survive a process kill until every matching local form has been cleaned. */
export async function recoverOfflineAcknowledgements(outbox: OfflineOutbox, ownerId: string) {
  let complete = true;
  let snapshotFailed = false;
  const receipts = await outbox.receipts(ownerId);
  for (const receipt of receipts) {
    if (suspended || activeOwner !== ownerId) return false;
    try {
      if (receipt.responseJson !== undefined) {
        const raw: unknown = JSON.parse(receipt.responseJson);
        const parsed = receipt.command.aggregateKind === 'route' ? crewRouteSchema.safeParse(raw) : visitDetailSchema.safeParse(raw);
        if (!parsed.success || parsed.data.id !== receipt.command.aggregateId) throw new Error('Invalid confirmed resource');
        try {
          await cachedResources()?.save(ownerId, `/${receipt.command.aggregateKind === 'route' ? 'routes' : 'visits'}/${receipt.command.aggregateId}`, parsed.data, receipt.confirmedAtMs);
        } catch { snapshotFailed = true; reportOfflineStatus({ storageFailed: true }); }
      }
      if (!await acknowledged(receipt.command)) { complete = false; continue; }
      await outbox.removeReceipt(ownerId, receipt.command.requestId);
    } catch { complete = false; reportOfflineStatus({ storageFailed: true }); }
  }
  if (complete && !snapshotFailed && receipts.length > 0) reportOfflineStatus({ storageFailed: false });
  return complete;
}
async function releaseFormReceipt(ownerId: string | null, path: string, body: unknown) {
  const visit = /^\/visits\/([^/]+)\/(issues|attempt-failure)$/.exec(path);
  if (!ownerId || !visit?.[1] || typeof body !== 'string') return;
  const raw: unknown = JSON.parse(body);
  const envelope = z.object({ requestId: z.uuid() }).safeParse(raw);
  if (envelope.success) await deviceFormDrafts()?.releasePending(ownerId, visit[1], visit[2] === 'issues' ? 'issue' : 'attemptFailure', envelope.data.requestId);
}
export async function discardOfflineCommand(command: QueuedCommand) {
  const outbox = deviceOutbox();
  if (!outbox || !await outbox.remove(command.ownerId, command.requestId)) return false;
  await releaseFormReceipt(command.ownerId, command.path, command.body);
  return true;
}
export async function verifyOfflineOwner(ownerId: string) {
  if (suspended || activeOwner !== ownerId) return { ok: false, status: 401 } as const;
  const epoch = ownerEpoch;
  const result = await networkRequest('/auth/me', crewUserSchema);
  if (epoch !== ownerEpoch || suspended || activeOwner !== ownerId) return { ok: false, status: 401 } as const;
  if (!result.ok) {
    if (result.status === 0 || result.status >= 500 || result.status === 429) reportNetworkFailure();
    else reportOfflineStatus({ network: 'online' });
    if (result.status === 401 || result.status === 403) await invalidateOfflineSession(ownerId);
    return result;
  }
  reportOfflineStatus({ network: 'online' });
  if (result.data.id !== ownerId) {
    await invalidateOfflineSession(ownerId);
    return { ok: false, status: 403, code: 'CREW_ACCOUNT_CHANGED' } as const;
  }
  return { ok: true, ownerId } as const;
}

export async function sendDurableCommand<T>(path: string, schema: ZodType<T>, init: RequestInit): Promise<ApiResult<T>> {
  const outbox = deviceOutbox();
  const cache = cachedResources();
  if (!outbox || !cache || typeof init.body !== 'string' || (init.method !== 'POST' && init.method !== 'PATCH')) {
    reportOfflineStatus({ storageFailed: true });
    return { ok: false, status: 0, code: 'OFFLINE_STORAGE_FAILED' };
  }
  try {
    const identity = await cache.identity();
    const ownerId = activeOwner;
    if (!ownerId || identity?.user.id !== ownerId || suspended) return { ok: false, status: 401 };
    const previousReceipts = await outbox.receipts(ownerId);
    if (previousReceipts.length > 0) {
      if (!await recoverOfflineAcknowledgements(outbox, ownerId)) return { ok: false, status: 0, code: 'OFFLINE_STORAGE_FAILED' };
      if (previousReceipts.some((receipt) => path.startsWith(`/${receipt.command.aggregateKind === 'route' ? 'routes' : 'visits'}/${receipt.command.aggregateId}/`))) {
        return { ok: false, status: 0, code: 'OFFLINE_PENDING' };
      }
    }
    const enqueueEpoch = ownerEpoch;
    let queued: EnqueueResult;
    try { queued = await outbox.enqueue({ ownerId, path, method: init.method, body: init.body }); }
    catch (error: unknown) {
      try {
        const raw: unknown = JSON.parse(init.body);
        const pending = z.object({ requestId: z.uuid() }).safeParse(raw);
        const commands = await outbox.list(ownerId);
        const receipts = await outbox.receipts(ownerId);
        if (pending.success && !commands.some((entry) => entry.requestId === pending.data.requestId)
          && !receipts.some((entry) => entry.command.requestId === pending.data.requestId)) await releaseFormReceipt(ownerId, path, init.body);
      } catch { /* Keep the receipt when absence cannot be proved. */ }
      throw error;
    }
    if (suspended || ownerEpoch !== enqueueEpoch || activeOwner !== ownerId) {
      if (queued.kind === 'queued') {
        await outbox.remove(ownerId, queued.command.requestId);
        await releaseFormReceipt(ownerId, path, init.body);
      }
      return { ok: false, status: 401, code: 'CREW_ACCOUNT_CHANGED' };
    }
    reportOfflineStatus({ storageFailed: false });
    if (queued.kind === 'conflict') {
      await releaseFormReceipt(ownerId, path, init.body);
      return { ok: false, status: 0, code: 'OFFLINE_PENDING' };
    }
    const formKind = actionFormKind(path);
    if (formKind) await deviceFormDrafts()?.bindQueued(ownerId, queued.command.aggregateId, formKind, queued.command.requestId);
    // Review/expired records require an explicit decision; a new click never rebases their version.
    if (queued.command.status === 'review') return { ok: false, status: 0, code: 'OFFLINE_PENDING' };
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      reportNetworkFailure();
      return { ok: false, status: 0, code: 'OFFLINE_QUEUED' };
    }
    const verified = await verifyOfflineOwner(ownerId);
    if (!verified.ok) {
      if (verified.status === 401) await outbox.pauseAuth(ownerId, queued.command.requestId);
      return verified.status === 401 || verified.status === 403 ? verified : { ok: false, status: 0, code: 'OFFLINE_QUEUED' };
    }
    const leaseId = createRequestId();
    const claimed = await outbox.claim(ownerId, queued.command.requestId, leaseId);
    if (!claimed) return { ok: false, status: 0, code: 'OFFLINE_QUEUED' };
    if (suspended || activeOwner !== ownerId) {
      await outbox.release(ownerId, claimed.requestId, leaseId);
      return { ok: false, status: 0, code: 'OFFLINE_QUEUED' };
    }
    const result = await networkRequest(path, schema, {
      method: claimed.method, headers: { 'Content-Type': 'application/json', 'X-Crew-Participant-Id': ownerId }, body: claimed.body,
    });
    await outbox.settle(ownerId, claimed.requestId, leaseId, confirmation(claimed, result));
    if (result.ok) {
      await recoverOfflineAcknowledgements(outbox, ownerId);
      reportOfflineStatus({ network: 'online' }); return result;
    }
    if (result.status === 0 || result.status === 429 || result.status >= 500) {
      reportNetworkFailure();
      return { ok: false, status: 0, code: 'OFFLINE_QUEUED' };
    }
    return result;
  } catch {
    reportOfflineStatus({ storageFailed: true });
    return { ok: false, status: 0, code: 'OFFLINE_STORAGE_FAILED' };
  }
}

let synchronizing: Promise<void> | null = null;
export function synchronizeOffline(ownerId: string): Promise<void> {
  if (synchronizing) return synchronizing;
  if (suspended || activeOwner !== ownerId) return Promise.resolve();
  const outbox = deviceOutbox();
  if (!outbox) { reportOfflineStatus({ storageFailed: true }); return Promise.resolve(); }
  synchronizing = (async () => {
    if (!await recoverOfflineAcknowledgements(outbox, ownerId)) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    const result = await syncOutbox({
      outbox, ownerId, leaseId: createRequestId(), isActive: () => !suspended && activeOwner === ownerId,
      verifyOwner: () => verifyOfflineOwner(ownerId),
      onConfirmed: () => recoverOfflineAcknowledgements(outbox, ownerId),
      send: async (command) => {
        const init = {
          method: command.method, body: command.body,
          headers: { 'Content-Type': 'application/json', 'X-Crew-Participant-Id': ownerId },
        };
        const response = command.aggregateKind === 'route'
          ? await networkRequest(command.path, crewRouteSchema, init)
          : await networkRequest(command.path, visitDetailSchema, init);
        if (!response.ok && (response.status === 0 || response.status === 429 || response.status >= 500)) reportNetworkFailure();
        if (!response.ok && response.status === 401) await invalidateOfflineSession(ownerId);
        return confirmation(command, response);
      },
    });
    if (result.stopped === 'storage') reportOfflineStatus({ storageFailed: true });
    await recoverOfflineAcknowledgements(outbox, ownerId);
  })().catch(() => reportOfflineStatus({ storageFailed: true })).finally(() => { synchronizing = null; });
  return synchronizing;
}
