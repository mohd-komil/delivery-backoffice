import { type ZodType } from 'zod';
import { crewUserSchema, signedOutSchema, visitDetailSchema, visitsSchema } from './contracts';
import { networkRequest, type ApiResult } from './transport';
import { cachedResources, isCacheableCrewResource } from '../offline/resource-cache';
import { isOutboxDestination } from '../offline/outbox';
import { activateOfflineOwner, currentOfflineOwner, offlineOwnerEpoch, reportNetworkFailure, reportOfflineStatus, sendDurableCommand } from '../offline/runtime';
import { offlineSendingSuspended } from '../offline/runtime';
import { crewRoutesSchema } from './route-contracts';
import { clearOfflinePageCache } from '../offline/navigation-cache';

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
  const result = await networkRequest(path, schema, { ...init, headers });
  if (!browser || method !== 'GET' || !isCacheableCrewResource(path) || init?.signal?.aborted) return result;
  if (offlineSendingSuspended()) return result;
  // Responses from a previous account cannot enter the current view or its cache.
  if (!current()) return stale();
  const cache = cachedResources();
  if (!cache) { reportOfflineStatus({ storageFailed: true }); return result; }
  try {
    if (result.ok) {
      reportOfflineStatus({ network: 'online' });
      if (path === '/auth/me') {
        const user = crewUserSchema.safeParse(result.data);
        if (user.success) {
          activateOfflineOwner(user.data.id);
          epoch = offlineOwnerEpoch();
          const previous = await cache.identity();
          if (!current()) return stale();
          if (previous && previous.user.id !== user.data.id) await clearOfflinePageCache();
          if (!current()) return stale();
          await cache.rememberIdentity(user.data);
          if (!current()) { await cache.clearOwner(user.data.id); return stale(); }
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
      return current() ? result : stale();
    }
    if (result.status === 401 || result.status === 403) {
      activateOfflineOwner(null);
      if (ownerId) await cache.clearOwner(ownerId);
      await cache.forgetIdentity(ownerId ?? undefined);
      await clearOfflinePageCache();
      return result;
    }
    if ((result.status === 404 || result.status === 410) && ownerId) await cache.remove(ownerId, path);
    // A revoked/missing assignment must never be resurrected from the device.
    if (result.status !== 0 && result.status < 500) return result;
    reportNetworkFailure();
    const identity = await cache.identity();
    if (!current()) return stale();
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
    if (!current() || currentOfflineOwner() !== ownerId) return stale();
    const parsed = snapshot ? schema.safeParse(snapshot.value) : null;
    return parsed?.success && snapshot ? { ok: true, data: parsed.data, offline: true, savedAt: snapshot.savedAt } : result;
  } catch { reportOfflineStatus({ storageFailed: true }); return current() ? result : stale(); }
}

const jsonHeaders = { 'Content-Type': 'application/json' };

export function signIn(login: string, password: string) {
  return request('/auth/login', crewUserSchema, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ login, password }),
  });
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
