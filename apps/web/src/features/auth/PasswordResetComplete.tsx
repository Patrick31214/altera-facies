'use client';

import { ApiError } from '@af/sdk';
import { Button, Field, PasswordInput, SegmentedControl, TextInput } from '@af/ui';
import { startAuthentication } from '@simplewebauthn/browser';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { ErrorText } from '@/components/ErrorText';
import { useApi } from '@/lib/api/client';
import { useT } from '@/lib/app-context';
import { AuthState } from './AuthState';
import { passkeyFailure } from './passkey';
import { PasswordPolicy, passwordChecks } from './PasswordPolicy';

type Method = 'totp' | 'webauthn' | 'recovery_code';

/** A reset link that does not work (expired, used, or replaced by a newer one). */
export function ResetLinkInvalid() {
  const t = useT();
  return (
    <AuthState
      icon="broken"
      tone="warn"
      action={<Button href="/redefinir-senha">{t('auth.reset.requestNew')}</Button>}
    >
      <p>
        <strong>{t('auth.reset.invalidTitle')}</strong>
      </p>
      <p className="muted small">{t('auth.reset.invalidBody')}</p>
    </AuthState>
  );
}

/**
 * New password + the second factor (a reset never bypasses 2FA): authenticator code, passkey or a
 * recovery code. Success ends every session and sends the person to sign in again.
 */
export function PasswordResetComplete({
  token,
  methods,
  passkeyOptions,
}: {
  token: string;
  methods: readonly Method[];
  passkeyOptions: { challengeId: string; options: Record<string, unknown> } | null;
}) {
  const t = useT();
  const { call } = useApi();
  const router = useRouter();
  const policyId = useId();
  const usable = methods.filter((m) => m !== 'webauthn' || passkeyOptions);
  const [method, setMethod] = useState<Method>(usable.includes('totp') ? 'totp' : (usable[0] ?? 'totp'));
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [state, setState] = useState<'form' | 'done' | 'invalid'>('form');

  if (state === 'invalid') return <ResetLinkInvalid />;
  if (state === 'done') {
    return (
      <AuthState icon="ok" action={<Button href="/entrar">{t('auth.reset.signIn')}</Button>}>
        <p>
          <strong>{t('auth.reset.doneTitle')}</strong>
        </p>
        <p className="muted small">{t('auth.reset.doneBody')}</p>
      </AuthState>
    );
  }
  if (usable.length === 0) {
    return (
      <AuthState
        icon="shield"
        tone="warn"
        action={
          <Button href="/entrar" variant="ghost">
            {t('auth.reset.backToSignIn')}
          </Button>
        }
      >
        <p className="muted small">{t('auth.reset.noFactor')}</p>
      </AuthState>
    );
  }

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      if (method === 'webauthn' && passkeyOptions) {
        let response;
        try {
          response = await startAuthentication({ optionsJSON: passkeyOptions.options as never });
        } catch (e) {
          setError(passkeyFailure(e, t));
          setBusy(false);
          return;
        }
        await call((api) =>
          api.POST('/auth/password-reset/complete', {
            body: {
              token,
              password,
              method: 'webauthn',
              challengeId: passkeyOptions.challengeId,
              response: response as never,
            },
          }),
        );
      } else {
        await call((api) =>
          api.POST('/auth/password-reset/complete', { body: { token, password, method, code: code.trim() } }),
        );
      }
      setState('done');
    } catch (e) {
      if (e instanceof ApiError && e.code === 'token_invalid') {
        setState('invalid');
        return;
      }
      setError(e);
      setBusy(false);
      // A passkey challenge is single-use: fetch a new one for the next attempt.
      if (method === 'webauthn') router.refresh();
    }
  };

  const labels: Record<Method, string> = {
    totp: t('auth.reset.methodTotp'),
    webauthn: t('auth.reset.methodPasskey'),
    recovery_code: t('auth.reset.methodRecovery'),
  };
  const ready = passwordChecks(password).length && (method === 'webauthn' || code.trim().length >= 6);

  return (
    <form
      className="stack stack--lg"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="stack">
        <Field label={t('auth.reset.newPassword')}>
          <PasswordInput
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-describedby={policyId}
            required
          />
        </Field>
        <PasswordPolicy id={policyId} password={password} />
      </div>
      <fieldset className="stack reset-factor">
        <legend className="reset-factor__legend">{t('auth.reset.factorTitle')}</legend>
        <p className="small muted">{t('auth.reset.factorBody')}</p>
        {usable.length > 1 && (
          <SegmentedControl<Method>
            aria-label={t('auth.reset.factorTitle')}
            value={method}
            onValueChange={(m) => {
              setMethod(m);
              setCode('');
              setError(null);
            }}
            options={usable.map((m) => ({ value: m, label: labels[m] }))}
            size="sm"
            fullWidth
          />
        )}
        {method === 'totp' && (
          <Field label={t('auth.verify.code')}>
            <TextInput
              value={code}
              onChange={(e) => setCode(e.target.value)}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={7}
              required
            />
          </Field>
        )}
        {method === 'recovery_code' && (
          <Field label={t('auth.verify.recoveryLabel')} hint={t('auth.verify.recoveryHint')}>
            <TextInput
              value={code}
              onChange={(e) => setCode(e.target.value)}
              autoComplete="off"
              maxLength={32}
              required
            />
          </Field>
        )}
        {method === 'webauthn' && <p className="small">{t('auth.reset.passkeyHint')}</p>}
      </fieldset>
      <ErrorText error={error} />
      <Button
        type="submit"
        variant={method === 'webauthn' ? 'nacre' : 'primary'}
        loading={busy}
        disabled={!ready}
      >
        {method === 'webauthn' ? t('auth.reset.submitPasskey') : t('auth.reset.submit')}
      </Button>
    </form>
  );
}
