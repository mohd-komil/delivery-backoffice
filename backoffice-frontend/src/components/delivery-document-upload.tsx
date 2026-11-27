'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { MotionConfig } from 'motion/react';
import { apiRequest, errorMessage, mutate } from '@/lib/api';
import { detailSchema, type DeliveryDetail } from '@/lib/contracts';
import { sourceLineLabel } from '@/lib/source';
import { DetailIcon } from './delivery-detail-presentation';
import { UploadForm } from './delivery-files';
import { Field, Notice, Pending } from './ui';
import { Button } from './ui/button';
import { Combobox } from './ui/combobox';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog';

// The last delivery stays mounted while closed, retaining its local file and form draft.
// Opening a different delivery remounts this component via its delivery-id key.
export function DeliveryDocumentUploadDialog({ id, open, onClose, onUploaded, refreshKey = 0 }: {
  id: string; open: boolean; onClose: () => void; onUploaded: () => void; refreshKey?: number;
}) {
  const t = useTranslations('documentUpload');
  const docs = useTranslations('operationsFlow');
  const locale = useLocale();
  const [detail, setDetail] = useState<DeliveryDetail | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  const [replacementId, setReplacementId] = useState('');
  const generation = useRef(0);
  const pendingRead = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const current = ++generation.current;
    pendingRead.current = controller;
    void apiRequest(`/deliveries/${id}`, detailSchema, { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted || current !== generation.current) return;
      setDetail((previous) => previous && previous.delivery.version > result.delivery.version ? previous : result);
      setFailure(null); setLoading(false);
    }, (error: unknown) => {
      if (!controller.signal.aborted && current === generation.current) { setFailure(error); setLoading(false); }
    });
    return () => controller.abort();
  }, [id, open, refreshKey, revision]);

  async function command(path: string, body: unknown, method = 'POST') {
    const updated = await mutate(`/deliveries/${id}${path}`, detailSchema, body, method);
    ++generation.current;
    pendingRead.current?.abort();
    setDetail((previous) => previous && previous.delivery.version > updated.delivery.version ? previous : updated);
    setFailure(null); setLoading(false);
    return updated.delivery.version;
  }

  const replacement = detail?.files.find((file) => file.id === replacementId);
  const replaced = new Set(detail?.files.filter((file) => file.status !== 'failed').flatMap((file) => file.supersedesFileId ? [file.supersedesFileId] : []));
  const choices = detail?.files.filter((file) => file.kind === 'document' && file.status === 'ready' && !replaced.has(file.id) && !file.removedAt && !file.sourceWithdrawn) ?? [];
  function dialog(content: ReactNode, uploading = false) {
    return <MotionConfig reducedMotion="user"><Dialog open={open} onOpenChange={(next) => { if (!next && !uploading) onClose(); }}>
      <DialogContent aria-describedby="document-upload-description" className="left-1/2 top-1/2 max-h-[90dvh] w-[min(46rem,calc(100%-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl p-5 sm:p-6"
        onEscapeKeyDown={(event) => { if (uploading) event.preventDefault(); }} onPointerDownOutside={(event) => { if (uploading) event.preventDefault(); }}>
        <header className="mb-5 flex items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3"><span className="detail-heading-icon info shrink-0"><DetailIcon name="file" /></span><div className="min-w-0">
            <DialogTitle className="text-lg font-semibold tracking-tight">{t('title')}</DialogTitle>
            {detail ? <p className="mt-1 break-words font-mono text-xs text-muted-foreground">{detail.delivery.source.pickingName}</p> : null}
          </div></div>
          <Button size="icon" variant="ghost" disabled={uploading} aria-label={t('close')} onClick={onClose}>×</Button>
        </header>
        <p id="document-upload-description" className="mb-4 text-sm text-muted-foreground">{t('help')}</p>
        {failure ? <Notice tone="error">{errorMessage(failure, locale)} <Button size="sm" variant="outline" disabled={loading || uploading} onClick={() => { setLoading(true); setRevision((value) => value + 1); }}>{t('retry')}</Button></Notice> : null}
        {content}
        <p className="mt-4 text-xs text-muted-foreground">{t('draftHint')}</p>
      </DialogContent>
    </Dialog></MotionConfig>;
  }
  if (!detail) return dialog(<Pending>{t('loading')}</Pending>);
  if (detail.delivery.completedAt) return dialog(<Notice>{t('completed')}</Notice>);
  return <UploadForm key={replacementId || 'new'} detail={detail} command={command} replacement={replacement} documentOnly requireScopeChoice
    onUploaded={() => { if (replacementId) setReplacementId(''); onUploaded(); }} renderForm={(form, uploading) => dialog(<>
      <div className="mb-5 rounded-lg border border-border bg-muted/30 p-4">
        <p className="font-medium [overflow-wrap:anywhere]">{detail.delivery.source.customer.name}</p>
        <p className="mt-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">{[detail.delivery.source.customer.address, detail.delivery.source.customer.city].filter(Boolean).join(', ')}</p>
      </div>
      {choices.length ? <div className="mb-4"><Field label={t('chooseReplacement')}><Combobox value={replacementId} disabled={uploading} onChange={(event) => setReplacementId(event.currentTarget.value)}>
        <option value="">{t('newDocument')}</option>{choices.map((file) => {
          const item = detail.delivery.source.items.find((entry) => entry.sourceLineId === file.itemId);
          return <option key={file.id} value={file.id}>{file.name} · {item ? sourceLineLabel(detail.delivery.source, item, locale) : docs('generalDocuments')} · {t('version', { version: (file.documentVersion ?? 0) + 1 })}</option>;
        })}
      </Combobox></Field>{replacement ? <p className="mt-2 text-xs text-muted-foreground">{docs('replaceHelp')}</p> : null}</div> : null}
      {form}
    </>, uploading)} />;
}
