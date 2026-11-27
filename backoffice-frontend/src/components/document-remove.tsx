'use client';

import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { ActionForm, Field, textField } from './ui';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog';

export function DocumentRemove({ fileId, name, version, command }: {
  fileId: string; name: string; version: number; command: (path: string, body: unknown, method?: string) => Promise<number>;
}) {
  const t = useTranslations('documentFiles');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const receipt = useRef<{ reason: string; requestId: string } | null>(null);
  return <>
    <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(true)}>{t('remove')}</Button>
    <Dialog open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }}>
      <DialogContent aria-describedby="document-remove-hint" className="left-1/2 top-1/2 max-h-[90dvh] w-[min(34rem,calc(100%-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-auto rounded-xl p-5"
        onEscapeKeyDown={(event) => { if (busy) event.preventDefault(); }} onPointerDownOutside={(event) => { if (busy) event.preventDefault(); }}>
        <DialogTitle className="text-lg font-semibold">{t('removeTitle')}</DialogTitle>
        <p className="mt-2 break-words text-sm font-medium">{name}</p><p id="document-remove-hint" className="my-3 text-sm text-muted-foreground">{t('removeHint')}</p>
        {open ? <ActionForm dataVersion={version} submitLabel={t('confirmRemove')} successMessage={t('removedSaved')} onSubmit={async (data) => {
          const reason = textField(data, 'reason');
          if (receipt.current?.reason !== reason) receipt.current = { reason, requestId: crypto.randomUUID() };
          setBusy(true);
          try {
            const saved = await command(`/files/${fileId}/remove`, { version, requestId: receipt.current.requestId, reason });
            receipt.current = null; setOpen(false); return saved;
          } finally { setBusy(false); }
        }}><Field label={t('removeReason')}><textarea name="reason" required maxLength={2000} rows={3} /></Field></ActionForm> : null}
        <Button type="button" variant="outline" disabled={busy} className="mt-3" onClick={() => setOpen(false)}>{t('cancel')}</Button>
      </DialogContent>
    </Dialog>
  </>;
}
