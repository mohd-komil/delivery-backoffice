'use client';

import Image from 'next/image';
import { useTranslations } from 'next-intl';
import { Dialog } from 'radix-ui';
import { useEffect, useRef, useState } from 'react';
import { isViewableDocument, loadPrivateDocument } from '@/shared/lib/document-file';
import { Button } from './button';

type Preview = { mime: string; url: string; text: string | null };

function DocumentContent({ url, name, retry }: { url: string; name: string; retry: () => void }) {
  const t = useTranslations('documents');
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
  if (state.kind === 'loading') return <p className="p-5 text-sm text-muted" role="status">{t('loading')}</p>;
  if (state.kind === 'error') return <div className="space-y-3 p-5"><p className="text-sm text-destructive" role="alert">{t('unavailable')}</p><Button variant="secondary" onClick={retry}>{t('retry')}</Button></div>;
  const preview = state.preview;
  return <>
    <div className="min-h-48 flex-1 overflow-auto rounded-md border border-border bg-[var(--muted-surface)]">
      {preview.mime === 'application/pdf' ? <iframe title={name} src={preview.url} referrerPolicy="no-referrer" className="h-[65dvh] min-h-64 w-full border-0" />
        : preview.text !== null ? <pre className="whitespace-pre-wrap break-words p-4 font-mono text-sm">{preview.text}</pre>
          : <Image src={preview.url} alt={name} unoptimized width={1600} height={1200} className="h-auto max-h-[65dvh] w-full object-contain" />}
    </div>
    <a className="self-start text-sm underline underline-offset-4" href={preview.url} download={name}>{t('download')}</a>
  </>;
}

export function DocumentViewerLink({ url, name, mime }: { url: string; name: string; mime: string }) {
  const t = useTranslations('documents');
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const trigger = useRef<HTMLAnchorElement>(null);
  return <Dialog.Root open={open} onOpenChange={setOpen}>
    <a ref={trigger} className="inline-flex min-h-8 items-center gap-1.5 wrap-anywhere text-sm underline underline-offset-4" href={url}
      onClick={(event) => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) { event.preventDefault(); setOpen(true); } }}>{name}</a>
    <Dialog.Portal><Dialog.Overlay className="fixed inset-0 z-[70] bg-black/55" />
      <Dialog.Content aria-describedby={undefined} onCloseAutoFocus={(event) => { event.preventDefault(); trigger.current?.focus(); }} className="fixed left-1/2 top-1/2 z-[80] flex max-h-[94dvh] w-[min(70rem,calc(100%-1rem))] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 overflow-auto rounded-xl border border-border bg-background p-4 text-foreground shadow-xl outline-none sm:p-6">
        <header className="flex items-start justify-between gap-3"><Dialog.Title className="min-w-0 break-words text-lg font-semibold">{name}</Dialog.Title><Dialog.Close asChild><Button variant="ghost" aria-label={t('close')}>×</Button></Dialog.Close></header>
        {open ? isViewableDocument(mime) ? <DocumentContent key={attempt} url={url} name={name} retry={() => setAttempt((value) => value + 1)} /> : <p role="alert">{t('unsupported')}</p> : null}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
