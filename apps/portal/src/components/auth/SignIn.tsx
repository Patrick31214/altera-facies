'use client';

import { Button, Field, Icon, SegmentedControl, TextInput } from '@af/ui';
import { ChatCircleText, EnvelopeSimple, Fingerprint } from '@af/ui/icons';
import { useEffect, useState } from 'react';
import { looksLikeEmail, looksLikePhone } from '@/lib/auth-flow';
import { isPasskeyCancel, passkeyAssertion, passkeysSupported } from '@/lib/passkey';
import { fullLoad, usePortal } from '@/lib/portal';
import { AuthFrame } from './AuthFrame';
import { CodeStep, useSignInError, type Challenge } from './CodeStep';

type Kind = 'phone' | 'email';

/**
 * Sign-in (law 7, simple and secure for patients): the patient types the phone or e-mail the
 * clinic has, receives a six-digit code by WhatsApp or e-mail, and is in. A passkey (Face ID,
 * fingerprint, screen lock) signs in with no code at all. The answer is the same whether or not
 * the contact has access, so nobody can find out who is a patient.
 */
export function SignIn({ options, next }: { options: { whatsapp: boolean; email: boolean; passkey: boolean }; next: string }) {
  const { t, call } = usePortal();
  const errorOf = useSignInError();
  const [kind, setKind] = useState<Kind>(options.whatsapp ? 'phone' : 'email');
  const [value, setValue] = useState('');
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'code' | 'passkey' | null>(null);
  const [passkey, setPasskey] = useState<boolean | null>(options.passkey ? null : false);

  useEffect(() => {
    if (options.passkey) void passkeysSupported().then(setPasskey);
  }, [options.passkey]);

  const valid = kind === 'email' ? looksLikeEmail(value) : looksLikePhone(value);

  const requestCode = async (): Promise<Challenge | null> =>
    call((api) => api.POST('/portal/auth/code', { body: { kind, value: value.trim(), country: 'BR' } }));

  const submit = async () => {
    if (!valid) return setError(t('errors.validation'));
    setBusy('code');
    setError(null);
    try {
      setChallenge(await requestCode());
    } catch (e) {
      setError(errorOf(e));
    } finally {
      setBusy(null);
    }
  };

  const withPasskey = async () => {
    setBusy('passkey');
    setError(null);
    try {
      const start = await call((api) => api.POST('/portal/auth/passkey/options', { body: {} }));
      const assertion = await passkeyAssertion(start.options);
      await call((api) => api.POST('/portal/auth/passkey', { body: { challengeId: start.challengeId, response: assertion } }));
      fullLoad(next);
    } catch (e) {
      if (!isPasskeyCancel(e)) setError(e instanceof Error && e.name !== 'ApiError' ? t('auth.passkeyFailed') : errorOf(e));
      setBusy(null);
    }
  };

  return (
    <AuthFrame title={t('auth.title')} subtitle={challenge ? undefined : t('auth.subtitle')} note={t('auth.privacy')}>
      {challenge ? (
        <CodeStep challenge={challenge} onResend={requestCode} onBack={() => setChallenge(null)} next={next} />
      ) : (
        <>
          <form
            className="stack"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            {options.whatsapp && (
              <SegmentedControl<Kind>
                aria-label={t('auth.method')}
                fullWidth
                value={kind}
                onValueChange={(k) => {
                  setKind(k);
                  setValue('');
                  setError(null);
                }}
                options={[
                  { value: 'phone', label: t('auth.byWhatsapp'), icon: <Icon icon={ChatCircleText} /> },
                  { value: 'email', label: t('auth.byEmail'), icon: <Icon icon={EnvelopeSimple} /> },
                ]}
              />
            )}
            {kind === 'phone' ? (
              <Field label={t('auth.phone')} hint={t('auth.phoneHint')} error={error ?? undefined}>
                <TextInput type="tel" inputMode="tel" autoComplete="tel" value={value} onChange={(e) => setValue(e.target.value)} placeholder="(11) 98765-4321" />
              </Field>
            ) : (
              <Field label={t('auth.email')} hint={t('auth.emailHint')} error={error ?? undefined}>
                <TextInput type="email" inputMode="email" autoComplete="email" autoCapitalize="none" spellCheck={false} value={value} onChange={(e) => setValue(e.target.value)} />
              </Field>
            )}
            <Button type="submit" fullWidth loading={busy === 'code'} disabled={!value.trim()}>
              {t('auth.sendCode')}
            </Button>
          </form>
          {passkey && (
            <div className="stack">
              <p className="auth-or">
                <span>{t('auth.or')}</span>
              </p>
              <Button variant="ghost" fullWidth leadingIcon={<Icon icon={Fingerprint} />} loading={busy === 'passkey'} onClick={() => void withPasskey()}>
                {t('auth.passkey')}
              </Button>
              <p className="muted small">{t('auth.passkeyHint')}</p>
            </div>
          )}
        </>
      )}
    </AuthFrame>
  );
}
