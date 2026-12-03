'use client';

import { ApiError } from '@af/sdk';
import { Button, Field, TextInput } from '@af/ui';
import { useEffect, useRef, useState } from 'react';
import { CODE_LENGTH, normalizeCodeInput, secondsUntil, signInErrorMessage } from '@/lib/auth-flow';
import { formatTime } from '@/lib/format';
import { fullLoad, usePortal } from '@/lib/portal';

export interface Challenge {
  readonly challengeId: string;
  readonly channel: 'whatsapp' | 'email';
  readonly hint: string;
  readonly expiresAt: string;
  readonly resendAfterSeconds: number;
}

const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The message for a failed sign-in call, in the patient's language. */
export function useSignInError() {
  const { t, locale } = usePortal();
  return (error: unknown): string => {
    if (!(error instanceof ApiError)) return t(typeof navigator !== 'undefined' && !navigator.onLine ? 'errors.offline' : 'errors.generic');
    const m = signInErrorMessage(error, (iso) => formatTime(iso, locale, deviceZone()));
    return t(m.key, m.params);
  };
}

/**
 * The second step: the six-digit code (pasted, typed or filled in by the phone's one-time-code
 * suggestion), sent as soon as it is complete. A new code can be asked for after the cooldown.
 */
export function CodeStep({ challenge, onResend, onBack, next }: { challenge: Challenge; onResend: () => Promise<Challenge | null>; onBack?: () => void; next: string }) {
  const { t, call } = usePortal();
  const errorOf = useSignInError();
  const [current, setCurrent] = useState(challenge);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [resendAt, setResendAt] = useState(() => Date.now() + challenge.resendAfterSeconds * 1000);
  const [now, setNow] = useState(() => Date.now());
  const sent = useRef<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  // The code field takes the focus when this step appears (the code is what comes next).
  useEffect(() => {
    input.current?.focus();
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const verify = async (value: string) => {
    if (value.length !== CODE_LENGTH || busy || sent.current === `${current.challengeId}:${value}`) return;
    sent.current = `${current.challengeId}:${value}`;
    setBusy(true);
    setError(null);
    try {
      await call((api) => api.POST('/portal/auth/code/verify', { body: { challengeId: current.challengeId, code: value } }));
      // A full load: the server renders the portal with the new session cookie.
      fullLoad(next);
    } catch (e) {
      setError(errorOf(e));
      setBusy(false);
      setCode('');
    }
  };

  const resend = async () => {
    setError(null);
    try {
      const fresh = await onResend();
      if (!fresh) return;
      setCurrent(fresh);
      setCode('');
      sent.current = null;
      setResendAt(Date.now() + fresh.resendAfterSeconds * 1000);
    } catch (e) {
      setError(errorOf(e));
    }
  };

  const wait = secondsUntil(resendAt, now);
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        void verify(code);
      }}
    >
      <div>
        <h2 className="portal-subtitle">{t('auth.codeTitle')}</h2>
        <p className="muted" role="status">
          {t(current.channel === 'whatsapp' ? 'auth.codeSentWhatsapp' : 'auth.codeSentEmail', { hint: current.hint })}
        </p>
      </div>
      <Field label={t('auth.code')} hint={t('auth.codeExpires')} error={error ?? undefined}>
        <TextInput
          className="code-input"
          value={code}
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]*"
          maxLength={CODE_LENGTH + 4}
          ref={input}
          onChange={(e) => {
            const v = normalizeCodeInput(e.target.value);
            setCode(v);
            if (v.length === CODE_LENGTH) void verify(v);
          }}
        />
      </Field>
      <Button type="submit" fullWidth loading={busy} disabled={code.length !== CODE_LENGTH}>
        {t('auth.verify')}
      </Button>
      <div className="row row--between">
        <Button type="button" variant="quiet" size="sm" disabled={wait > 0} onClick={() => void resend()}>
          {wait > 0 ? t('auth.resendIn', { seconds: wait }) : t('auth.resend')}
        </Button>
        {onBack && (
          <Button type="button" variant="quiet" size="sm" onClick={onBack}>
            {t('auth.changeContact')}
          </Button>
        )}
      </div>
    </form>
  );
}
