'use client';

import { Button, Divider, Field, PasswordInput, TextInput } from '@af/ui';
import { startAuthentication } from '@simplewebauthn/browser';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { ErrorText } from '@/components/ErrorText';
import { useApi } from '@/lib/api/client';
import { useT } from '@/lib/app-context';
import { nextStepFor } from './AuthCard';
import { passkeyFailure } from './passkey';

export function SignInForm() {
  const t = useT();
  const { call } = useApi();
  const router = useRouter();
  const next = useSearchParams().get('next');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState<'password' | 'passkey' | null>(null);
  const [error, setError] = useState<unknown>(null);

  const submit = async () => {
    setBusy('password');
    setError(null);
    try {
      const r = await call((api) => api.POST('/auth/sign-in', { body: { email, password, client: 'web' } }));
      router.replace(nextStepFor(r.state, next));
      router.refresh();
    } catch (e) {
      setError(e);
      setBusy(null);
    }
  };

  const passkey = async () => {
    setBusy('passkey');
    setError(null);
    try {
      const { challengeId, options } = await call((api) => api.POST('/auth/passkey/options', { body: {} }));
      const response = await startAuthentication({ optionsJSON: options as never });
      const r = await call((api) => api.POST('/auth/passkey/sign-in', { body: { challengeId, response: response as never, client: 'web' } }));
      router.replace(nextStepFor(r.state, next));
      router.refresh();
    } catch (e) {
      setError(passkeyFailure(e, t));
      setBusy(null);
    }
  };

  return (
    <form
      className="stack stack--lg"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Field label={t('auth.signIn.email')}>
        <TextInput type="email" autoComplete="username webauthn" value={email} onChange={(e) => setEmail(e.target.value)} required />
      </Field>
      <Field
        label={t('auth.signIn.password')}
        labelAside={
          <Link href={email.includes('@') ? `/redefinir-senha?email=${encodeURIComponent(email.trim())}` : '/redefinir-senha'} className="small">
            {t('auth.signIn.forgot')}
          </Link>
        }
      >
        <PasswordInput autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
      </Field>
      <ErrorText error={error} />
      <Button type="submit" loading={busy === 'password'} disabled={busy !== null}>
        {t('auth.signIn.submit')}
      </Button>
      <Divider label={t('auth.signIn.or')} />
      <Button type="button" variant="nacre" loading={busy === 'passkey'} disabled={busy !== null} onClick={() => void passkey()}>
        {t('auth.signIn.passkey')}
      </Button>
    </form>
  );
}
