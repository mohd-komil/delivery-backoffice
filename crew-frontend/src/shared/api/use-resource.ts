'use client';

import { crewPath } from '../lib/crew-path';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiResult } from './client';
import { pollWhileVisible } from './visible-polling';
import { offlineAccountChangedEvent, offlineAuthChangedEvent, refreshResourcesEvent, syncedEvent } from '../offline/runtime';

export type ResourceState<T> =
  | { state: 'loading' }
  | { state: 'ready'; data: T; checkedAt: string; refreshError: number | null; offline?: boolean; savedAt?: number }
  | { state: 'error'; status: number };

function isTransient(status: number) {
  return status === 0 || status === 429 || status >= 500;
}

export function useCrewResource<T>(load: (signal: AbortSignal) => Promise<ApiResult<T>>, revision?: (data: T) => number, pollWhile?: (data: T) => boolean) {
  const [resource, setResource] = useState<ResourceState<T>>({ state: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const active = useRef<AbortController | null>(null);

  const loadData = useCallback(() => {
    if (active.current) return Promise.resolve();

    const controller = new AbortController();
    active.current = controller;
    return load(controller.signal).then((result) => {
      if (active.current !== controller) return;

      active.current = null;
      if (result.ok) {
        // Schedule grouping uses today's clock; snapshot age has a separate field.
        const checkedAt = new Date().toISOString();
        setResource((previous) => ({
          state: 'ready',
          data: previous.state === 'ready' && revision && revision(previous.data) > revision(result.data) ? previous.data : result.data,
          checkedAt,
          refreshError: null,
          offline: result.offline ?? false,
          savedAt: result.savedAt,
        }));
        return;
      }

      const status = result.status;
      setResource((previous) => previous.state === 'ready' && isTransient(status)
        ? { ...previous, refreshError: status }
        : { state: 'error', status });

      if (status === 401) window.location.replace(crewPath('/login'));
    });
  }, [load, revision]);

  useEffect(() => {
    void loadData();

    const onVisible = () => {
      if (document.visibilityState === 'visible') void loadData();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) void loadData();
    };
    const onAccountChanged = () => {
      active.current?.abort();
      active.current = null;
      setResource({ state: 'loading' });
      void loadData();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('online', onVisible);
    window.addEventListener(syncedEvent, onVisible);
    window.addEventListener(offlineAuthChangedEvent, onVisible);
    window.addEventListener(offlineAccountChangedEvent, onAccountChanged);
    window.addEventListener(refreshResourcesEvent, onVisible);

    return () => {
      active.current?.abort();
      active.current = null;
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('online', onVisible);
      window.removeEventListener(syncedEvent, onVisible);
      window.removeEventListener(offlineAuthChangedEvent, onVisible);
      window.removeEventListener(offlineAccountChangedEvent, onAccountChanged);
      window.removeEventListener(refreshResourcesEvent, onVisible);
    };
  }, [loadData]);

  const shouldPoll = resource.state === 'ready' && Boolean(pollWhile?.(resource.data));
  useEffect(() => {
    if (!shouldPoll) return;
    return pollWhileVisible(loadData, 5000);
  }, [loadData, shouldPoll]);

  function refresh() {
    if (active.current) return;
    setRefreshing(true);
    void loadData().finally(() => setRefreshing(false));
  }

  function revalidate() {
    active.current?.abort();
    active.current = null;
    return loadData();
  }

  function publish(data: T) {
    const checkedAt = new Date().toISOString();
    setResource((previous) => previous.state === 'ready' && (!revision || revision(data) >= revision(previous.data))
      ? { state: 'ready', data, checkedAt, refreshError: null }
      : previous);
  }

  return { resource, refreshing, refresh, revalidate, publish };
}
