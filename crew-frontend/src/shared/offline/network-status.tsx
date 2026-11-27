'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Dialog } from 'radix-ui';
import { Button } from '../ui/button';
import { Icon } from '../ui/icon';
import { deviceOutbox, subscribeOutbox, type QueuedCommand } from './outbox';
import { activateOfflineOwner, discardOfflineCommand, offlineStatus, offlineStatusEvent, refreshResourcesEvent, reportOfflineStatus, synchronizeOffline } from './runtime';

function actionKey(path: string) {
  if (path.includes('/checklist/')) return 'checklist';
  const action = path.split('/').at(-1);
  return action === 'start' || action === 'finish' || action === 'issues' || action === 'attempt-failure'
    || action === 'depart' || action === 'returning' || action === 'return' ? action : 'queued';
}

export function NetworkStatus({ ownerId, savedAt }: { ownerId: string; savedAt?: number }) {
  const t = useTranslations('offline');
  const locale = useLocale();
  const [connection, setConnection] = useState(offlineStatus);
  const [commands, setCommands] = useState<QueuedCommand[]>([]);
  const [confirmedCount, setConfirmedCount] = useState(0);
  const [discarding, setDiscarding] = useState<QueuedCommand | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    activateOfflineOwner(ownerId);
    let active = true;
    async function read() {
      try {
        const outbox = deviceOutbox();
        if (!outbox) throw new Error('Storage unavailable');
        const [entries, receipts] = await Promise.all([outbox.list(ownerId), outbox.receipts(ownerId)]);
        if (active) { setCommands(entries); setConfirmedCount(receipts.length); }
      } catch { if (active) reportOfflineStatus({ storageFailed: true }); }
    }
    const onStatus = () => { if (active) setConnection(offlineStatus()); };
    const sync = () => { void synchronizeOffline(ownerId).then(read); };
    const online = () => { reportOfflineStatus({ network: 'unknown' }); sync(); };
    const offline = () => reportOfflineStatus({ network: 'offline' });
    const visible = () => { if (document.visibilityState === 'visible') { void read(); sync(); } };
    const unsubscribe = subscribeOutbox(() => { void read(); });
    window.addEventListener(offlineStatusEvent, onStatus);
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    document.addEventListener('visibilitychange', visible);
    const timer = window.setInterval(visible, 5000);
    if (!navigator.onLine) offline();
    void read(); sync();
    return () => {
      active = false;
      activateOfflineOwner(null);
      unsubscribe(); window.clearInterval(timer);
      window.removeEventListener(offlineStatusEvent, onStatus);
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offline);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [ownerId]);

  async function retry(command: QueuedCommand) {
    if (busy) return;
    setBusy(true);
    try {
      const outbox = deviceOutbox();
      if (!outbox) throw new Error('Storage unavailable');
      await outbox.retry(ownerId, command.requestId);
      await synchronizeOffline(ownerId);
    } catch { reportOfflineStatus({ storageFailed: true }); }
    finally { setBusy(false); }
  }
  async function discard() {
    if (!discarding || busy) return;
    setBusy(true);
    try {
      const outbox = deviceOutbox();
      if (!outbox) throw new Error('Storage unavailable');
      if (!await discardOfflineCommand(discarding)) throw new Error('Action is already sending');
      setDiscarding(null);
    } catch { reportOfflineStatus({ storageFailed: true }); }
    finally { setBusy(false); }
  }
  const disconnected = connection.network === 'offline' || connection.network === 'unavailable';
  const sending = commands.some((command) => command.status === 'sending');
  const checking = connection.network === 'unknown';
  if (!disconnected && !checking && !connection.storageFailed && connection.pagePrepared !== 'failed' && commands.length === 0 && confirmedCount === 0 && !savedAt) return null;
  const time = savedAt ? new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Rome' }).format(savedAt) : null;
  const title = connection.network === 'offline' ? t('offline') : connection.network === 'unavailable' ? t('unavailable')
    : checking ? t('checking') : sending ? t('syncing') : confirmedCount > 0 ? t('confirmedTitle') : t('online');

  return <section aria-label={t('details')} className="panel mb-4 overflow-hidden rounded-xl!">
    <div className={`flex items-center gap-3 border-b border-border px-4 py-3 ${disconnected ? 'bg-[var(--warning-bg)] text-[var(--warning-fg)]' : 'bg-[var(--info-bg)] text-[var(--info-fg)]'}`}>
      <span className={`grid size-9 shrink-0 place-items-center rounded-full border border-current/20 ${checking || sending ? 'spinning-icon' : ''}`}>
        <Icon name={checking || sending ? 'refresh' : connection.network === 'offline' ? 'wifiOff' : connection.network === 'unavailable' ? 'cloud' : 'check'} size={19} />
      </span>
      <div className="min-w-0 flex-1">
        <p role="status" aria-live="polite" className="text-sm font-semibold leading-snug">{title}</p>
        {commands.length ? <p className="mt-0.5 text-xs opacity-90">{t('pending', { count: commands.length })}</p> : null}
        {confirmedCount > 0 ? <p className="mt-0.5 text-xs opacity-90">{t('confirmedCount', { count: confirmedCount })}</p> : null}
      </div>
    </div>
    <div className="grid gap-2 p-4">
    {time ? <p className="text-muted text-sm">{t('cached', { time })}</p> : null}
    {connection.network === 'unavailable' ? <p className="text-muted text-sm">{t('unavailableHint')}</p> : null}
    {connection.storageFailed ? <p role="alert" className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] p-3 text-sm text-[var(--danger-fg)]">{t('storage')}</p> : null}
    {connection.pagePrepared === 'failed' ? <p role="status" className="text-muted text-sm">{t('preparingFailed')}</p> : null}
    {confirmedCount > 0 ? <div className="grid gap-2"><p role="status" className="text-muted text-sm">{t('confirmedCleanup')}</p>
      <Button variant="secondary" className="justify-self-start" disabled={busy} onClick={() => {
        setBusy(true); void synchronizeOffline(ownerId).finally(() => setBusy(false));
      }}>{busy ? <span className="spinning-icon"><Icon name="refresh" size={16} /></span> : null}{t('retryCleanup')}</Button>
    </div> : null}
    {commands.length > 0 ? <p className="text-muted text-sm">{t('hint')}</p> : null}
    {disconnected ? <details className="text-muted text-xs"><summary className="min-h-11 cursor-pointer py-3 font-medium">{t('offlineOptions')}</summary><p>{t('shellHint')}</p></details> : null}
    {disconnected || checking || connection.storageFailed || connection.pagePrepared === 'failed' ? <Button variant="secondary" className="justify-self-start" disabled={checking} onClick={() => {
      reportOfflineStatus({ network: 'unknown' });
      window.dispatchEvent(new Event(refreshResourcesEvent));
      void synchronizeOffline(ownerId);
    }}><span className={checking ? 'spinning-icon' : ''}><Icon name="refresh" size={16} /></span>{checking ? t('checking') : t('retryConnection')}</Button> : null}
    {commands.some((command) => command.path.endsWith('/start')) ? <p className="text-muted text-sm">{t('startTiming')}</p> : null}
    {commands.length ? <details>
      <summary className="min-h-11 cursor-pointer py-2 font-medium">{t('details')}</summary>
      <ul className="grid gap-3">
        {commands.map((command) => <li key={command.requestId} className="grid gap-2 rounded-lg border border-border p-3">
          <p className="text-sm font-semibold">{t(actionKey(command.path))} · {t(command.status)}</p>
          {command.status === 'review' ? <p className="text-muted text-sm">{t(command.lastError?.code === 'OUTBOX_EXPIRED' || command.lastError?.code === 'OUTBOX_CLOCK_CHANGED' ? 'expired' : 'reviewHint')}</p> : null}
          <div className="flex flex-wrap gap-2">
            <a className="button button-secondary" href={`/${command.aggregateKind === 'route' ? 'routes' : 'visits'}/${command.aggregateId}`}>{t(command.aggregateKind === 'route' ? 'route' : 'visit')}</a>
            <Button variant="secondary" disabled={busy || command.status === 'sending' || command.lastError?.code === 'OUTBOX_EXPIRED' || command.lastError?.code === 'OUTBOX_CLOCK_CHANGED'} onClick={() => void retry(command)}>{t('retry')}</Button>
            <Button variant="ghost" disabled={busy || command.status === 'sending'} onClick={() => setDiscarding(command)}>{t('discard')}</Button>
          </div>
        </li>)}
      </ul>
    </details> : null}
    </div>
    <Dialog.Root open={discarding !== null} onOpenChange={(open) => { if (!open && !busy) setDiscarding(null); }}>
      <Dialog.Portal><Dialog.Overlay className="fixed inset-0 z-[70] bg-black/55" />
        <Dialog.Content className="route-return-dialog panel detail-section">
          <Dialog.Title className="text-lg font-semibold">{t('discardTitle')}</Dialog.Title>
          <Dialog.Description className="text-muted">{t('discardHint')}</Dialog.Description>
          <div className="flex flex-wrap justify-end gap-2">
            <Dialog.Close asChild><Button variant="secondary" disabled={busy}>{t('cancel')}</Button></Dialog.Close>
            <Button disabled={busy} onClick={() => void discard()}>{t('confirm')}</Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </section>;
}
