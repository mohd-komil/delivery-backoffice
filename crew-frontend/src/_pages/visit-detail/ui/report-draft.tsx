'use client';

import { Dialog } from 'radix-ui';
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { useCrewParticipant } from '@/shared/api/crew-participant';
import type { VisitDetail } from '@/shared/api/contracts';
import { deviceDrafts } from '@/shared/lib/private-drafts';
import { subscribeAcknowledgements } from '@/shared/offline/runtime';
import { removePendingReportCommand } from '../model/report-acknowledgements';
import { Button } from '@/shared/ui/button';
import { Notice } from '@/shared/ui/feedback';
import { retryFinishVisit } from '../api/commands';
import type { VisitActions } from '../model/actions';
import { readReportDraft, type ReportDraft } from '../model/report-storage';
import { rejectedReportCode, reportForEditing } from '../model/report-rejection';

export function DiscardDraft({ onDiscard, disabled }: { onDiscard: () => Promise<void>; disabled: boolean }) {
  const t = useTranslations('reportDraft');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  return <Dialog.Root open={open} onOpenChange={setOpen}>
    <Dialog.Trigger asChild><Button variant="ghost" disabled={disabled}>{t('discard')}</Button></Dialog.Trigger>
    <Dialog.Portal><Dialog.Overlay className="fixed inset-0 z-[70] bg-black/55" />
      <Dialog.Content className="route-return-dialog panel detail-section">
        <Dialog.Title className="text-lg font-semibold">{t('discardTitle')}</Dialog.Title>
        <Dialog.Description className="text-muted">{t('discardHint')}</Dialog.Description>
        {failed ? <Notice>{t('failed')}</Notice> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Dialog.Close asChild><Button variant="secondary" disabled={busy}>{t('cancel')}</Button></Dialog.Close>
          <Button disabled={busy} onClick={() => {
            setBusy(true); setFailed(false);
            void onDiscard().then(() => setOpen(false)).catch(() => setFailed(true)).finally(() => setBusy(false));
          }}>{t('discardConfirm')}</Button>
        </div>
      </Dialog.Content></Dialog.Portal>
  </Dialog.Root>;
}

type DraftState = { ownerId: string | null; visitId: string; ready: boolean; failed: boolean; draft: ReportDraft | null; generation: number };

export function ReportDraftBoundary({ visit, actions, children }: {
  visit: VisitDetail; actions: VisitActions;
  children: (initial: ReportDraft | null, ownerId: string | null, storageFailed: boolean, onDiscard: () => Promise<void>) => ReactNode;
}) {
  const ownerId = useCrewParticipant();
  const t = useTranslations('reportDraft');
  const [state, setState] = useState<DraftState>({ ownerId, visitId: visit.id, ready: ownerId === null, failed: false, draft: null, generation: 0 });
  const [loadRevision, setLoadRevision] = useState(0);
  useEffect(() => subscribeAcknowledgements((command) => {
    if (command.ownerId === ownerId && command.aggregateId === visit.id && command.path.endsWith('/finish')) {
      setLoadRevision((previous) => previous + 1);
    }
  }), [ownerId, visit.id]);
  useEffect(() => {
    if (!ownerId) return;
    let active = true;
    const storage = deviceDrafts();
    const result = storage ? storage.read(ownerId, visit.id) : Promise.reject(new Error('Storage unavailable'));
    void result.then((raw: unknown) => {
      const draft = readReportDraft(raw, ownerId, visit.id);
      if (active) setState({ ownerId, visitId: visit.id, ready: true, failed: raw !== null && draft === null, draft, generation: 0 });
    }).catch(() => { if (active) setState({ ownerId, visitId: visit.id, ready: true, failed: true, draft: null, generation: 0 }); });
    return () => { active = false; };
  }, [ownerId, visit.id, loadRevision]);

  async function discard() {
    try {
      if (ownerId) {
        const storage = deviceDrafts(); if (!storage) throw new Error('Storage unavailable');
        const pending = state.draft?.pending;
        if (pending) await removePendingReportCommand(ownerId, visit.id, pending.requestId);
        await storage.remove(ownerId, visit.id);
      }
      setState((previous) => ({ ...previous, draft: null, failed: false, generation: previous.generation + 1 }));
    } catch { setState((previous) => ({ ...previous, failed: true })); throw new Error('Draft removal failed'); }
  }

  if (!state.ready || state.ownerId !== ownerId || state.visitId !== visit.id) return <p role="status">{t('loading')}</p>;
  if (state.failed && !state.draft) return <div className="grid gap-2">
    <Notice>{t('failed')}</Notice>
    <Button variant="secondary" onClick={() => { setState((previous) => ({ ...previous, ready: false })); setLoadRevision((previous) => previous + 1); }}>{t('retrySave')}</Button>
    <DiscardDraft disabled={actions.busy !== null} onDiscard={discard} />
  </div>;
  if (state.draft?.pending) {
    const pending = state.draft.pending;
    const savedDraft = state.draft;
    return <div className="grid gap-3">
      <Notice tone="info">{t(pending.rejectedCode ? 'rejected' : 'pending')}</Notice>
      {state.failed ? <Notice>{t('failed')}</Notice> : null}
      {pending.rejectedCode ? <Button variant="secondary" disabled={actions.busy !== null} onClick={() => {
        const next = reportForEditing(savedDraft);
        const storage = deviceDrafts();
        if (!ownerId || !next || !storage) { setState((previous) => ({ ...previous, failed: true })); return; }
        void removePendingReportCommand(ownerId, visit.id, pending.requestId).then(() => storage.save(ownerId, visit.id, next)).then(() => {
          setState((previous) => ({ ...previous, draft: next, failed: false, generation: previous.generation + 1 }));
        }).catch(() => setState((previous) => ({ ...previous, failed: true })));
      }}>{t('editRejected')}</Button> : <Button disabled={actions.busy !== null} onClick={() => { void actions.run('finish', async () => {
        const result = await retryFinishVisit(visit.id, pending.body);
        if (result.ok && ownerId) {
          try { await deviceDrafts()?.remove(ownerId, visit.id); setState((previous) => ({ ...previous, draft: null })); }
          catch { setState((previous) => ({ ...previous, failed: true })); }
        } else if (!result.ok && ownerId) {
          const code = rejectedReportCode(result);
          if (code) {
            const rejected: ReportDraft = { ...savedDraft, pending: { ...pending, rejectedCode: code } };
            try {
              const storage = deviceDrafts(); if (!storage) throw new Error('Storage unavailable');
              await storage.save(ownerId, visit.id, rejected);
              setState((previous) => ({ ...previous, draft: rejected }));
            } catch { setState((previous) => ({ ...previous, failed: true })); }
          }
        }
        return result;
      }); }}>{t('check')}</Button>}
      <DiscardDraft disabled={actions.busy !== null} onDiscard={discard} />
    </div>;
  }
  return <div key={state.generation}>{children(state.draft, ownerId, state.failed, discard)}</div>;
}
