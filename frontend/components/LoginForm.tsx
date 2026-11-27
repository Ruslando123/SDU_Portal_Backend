'use client';
import { FormEvent, useState } from 'react';
import { useSession } from './Session';
import { ApiException } from '@/lib/api';
import { LanguageSwitch, useI18n } from '@/lib/i18n';

export default function LoginForm() {
  const { signIn, error } = useSession();
  const { t, err } = useI18n();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      await signIn(username.trim(), password);
    } catch (e2) {
      setMessage(e2 instanceof ApiException ? err(e2.code, e2.message) : t('login.failed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-page">
      <section className="login-hero">
        <span className="mark">S</span>
        <h1>{t('login.heroTitle')}</h1>
        <p>{t('login.heroText')}</p>
        <ul>
          <li>{t('login.b1')}</li>
          <li>{t('login.b2')}</li>
          <li>{t('login.b3')}</li>
        </ul>
        <p className="small">{t('login.proto')}</p>
      </section>
      <form className="login-form" onSubmit={submit}>
        <div className="row"><h2>{t('login.title')}</h2><span className="spacer" /><LanguageSwitch /></div>
        {(message || error) && <div className="notice error" role="alert">{message || error}</div>}
        <label>
          {t('login.user')}
          <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoFocus required />
        </label>
        <label>
          {t('login.pass')}
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
        </label>
        <button className="primary" disabled={busy}>{busy ? t('login.busy') : t('login.submit')}</button>
        <p className="muted small">{t('login.demo')}</p>
      </form>
    </div>
  );
}
