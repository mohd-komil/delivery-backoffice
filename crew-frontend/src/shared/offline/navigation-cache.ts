import { crewPath, crewRoutePath } from '../lib/crew-path';

const shellPath = /^\/(?:visits|routes)(?:\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$/i;

type WarmPageResult = { saved: boolean; reason: string };
const warmReasons = new Set(['ready', 'path', 'client_path', 'http', 'content_type', 'too_large', 'changed', 'storage', 'network']);

export async function prepareOfflinePage(path: string): Promise<WarmPageResult> {
  if (!isOfflinePagePath(path)) return { saved: false, reason: 'path' };
  const signal = AbortSignal.timeout(10_000);
  try {
    const response = await fetch(crewPath(path), { method: 'GET', headers: { 'X-Crew-Offline-Action': 'prepare' },
      credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal });
    if (!response.ok) return { saved: false, reason: 'http' };
    if (!response.headers.get('Content-Type')?.includes('application/json')) return { saved: false, reason: 'content_type' };
    const text = await response.text();
    if (text.length > 256) return { saved: false, reason: 'content_type' };
    const data: unknown = JSON.parse(text);
    if (typeof data !== 'object' || data === null || !('saved' in data) || typeof data.saved !== 'boolean'
      || !('reason' in data) || typeof data.reason !== 'string' || !warmReasons.has(data.reason)
      || (data.saved && data.reason !== 'ready')) return { saved: false, reason: 'content_type' };
    return { saved: data.saved, reason: data.reason };
  } catch { return { saved: false, reason: signal.aborted ? 'timeout' : 'network' }; }
}

export function isOfflinePagePath(path: string): path is `/${string}` {
  return path === '/' || shellPath.test(path);
}

export function isOfflineBrowserPagePath(path: string): boolean {
  const route = crewRoutePath(path);
  return route !== null && isOfflinePagePath(route);
}

/** Development must not inherit a previous production shell on the same origin. */
export async function clearCrewDevelopmentCache(): Promise<boolean> {
  let reload = false;
  if (typeof window !== 'undefined' && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    const scope = new URL(crewPath('/'), window.location.origin).href;
    const script = new URL(crewPath('/sw.js'), window.location.origin).href;
    const registration = await navigator.serviceWorker.getRegistration(scope);
    const workers = registration ? [registration.active, registration.waiting, registration.installing].filter((worker) => worker !== null) : [];
    if (registration?.scope === scope && workers.length > 0 && workers.every((worker) => worker.scriptURL === script)) {
      const removed = await registration.unregister();
      reload = removed && navigator.serviceWorker.controller?.scriptURL === script;
    }
  }
  if (typeof caches !== 'undefined') {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith('mohd-crew-')).map((name) => caches.delete(name)));
  }
  return reload;
}

/** Clear page URLs/HTML on logout; shared immutable assets contain no customer data. */
export async function clearOfflinePageCache(): Promise<void> {
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && navigator.serviceWorker.controller) {
    await fetch(crewPath('/sw.js'), { method: 'GET', headers: { 'X-Crew-Offline-Action': 'clear' },
      credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(2000) }).catch(() => undefined);
  }
  if (typeof caches === 'undefined') return;
  const names = await caches.keys();
  await Promise.all(names.filter((name) => name.startsWith('mohd-crew-pages-')).map((name) => caches.delete(name)));
}
