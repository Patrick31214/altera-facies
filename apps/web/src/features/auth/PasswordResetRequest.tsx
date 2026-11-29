'use client';

import { Button, Field, TextInput } from '@af/ui';
import Link from 'next/link';
import { useState } from 'react';
import { ErrorText } from '@/components/ErrorText';
import { useApi } from '@/lib/api/client';
import { useT } from '@/lib/app-context';
import { AuthState } from './AuthState';

/**
 * Asks for a reset link. The answer is always the same neutral confirmation, whether or not the
 * e-mail has an account (no account enumeration).
 */
export function PasswordResetRequest({ initialEmail }: { initialEmail: string }) {
  const t = useT();
  const { call } = useApi();
  const [email, setEmail] = useState(initialEmail);
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await call((api) => api.POST('/auth/password-reset', { body: { email: email.trim() } }));
      setSentTo(email.trim());
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  if (sentTo !== null) {
    return (
      <AuthState
        icon="mail"
        action={
          <Button href="/entrar" variant="ghost">
            {t('auth.reset.backToSignIn')}
          </Button>
        }
      >
        <p>
          <strong>{t('auth.reset.sentTitle')}</strong>
        </p>
        <p className="muted small">{t('auth.reset.sentBody', { email: sentTo })}</p>
        <p className="muted small">
          {t('auth.reset.sentNoMail')}{' '}
          <button type="button" className="link-button" onClick={() => setSentTo(null)}>
            {t('auth.reset.tryAgain')}
          </button>
        </p>
      </AuthState>
    );
  }

  return (
    <form
      className="stack stack--lg"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Field label={t('auth.signIn.email')}>
        <TextInput
          type="email"
          autoComplete="username"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
        />
      </Field>
      <ErrorText error={error} />
      <Button type="submit" loading={busy} disabled={!email.includes('@')}>
        {t('auth.reset.send')}
      </Button>
      <p className="small muted">
        {t('auth.reset.remembered')} <Link href="/entrar">{t('auth.reset.backToSignIn')}</Link>
      </p>
    </form>
  );
}
