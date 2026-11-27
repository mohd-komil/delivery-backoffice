'use client';

import Image from 'next/image';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { isViewableDocument, loadPrivateDocument } from '@/lib/document-file';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog';

type Preview = { mime: string; url: string; text: string | null };

function DocumentContent({ url, name, retry }: { url: string; name: string; retry: () => void }) {
  const t = useTranslations('documentFiles');
  const [state, setState] = useState<{ kind: 'loading' } | { kind: 'error' } | { kind: 'ready'; preview: Preview }>({ kind: 'loading' });
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void loadPrivateDocument(url, controller.signal).then(async (blob) => {
      const text = blob.type === 'text/plain' ? await blob.text() : null;
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setState({ kind: 'ready', preview: { mime: blob.type, url: objectUrl, text } });
    }).catch(() => { if (!controller.signal.aborted) setState({ kind: 'error' }); });
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [url]);
  if (state.kind === 'loading') return <p className="p-5 text-sm text-muted-foreground" role="status">{t('loading')}</p>;
  if (state.kind === 'error') return <div className="space-y-3 p-5"><p className="text-sm text-destructive" role="alert">{t('unavailable')}</p><Button type="button" variant="outline" size="sm" onClick={retry}>{t('retry')}</Button></div>;
  const preview = state.preview;
  return <>
    <div className="min-h-48 flex-1 overflow-auto rounded-md border border-border bg-muted/30">
      {preview.mime === 'application/pdf' ? <iframe title={name} src={preview.url} referrerPolicy="no-referrer" className="h-[65dvh] min-h-64 w-full border-0" />
        : preview.text !== null ? <pre className="whitespace-pre-wrap break-words p-4 font-mono text-sm">{preview.text}</pre>
          : <Image src={preview.url} alt={name} unoptimized width={1600} height={1200} className="h-auto max-h-[65dvh] w-full object-contain" />}
    </div>
    <a className="self-start text-sm underline underline-offset-4" href={preview.url} download={name}>{t('download')}</a>
  </>;
}

/** Keep a private endpoint as the progressive fallback; ordinary clicks stay in the application. */
export function DocumentViewerLink({ url, name, mime, label = name, className = 'underline underline-offset-4' }: {
  url: string; name: string; mime: string; label?: string; className?: string;
}) {
  const t = useTranslations('documentFiles');
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  return <>
    <a href={url} className={className} onClick={(event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault(); setOpen(true);
    }}>{label}</a>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent aria-describedby={undefined} className="left-1/2 top-1/2 flex max-h-[94dvh] w-[min(70rem,calc(100%-1rem))] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 overflow-auto rounded-xl p-4 sm:p-6">
        <header className="flex items-start justify-between gap-3"><DialogTitle className="min-w-0 break-words text-lg font-semibold">{name}</DialogTitle><Button type="button" variant="ghost" size="icon" aria-label={t('close')} onClick={() => setOpen(false)}>×</Button></header>
        {open ? isViewableDocument(mime) ? <DocumentContent key={attempt} url={url} name={name} retry={() => setAttempt((value) => value + 1)} /> : <p role="alert">{t('unsupported')}</p> : null}
      </DialogContent>
    </Dialog>
  </>;
}
