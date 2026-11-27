'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { confirmationTokenFromFragment, publicConfirmationRequest, type PublicConfirmation } from '@/lib/customer-confirmation';
import { formatDateTime } from '@/lib/time';
import { LanguageSelector } from './language-selector';
import { Button } from './ui/button';
import { Card, CardContent, CardHeader } from './ui/card';

export function PublicVisitConfirmation() {
  const t = useTranslations('customerConfirmation');
  const locale = useLocale();
  const token = useRef<string | null>(null);
  const active = useRef<AbortController | null>(null);
  const [result, setResult] = useState<PublicConfirmation | null>(null);
  const [busy, setBusy] = useState<'preview' | 'confirm' | null>('preview');
  const [failed, setFailed] = useState(false);

  const request = useCallback(async (action: 'preview' | 'confirm') => {
    if (!token.current || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(action); setFailed(false);
    try {
      const reply = await publicConfirmationRequest(action, token.current, controller.signal);
      if (!controller.signal.aborted) setResult(reply);
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (active.current === controller) { active.current = null; setBusy(null); }
    }
  }, []);

  useEffect(() => {
    token.current ??= confirmationTokenFromFragment(window.location.hash);
    const historyState: unknown = window.history.state;
    if (window.location.hash) window.history.replaceState(historyState, '', window.location.pathname);
    if (token.current) void request('preview');
    else { setResult({ status: 'invalid', visit: null }); setBusy(null); }
    return () => { active.current?.abort(); active.current = null; };
  }, [request]);

  const status = result?.status;
  const visit = result?.visit;
  return <main className="flex min-h-dvh flex-col bg-background px-4 py-6 text-foreground sm:py-12">
    <div className="mx-auto flex w-full max-w-lg justify-end"><LanguageSelector /></div>
    <Card className="mx-auto my-auto w-full max-w-lg">
      <CardHeader className="space-y-3 border-b border-border p-6">
        <p className="text-xs font-medium tracking-widest text-muted-foreground">MOHD · DELIVERY</p>
        <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
        <p className="text-sm text-muted-foreground">{t('intro')}</p>
      </CardHeader>
      <CardContent className="space-y-5 p-6" aria-busy={busy !== null}>
        {busy === 'preview' && !result ? <p role="status">{t('loading')}</p> : null}
        {visit ? <section className="space-y-3 rounded-lg border border-border bg-muted/40 p-4" aria-label={t('date')}>
          <p className="font-mono text-sm">{visit.pickingName}</p>
          <p className="text-xs text-muted-foreground">{t('date')}</p>
          <p className="font-medium"><time dateTime={visit.startsAt}>{formatDateTime(visit.startsAt, locale)}</time><br />→ <time dateTime={visit.endsAt}>{formatDateTime(visit.endsAt, locale)}</time></p>
          <p className="text-xs text-muted-foreground">{t('zone')}</p>
        </section> : null}
        {status ? <div role="status" className={`space-y-2 rounded-lg border p-4 ${status === 'confirmed' ? 'border-[var(--success-border)] bg-[var(--success-bg)] text-[var(--success-fg)]' : 'border-border'}`}>
          <h2 className="text-base font-semibold">{t(status)}</h2>
          {status !== 'pending' ? <p className="text-sm">{t(status === 'confirmed' ? 'confirmedHint' : status === 'expired' ? 'expiredHint' : status === 'invalid' ? 'invalidHint' : 'unavailableHint')}</p> : null}
        </div> : null}
        {failed ? <div role="alert" className="space-y-3 rounded-lg border border-border p-4"><p className="text-sm">{t('failed')}</p><Button variant="outline" disabled={busy !== null} onClick={() => void request('preview')}>{t('retry')}</Button></div> : null}
        {status === 'pending' && visit && !failed ? <Button className="min-h-12 w-full text-sm" disabled={busy !== null} onClick={() => void request('confirm')}>{t(busy === 'confirm' ? 'confirming' : 'confirm')}</Button> : null}
      </CardContent>
    </Card>
  </main>;
}
