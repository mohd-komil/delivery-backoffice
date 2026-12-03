'use client';

import { crewPath } from '@/shared/lib/crew-path';

import { useEffect, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { signIn } from '@/shared/api/client';
import { Brand } from '@/shared/ui/brand';
import { Button } from '@/shared/ui/button';
import { Notice } from '@/shared/ui/feedback';
import { Icon } from '@/shared/ui/icon';
import { InstallHelp, Preferences } from '@/shared/ui/preferences';
import { ResourceError } from '@/shared/ui/resource-feedback';

export function LoginScreen() {
  const t = useTranslations('crew');
  const offlineText = useTranslations('offline');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<'invalidCredentials' | 'rateLimited' | 'storage' | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<number | null>(null);
  useEffect(() => {
    const offline = () => setConnectionStatus(0);
    const online = () => setConnectionStatus(null);
    if (!navigator.onLine) offline();
    window.addEventListener('offline', offline);
    window.addEventListener('online', online);
    return () => { window.removeEventListener('offline', offline); window.removeEventListener('online', online); };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    toast.dismiss('crew-sign-in');
    const fields = new FormData(event.currentTarget);
    const login = fields.get('login');
    const password = fields.get('password');
    if (typeof login !== 'string' || typeof password !== 'string' || !login.trim()) {
      setError('invalidCredentials');
      return;
    }

    setSubmitting(true);
    setError(null);
    setConnectionStatus(null);
    const result = await signIn(login.trim(), password);
    if (result.ok) {
      window.location.replace(crewPath('/visits'));
      return;
    }

    if (result.code === 'OFFLINE_STORAGE_FAILED') setError('storage');
    else if (result.status === 429) setError('rateLimited');
    else if ([400, 401, 403].includes(result.status)) setError('invalidCredentials');
    else setConnectionStatus(result.status);
    setSubmitting(false);
  }

  return <div className="login-shell">
    <header className="login-header">
      <Brand />
      <Preferences />
    </header>
    <main id="main-content" tabIndex={-1} className="login-main">
      <div className="login-intro">
        <span className="eyebrow"><Icon name="truck" size={16} /> {t('workspace')}</span>
        <h1>{t('signInTitle')}</h1>
        <p>{t('signInDescription')}</p>
      </div>
      <form className="panel login-form" method="post" aria-busy={submitting} onSubmit={(event) => void submit(event)}>
        {connectionStatus !== null ? <ResourceError status={connectionStatus} /> : null}
        {error ? <Notice>{error === 'storage' ? offlineText('storage') : t(error)}</Notice> : null}
        <label className="field" htmlFor="crew-login">
          <span>{t('username')}</span>
          <input id="crew-login" name="login" required autoComplete="username" autoCapitalize="none" spellCheck={false} enterKeyHint="next" maxLength={128} />
        </label>
        <div className="field">
          <label htmlFor="crew-password">{t('password')}</label>
          <div className="password-field">
            <input id="crew-password" name="password" type={showPassword ? 'text' : 'password'} required autoComplete="current-password" enterKeyHint="go" maxLength={256} />
            <Button className="password-toggle" variant="ghost" aria-label={showPassword ? t('hidePassword') : t('showPassword')} onClick={() => setShowPassword((visible) => !visible)}>
              <Icon name={showPassword ? 'eyeOff' : 'eye'} />
            </Button>
          </div>
        </div>
        <Button type="submit" className="login-submit" disabled={submitting}>
          <span aria-live="polite">{submitting ? t('signingIn') : t('signIn')}</span>
          <span className={submitting ? 'spinning-icon' : undefined}><Icon name={submitting ? 'refresh' : 'arrowRight'} size={17} /></span>
        </Button>
        <p className="login-help">{t('signInHelp')}</p>
      </form>
      <InstallHelp />
    </main>
  </div>;
}
