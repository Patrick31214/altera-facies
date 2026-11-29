'use client';

import { Button, Field, TextInput } from '@af/ui';
import { startAuthentication } from '@simplewebauthn/browser';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { ErrorText } from '@/components/ErrorText';
import { useApi } from '@/lib/api/client';
import { useT } from '@/lib/app-context';
import { safeNext } from './AuthCard';

/** Second step of sign-in: TOTP code, passkey or a single-use recovery code. */
export function VerifyForm({ methods }: { methods: readonly ('totp' | 'webauthn' | 'recovery_code')[] }) {
  const t = useT();
  const { call } = useApi();
  const router = useRouter();
  const next = useSearchParams().get('next');
  const [mode, setMode] = useState<'totp' | 'recovery_code'>(methods.includes('totp') ? 'totp' : 'recovery_code');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const done = () => {
    router.replace(safeNext(next));
    router.refresh();
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await call((api) => api.POST('/auth/mfa/verify', { body: { method: mode, code } }));
      done();
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  };

  const passkey = async () => {
    setBusy(true);
    setError(null);
    try {
      const { challengeId, options } = await call((api) => api.POST('/auth/mfa/passkey/options', { body: {} }));
      const response = await startAuthentication({ optionsJSON: options as never });
      await call((api) => api.POST('/auth/mfa/passkey/verify', { body: { challengeId, response: response as never } }));
      done();
    } catch (e) {
      setError(e instanceof Error && e.name === 'NotAllowedError' ? new Error(t('auth.passkeyError')) : e);
      setBusy(false);
    }
  };

  return (
    <div className="stack stack--lg">
      <form
        className="stack stack--lg"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label={mode === 'totp' ? t('auth.verify.code') : t('auth.verify.recoveryLabel')} hint={mode === 'recovery_code' ? t('auth.verify.recoveryHint') : undefined}>
          <TextInput
            value={code}
            onChange={(e) => setCode(e.target.value)}
            inputMode={mode === 'totp' ? 'numeric' : 'text'}
            autoComplete="one-time-code"
            maxLength={mode === 'totp' ? 6 : 14}
            autoFocus
            required
          />
        </Field>
        <ErrorText error={error} />
        <Button type="submit" loading={busy} disabled={code.trim().length < 6}>
          {t('auth.verify.submit')}
        </Button>
      </form>
      <div className="stack">
        {methods.includes('webauthn') && (
          <Button variant="nacre" onClick={() => void passkey()} disabled={busy}>
            {t('auth.verify.usePasskey')}
          </Button>
        )}
        {methods.includes('recovery_code') && mode === 'totp' && (
          <Button variant="ghost" size="sm" onClick={() => setMode('recovery_code')}>
            {t('auth.verify.useRecovery')}
          </Button>
        )}
        {mode === 'recovery_code' && methods.includes('totp') && (
          <Button variant="ghost" size="sm" onClick={() => setMode('totp')}>
            {t('auth.verify.useTotp')}
          </Button>
        )}
      </div>
    </div>
  );
}

export function SignOutLink({ label }: { label: string }) {
  const { call } = useApi();
  const router = useRouter();
  return (
    <Button
      variant="quiet"
      size="sm"
      onClick={() =>
        void call((api) => api.POST('/auth/sign-out', { body: {} }))
          .catch(() => undefined)
          .finally(() => {
            router.replace('/entrar');
            router.refresh();
          })
      }
    >
      {label}
    </Button>
  );
}
