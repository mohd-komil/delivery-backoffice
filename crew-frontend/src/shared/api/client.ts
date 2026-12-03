import { type ZodType } from 'zod';
import { crewUserSchema, signedOutSchema, visitDetailSchema, visitsSchema, type CrewUser } from './contracts';
import { networkRequest, type ApiResult } from './transport';
import { cachedResources, isCacheableCrewResource } from '../offline/resource-cache';
import { isOutboxDestination } from '../offline/outbox';
import { activateOfflineOwner, currentOfflineOwner, notifyOfflineAccountChanged, offlineOwnerEpoch, offlineSendingSuspended, reportNetworkFailure, reportOfflineStatus, sendDurableCommand } from '../offline/runtime';
import { crewRoutesSchema } from './route-contracts';
import { clearOfflinePageCache } from '../offline/navigation-cache';
import { createRequestId } from '../lib/request-id';

export type { ApiError, ApiResult } from './transport';

export async function request<T>(path: string, schema: ZodType<T>, init?: RequestInit): Promise<ApiResult<T>> {
  const browser = typeof window !== 'undefined';
  const method = init?.method ?? 'GET';
  if (browser && init && isOutboxDestination(path, method)) return sendDurableCommand(path, schema, init);
  const ownerId = browser ? currentOfflineOwner() : null;
  let epoch = offlineOwnerEpoch();
  const stale = (): ApiResult<T> => ({ ok: false, status: 401, code: 'CREW_ACCOUNT_CHANGED' });
  const current = () => epoch === offlineOwnerEpoch();
  const protectedRead = method === 'GET' && path !== '/auth/me' && ownerId !== null;
  const headers = new Headers(init?.headers);
  if (protectedRead) headers.set('X-Crew-Participant-Id', ownerId);
  const load = () => networkRequest(path, schema, { ...init, headers });
  if (!browser || method !== 'GET' || !isCacheableCrewResource(path)) return load();
  const cache = cachedResources();
  if (!cache) { reportOfflineStatus({ storageFailed: true }); return load(); }
  const transition = await cache.signInState().catch(() => null);
  if (!current() || transition?.pending) return stale();
  const result = await load();
  if (!current()) return stale();
  if (init?.signal?.aborted || offlineSendingSuspended()) return result;
  if (!transition) { reportOfflineStatus({ storageFailed: true }); return result; }

  const sameAccount = async () => {
    if (!current()) return false;
    const state = await cache.signInState();
    return current() && !state.pending && state.revision === transition.revision;
  };
  try {
    // Another tab can change the session cookie while this request is in flight.
    if (!await sameAccount()) return stale();
    if (result.ok) {
      reportOfflineStatus({ network: 'online' });
      if (path === '/auth/me') {
        const user = crewUserSchema.safeParse(result.data);
        if (user.success) {
          const previous = await cache.identity();
          if (!await sameAccount()) return stale();
          if (previous && previous.user.id !== user.data.id) await clearOfflinePageCache();
          if (!current() || !await cache.rememberIdentity(user.data, Date.now(), transition.revision)) return stale();
          if (!await sameAccount()) return stale();
          activateOfflineOwner(user.data.id);
          epoch = offlineOwnerEpoch();
        }
      }
      const identity = await cache.identity();
      if (!current()) return stale();
      const cacheOwner = path === '/auth/me' ? currentOfflineOwner() : ownerId;
      if (identity && cacheOwner !== null && identity.user.id === cacheOwner && currentOfflineOwner() === cacheOwner) {
        await cache.save(cacheOwner, path, result.data);
        reportOfflineStatus({ storageFailed: false });
        if (!current()) return stale();
        if (path === '/visits') {
          const list = visitsSchema.safeParse(result.data);
          if (list.success) await cache.reconcile(cacheOwner, 'visits', list.data.visits.map((visit) => visit.id));
        }
        if (path === '/routes') {
          const list = crewRoutesSchema.safeParse(result.data);
          if (list.success) await cache.reconcile(cacheOwner, 'routes', list.data.routes.map((route) => route.id));
        }
      }
      return await sameAccount() ? result : stale();
    }
    if (result.status === 401 || result.status === 403) {
      const cleared = ownerId
        ? await cache.clearOwner(ownerId, transition.revision)
        : await cache.forgetIdentity(undefined, transition.revision);
      if (!cleared || !await sameAccount()) return stale();
      activateOfflineOwner(null);
      await clearOfflinePageCache();
      return result;
    }
    if ((result.status === 404 || result.status === 410) && ownerId) await cache.remove(ownerId, path);
    // A revoked/missing assignment must never be resurrected from the device.
    if (result.status !== 0 && result.status < 500) return result;
    reportNetworkFailure();
    const identity = await cache.identity();
    if (!await sameAccount()) return stale();
    if (!identity) return result;
    if (path === '/auth/me') {
      const parsed = schema.safeParse(identity.user);
      if (parsed.success) {
        activateOfflineOwner(identity.user.id);
        epoch = offlineOwnerEpoch();
        return { ok: true, data: parsed.data, offline: true, savedAt: identity.verifiedAt };
      }
    }
    if (ownerId === null || identity.user.id !== ownerId) return stale();
    const snapshot = await cache.read(identity.user.id, path);
    if (!await sameAccount() || currentOfflineOwner() !== ownerId) return stale();
    const parsed = snapshot ? schema.safeParse(snapshot.value) : null;
    return parsed?.success && snapshot ? { ok: true, data: parsed.data, offline: true, savedAt: snapshot.savedAt } : result;
  } catch {
    reportOfflineStatus({ storageFailed: true });
    return await sameAccount().catch(() => false) ? result : stale();
  }
}

const jsonHeaders = { 'Content-Type': 'application/json' };

export function signIn(login: string, password: string): Promise<ApiResult<CrewUser>> {
  const load = () => networkRequest('/auth/login', crewUserSchema, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ login, password }),
  });
  if (typeof window === 'undefined') return load();
  const cache = cachedResources();
  if (!cache) return load();

  const signInWithCache = async (): Promise<ApiResult<CrewUser>> => {
    const revision = createRequestId();
    try {
      await cache.beginSignIn(revision);
      notifyOfflineAccountChanged();
      await clearOfflinePageCache().catch(() => reportOfflineStatus({ storageFailed: true }));
      const result = await load();
      const accepted = await cache.finishSignIn(revision, result.ok ? result.data : null);
      notifyOfflineAccountChanged();
      if (!accepted) return { ok: false, status: 401, code: 'CREW_ACCOUNT_CHANGED' };
      if (result.ok) {
        activateOfflineOwner(result.data.id);
        reportOfflineStatus({ network: 'online', storageFailed: false });
      }
      return result;
    } catch {
      reportOfflineStatus({ storageFailed: true });
      return { ok: false, status: 0, code: 'OFFLINE_STORAGE_FAILED' };
    }
  };

  return typeof navigator !== 'undefined' && navigator.locks
    ? navigator.locks.request('mohd-crew-sign-in', signInWithCache)
    : signInWithCache();
}

export function signOut() {
  return request('/auth/logout', signedOutSchema, { method: 'POST', headers: jsonHeaders, body: '{}' });
}

export function getCrewUser(signal: AbortSignal) {
  return request('/auth/me', crewUserSchema, { signal });
}

export function getVisits(signal: AbortSignal) {
  return request('/visits', visitsSchema, { signal });
}

export function getVisit(id: string, signal: AbortSignal) {
  return request(`/visits/${encodeURIComponent(id)}`, visitDetailSchema, { signal });
}
