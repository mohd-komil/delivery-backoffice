'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useCrewParticipant } from '@/shared/api/crew-participant';
import { draftSessionEndedEvent, draftSessionResumedEvent } from '@/shared/lib/private-drafts';
import { deviceFormDrafts, type FormDraft } from '@/shared/offline/form-drafts';
import { subscribeAcknowledgements } from '@/shared/offline/runtime';

type DraftStatus = 'loading' | 'saving' | 'saved' | 'failed' | 'idle';
type State<T> = { key: string; value: T; ready: boolean; status: DraftStatus };

/** Only restores local fields. Sending always requires an explicit form submission. */
export function useFormDraft<T extends FormDraft>(visitId: string, initial: T, select: (draft: FormDraft) => T | null) {
  const ownerId = useCrewParticipant();
  const key = JSON.stringify([ownerId, visitId, initial.kind]);
  const storage = useMemo(() => deviceFormDrafts(), []);
  const revision = useRef(0);
  const suspended = useRef(false);
  const mounted = useRef(true);
  const [state, setState] = useState<State<T>>({ key, value: initial, ready: !ownerId, status: ownerId ? 'loading' : 'idle' });
  const active = state.key === key ? state : { key, value: initial, ready: false, status: 'loading' as const };

  useEffect(() => {
    mounted.current = true;
    suspended.current = false;
    let cancelled = false;
    const endSession = () => { suspended.current = true; revision.current++; setState((current) => ({ ...current, ready: false })); };
    const resumeSession = () => { suspended.current = false; setState((current) => ({ ...current, ready: true })); };
    window.addEventListener(draftSessionEndedEvent, endSession);
    window.addEventListener(draftSessionResumedEvent, resumeSession);
    if (ownerId) {
      const loaded = storage ? storage.read(ownerId, visitId, initial.kind) : Promise.reject(new Error('Draft storage unavailable'));
      void loaded.then((draft) => {
        if (cancelled || suspended.current) return;
        const value = draft && select(draft);
        setState({ key, value: value ?? initial, ready: true, status: value ? 'saved' : 'idle' });
      }).catch(() => {
        if (!cancelled && !suspended.current) setState({ key, value: initial, ready: true, status: 'failed' });
      });
    }
    return () => {
      cancelled = true;
      mounted.current = false;
      window.removeEventListener(draftSessionEndedEvent, endSession);
      window.removeEventListener(draftSessionResumedEvent, resumeSession);
    };
  }, [initial, key, ownerId, select, storage, visitId]);

  useEffect(() => subscribeAcknowledgements((command) => {
    const path = `/visits/${encodeURIComponent(visitId)}/${initial.kind === 'issue' ? 'issues' : 'attempt-failure'}`;
    if (!ownerId || !storage || suspended.current || command.ownerId !== ownerId || command.path !== path) return;
    const currentRevision = revision.current;
    void storage.acknowledge(ownerId, visitId, initial.kind, command.requestId).then(() => storage.read(ownerId, visitId, initial.kind)).then((draft) => {
      if (!mounted.current || suspended.current || revision.current !== currentRevision) return;
      const value = draft && select(draft);
      setState({ key, value: value ?? initial, ready: true, status: value ? 'saved' : 'idle' });
    }).catch(() => {
      if (mounted.current && !suspended.current && revision.current === currentRevision) setState((current) => ({ ...current, status: 'failed' }));
    });
  }), [initial, key, ownerId, select, storage, visitId]);

  function update(value: T) {
    if (!active.ready || suspended.current) return;
    const currentRevision = ++revision.current;
    setState({ key, value, ready: true, status: ownerId ? 'saving' : 'idle' });
    if (!ownerId) return;
    const saved = storage ? storage.save(ownerId, visitId, value) : Promise.reject(new Error('Draft storage unavailable'));
    void saved.then(() => {
      if (mounted.current && !suspended.current && revision.current === currentRevision) setState((current) => ({ ...current, status: 'saved' }));
    }).catch(() => {
      if (mounted.current && !suspended.current && revision.current === currentRevision) setState((current) => ({ ...current, status: 'failed' }));
    });
  }

  async function clear() {
    const currentRevision = ++revision.current;
    try {
      if (ownerId) {
        if (!storage) throw new Error('Draft storage unavailable');
        await storage.remove(ownerId, visitId, initial.kind);
      }
      if (mounted.current && !suspended.current && revision.current === currentRevision) setState({ key, value: initial, ready: true, status: 'idle' });
    } catch {
      if (mounted.current && !suspended.current && revision.current === currentRevision) setState({ key, value: initial, ready: true, status: 'failed' });
    }
  }

  async function markPending(requestId: string) {
    if (!ownerId || suspended.current) return;
    try {
      if (!storage || !await storage.markPending(ownerId, visitId, initial.kind, requestId)) throw new Error('Draft submission could not be saved');
    } catch {
      if (mounted.current && !suspended.current) setState((current) => ({ ...current, status: 'failed' }));
    }
  }

  return { value: active.value, ready: active.ready, status: active.status, update, clear, markPending };
}
