'use client';

import { crewPath } from '@/shared/lib/crew-path';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useState, type ReactNode } from 'react';
import { Dialog } from 'radix-ui';
import { toast } from 'sonner';
import { getCrewUser, signOut } from '@/shared/api/client';
import { useCrewResource } from '@/shared/api/use-resource';
import { Brand } from '@/shared/ui/brand';
import { Button } from '@/shared/ui/button';
import { Loading } from '@/shared/ui/feedback';
import { Icon } from '@/shared/ui/icon';
import { InstallHelp, Preferences } from '@/shared/ui/preferences';
import { ResourceError } from '@/shared/ui/resource-feedback';
import { CrewParticipant } from '@/shared/api/crew-participant';
import { deviceDrafts, draftSessionEndedEvent, draftSessionResumedEvent } from '@/shared/lib/private-drafts';
import { NetworkStatus } from '@/shared/offline/network-status';
import { deviceOutbox } from '@/shared/offline/outbox';
import { deviceFormDrafts } from '@/shared/offline/form-drafts';
import { cachedResources } from '@/shared/offline/resource-cache';
import { clearOfflinePageCache } from '@/shared/offline/navigation-cache';
import { suspendOfflineSending, watchOfflineAccountChanges } from '@/shared/offline/runtime';
import { watchConfirmedReports } from '@/_pages/visit-detail';

export function CrewWorkspace({ children }: { children: ReactNode }) {
  const t = useTranslations('crew');
  const routeText = useTranslations('routes');
  const draftText = useTranslations('reportDraft');
  const offlineText = useTranslations('offline');
  const pathname = usePathname();
  const { resource, refresh } = useCrewResource(getCrewUser);
  const [signingOut, setSigningOut] = useState(false);
  const [logoutOpen, setLogoutOpen] = useState(false);
  useEffect(watchConfirmedReports, []);
  useEffect(watchOfflineAccountChanges, []);

  async function logout() {
    if (signingOut) return;
    setSigningOut(true);
    toast.dismiss('crew-sign-out');
    if (resource.state !== 'ready') { setSigningOut(false); return; }
    window.dispatchEvent(new Event(draftSessionEndedEvent));
    suspendOfflineSending(true);
    try {
      const storage = deviceDrafts();
      if (!storage) throw new Error('Device storage unavailable');
      await storage.clearOwner(resource.data.id);
      const outbox = deviceOutbox();
      const forms = deviceFormDrafts();
      const resources = cachedResources();
      if (!outbox || !forms || !resources) throw new Error('Device storage unavailable');
      await outbox.clearOwner(resource.data.id);
      if (!await forms.clearOwner(resource.data.id)) throw new Error('Form cleanup failed');
      await resources.clearOwner(resource.data.id);
      await resources.forgetIdentity(resource.data.id);
      await clearOfflinePageCache();
    } catch {
      window.dispatchEvent(new Event(draftSessionResumedEvent));
      suspendOfflineSending(false);
      setSigningOut(false);
      toast.error(draftText('logoutFailed'), { id: 'crew-sign-out' });
      return;
    }
    const result = await signOut();

    if (result.ok || result.status === 401) {
      window.location.replace(crewPath('/login'));
      return;
    }

    setSigningOut(false);
    window.dispatchEvent(new Event(draftSessionResumedEvent));
    suspendOfflineSending(false);
    toast.error(t('signOutError'), { id: 'crew-sign-out' });
  }

  return <div className="workspace-shell">
    <header className="workspace-header">
      <div className="workspace-header-inner">
        <Link href="/visits" prefetch={false} className="brand-link" aria-label={t('brand')}><Brand /></Link>
        {resource.state === 'ready' ? <div className="account-actions">
          <span className="account-name" title={resource.data.name}>{resource.data.name}</span>
          <Button variant="secondary" className="sign-out" disabled={signingOut} onClick={() => setLogoutOpen(true)}>
            <Icon name="logout" size={16} />
            {signingOut ? t('signingOut') : t('signOut')}
          </Button>
        </div> : null}
      </div>
    </header>
    {resource.state === 'ready' ? <nav aria-label={routeText('navigation')} className="mx-auto flex w-full max-w-[850px] flex-wrap gap-2 px-[clamp(16px,4vw,32px)] pt-4">
      <Link href="/routes" prefetch={false} aria-current={pathname.startsWith('/routes') ? 'page' : undefined}
        className={`button ${pathname.startsWith('/routes') ? 'button-primary' : 'button-secondary'}`}>
        <Icon name="truck" size={17} />{routeText('myRoutes')}
      </Link>
      <Link href="/visits" prefetch={false} aria-current={pathname.startsWith('/visits') ? 'page' : undefined}
        className={`button ${pathname.startsWith('/visits') ? 'button-primary' : 'button-secondary'}`}>
        <Icon name="calendar" size={17} />{t('myVisits')}
      </Link>
    </nav> : null}
    <main id="main-content" tabIndex={-1} className="workspace-main">
      {resource.state === 'loading' ? <Loading>{t('loading')}</Loading> : null}
      {resource.state === 'error' ? <ResourceError status={resource.status} retry={refresh} /> : null}
      {resource.state === 'ready' ? <CrewParticipant.Provider key={resource.data.id} value={resource.data.id}>
        <NetworkStatus ownerId={resource.data.id} savedAt={resource.offline ? resource.savedAt : undefined} />
        {children}
      </CrewParticipant.Provider> : null}
    </main>
    <footer className="workspace-footer">
      <Preferences />
      <InstallHelp />
    </footer>
    <Dialog.Root open={logoutOpen} onOpenChange={setLogoutOpen}>
      <Dialog.Portal><Dialog.Overlay className="fixed inset-0 z-[70] bg-black/55" />
        <Dialog.Content className="route-return-dialog panel detail-section">
          <Dialog.Title className="text-lg font-semibold">{draftText('logoutTitle')}</Dialog.Title>
          <Dialog.Description className="text-muted">{offlineText('logoutHint')}</Dialog.Description>
          <div className="flex flex-wrap justify-end gap-2">
            <Dialog.Close asChild><Button variant="secondary" disabled={signingOut}>{draftText('cancel')}</Button></Dialog.Close>
            <Button disabled={signingOut} onClick={() => void logout()}>{draftText('logoutConfirm')}</Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </div>;
}
