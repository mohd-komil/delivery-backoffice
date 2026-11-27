'use client';

import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { crewPath } from '../lib/crew-path';
import { clearCrewDevelopmentCache, isOfflineBrowserPagePath, isOfflinePagePath, prepareOfflinePage } from '../offline/navigation-cache';
import { offlineStatus, offlineStatusEvent, reportOfflineStatus } from '../offline/runtime';

function isDisconnected() {
  const network = offlineStatus().network;
  return !navigator.onLine || network === 'offline' || network === 'unavailable';
}

export function RegisterWorker() {
  const pathname = usePathname();
  const updateRequested = useRef(false);

  useEffect(() => {
    if (process.env.NODE_ENV !== 'development') return;
    void clearCrewDevelopmentCache().then((reload) => {
      // unregister() releases future documents; reload also releases this controller.
      if (reload) window.location.reload();
    }).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' || !window.isSecureContext || !('serviceWorker' in navigator)) return;
    let active = true;
    let preparation = 0;
    const warm = () => {
      if (isDisconnected() || !isOfflinePagePath(pathname)) return;
      const attempt = ++preparation;
      void navigator.serviceWorker.ready.then(async (registration) => {
        if (!active || !registration.active) return;
        const result = await prepareOfflinePage(pathname);
        if (!active || preparation !== attempt || window.location.pathname !== crewPath(pathname)) return;
        reportOfflineStatus({ pagePrepared: result.saved ? 'ready' : 'failed' });
        window.dispatchEvent(new CustomEvent('crew-offline-page-ready', { detail: { path: pathname, ...result } }));
        if (!result.saved) console.warn(`Crew offline preparation: ${result.reason}`);
      }).catch(() => undefined);
    };
    let disconnected = isDisconnected();
    const statusChanged = () => {
      const next = isDisconnected();
      if (disconnected && !next) warm();
      disconnected = next;
    };
    void navigator.serviceWorker.register(crewPath('/sw.js'), { scope: crewPath('/') }).then((registration) => {
      if (!active) return;
      warm();
      if (!updateRequested.current) {
        updateRequested.current = true;
        void registration.update().catch(() => undefined);
      }
    }).catch(() => {
      // Installation support is optional; the online application remains usable.
    });
    window.addEventListener('online', warm);
    window.addEventListener(offlineStatusEvent, statusChanged);
    navigator.serviceWorker.addEventListener('controllerchange', warm);
    return () => {
      active = false;
      window.removeEventListener('online', warm);
      window.removeEventListener(offlineStatusEvent, statusChanged);
      navigator.serviceWorker.removeEventListener('controllerchange', warm);
    };
  }, [pathname]);

  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' || !window.isSecureContext || !('serviceWorker' in navigator)) return;
    // Next links normally request RSC payloads. Offline, use the cached document.
    const navigateOffline = (event: MouseEvent) => {
      if (!isDisconnected() || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!(link instanceof HTMLAnchorElement) || link.target === '_blank' || link.hasAttribute('download')) return;
      const url = new URL(link.href);
      if (url.origin !== window.location.origin || url.search || !isOfflineBrowserPagePath(url.pathname)) return;
      if (url.pathname === window.location.pathname && url.hash) return;
      event.preventDefault();
      event.stopPropagation();
      window.location.assign(url.href);
    };
    const restoreOffline = () => { if (isDisconnected()) window.location.reload(); };
    document.addEventListener('click', navigateOffline, true);
    window.addEventListener('popstate', restoreOffline);
    return () => {
      document.removeEventListener('click', navigateOffline, true);
      window.removeEventListener('popstate', restoreOffline);
    };
  }, []);

  return null;
}
