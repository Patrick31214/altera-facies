'use client';

import { Button, Checkbox, Field, Pill, RadioCardGroup, TextInput, Title } from '@af/ui';
import { browserSupportsWebAuthn, startRegistration } from '@simplewebauthn/browser';
import { useRouter } from 'next/navigation';
import { useState, useSyncExternalStore } from 'react';
import { ErrorText, fieldErrors } from '@/components/ErrorText';
import { useApi } from '@/lib/api/client';
import { useT } from '@/lib/app-context';
import { safeNext } from './AuthCard';
import { WhyTwoFactor } from './AuthState';
import { passkeyFailure, suggestedPasskeyName } from './passkey';
import { RecoveryCodes } from './RecoveryCodes';
import { TotpEnrollment, type TotpSetup } from './TotpEnrollment';

type Step =
  | { kind: 'choose' }
  | { kind: 'totp'; setup: TotpSetup }
  | { kind: 'passkey' }
  | { kind: 'codes'; codes: string[] };

const noSubscribe = () => () => undefined;

/** True in browsers that can create passkeys (false during server rendering is avoided: assume yes). */
export function useWebAuthnSupport(): boolean {
  return useSyncExternalStore(noSubscribe, browserSupportsWebAuthn, () => true);
}

/**
 * Forced 2FA setup (law 7) for a `pending_mfa_setup` session: authenticator app or passkey, then
 * the recovery codes, which must be acknowledged before entering the app.
 */
export function MfaSetup({ next, email }: { next: string | null; email: string }) {
  const t = useT();
  const { call } = useApi();
  const router = useRouter();
  const webauthn = useWebAuthnSupport();
  const [step, setStep] = useState<Step>({ kind: 'choose' });
  const [method, setMethod] = useState<'totp' | 'passkey'>('totp');
  const [passkeyName, setPasskeyName] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const enter = () => {
    router.replace(safeNext(next));
    router.refresh();
  };
  const finish = (codes: string[] | null | undefined) => {
    if (codes?.length) setStep({ kind: 'codes', codes });
    else enter();
  };

  const choose = async () => {
    setError(null);
    if (method === 'passkey') {
      setPasskeyName(suggestedPasskeyName(navigator.userAgent));
      setStep({ kind: 'passkey' });
      return;
    }
    setBusy(true);
    try {
      const setup = await call((api) => api.POST('/auth/enroll/totp', { body: {} }));
      setStep({ kind: 'totp', setup });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const createPasskey = async () => {
    setBusy(true);
    setError(null);
    try {
      const { options } = await call((api) => api.POST('/auth/enroll/passkey/options', { body: {} }));
      const response = await startRegistration({ optionsJSON: options as never });
      const r = await call((api) =>
        api.POST('/auth/enroll/passkey/verify', {
          body: { response: response as never, name: passkeyName.trim() },
        }),
      );
      finish(r.recoveryCodes);
    } catch (e) {
      setError(passkeyFailure(e, t));
      setBusy(false);
    }
  };

  const back = (
    <Button
      variant="quiet"
      size="sm"
      onClick={() => {
        setError(null);
        setBusy(false);
        setStep({ kind: 'choose' });
      }}
    >
      {t('auth.setup.otherMethod')}
    </Button>
  );

  if (step.kind === 'codes') {
    return (
      <div className="stack stack--lg">
        <div className="stack">
          <Title level={4} size="sm">
            {t('auth.setup.codesTitle')}
          </Title>
          <p className="muted small">{t('auth.setup.codesBody')}</p>
        </div>
        <RecoveryCodes codes={step.codes} email={email} />
        <Checkbox checked={saved} onCheckedChange={setSaved} label={t('auth.codes.saved')} required />
        <Button onClick={enter} disabled={!saved}>
          {t('auth.setup.enter')}
        </Button>
      </div>
    );
  }

  if (step.kind === 'totp') {
    return (
      <div className="stack stack--lg">
        <TotpEnrollment
          setup={step.setup}
          onConfirm={async (code) => {
            const r = await call((api) =>
              api.POST('/auth/enroll/totp/confirm', { body: { factorId: step.setup.factorId, code } }),
            );
            finish(r.recoveryCodes);
          }}
        />
        <div className="row">{back}</div>
      </div>
    );
  }

  if (step.kind === 'passkey') {
    return (
      <form
        className="stack stack--lg"
        onSubmit={(e) => {
          e.preventDefault();
          void createPasskey();
        }}
      >
        <p className="small muted">{t('auth.setup.passkeyIntro')}</p>
        <Field
          label={t('auth.passkey.nameLabel')}
          hint={t('auth.passkey.nameHint')}
          error={fieldErrors(error).name}
        >
          <TextInput
            value={passkeyName}
            onChange={(e) => setPasskeyName(e.target.value)}
            maxLength={60}
            required
          />
        </Field>
        <ErrorText error={error} />
        <Button type="submit" variant="nacre" loading={busy} disabled={!passkeyName.trim()}>
          {t('auth.passkey.create')}
        </Button>
        <div className="row">{back}</div>
      </form>
    );
  }

  return (
    <form
      className="stack stack--lg"
      onSubmit={(e) => {
        e.preventDefault();
        void choose();
      }}
    >
      <WhyTwoFactor>{t('auth.setup.why')}</WhyTwoFactor>
      <RadioCardGroup<'totp' | 'passkey'>
        aria-label={t('auth.setup.chooseLabel')}
        value={method}
        onValueChange={setMethod}
        columns={1}
        options={[
          {
            value: 'totp',
            title: t('auth.setup.totpTitle'),
            description: t('auth.setup.totpBody'),
            aside: (
              <Pill tone="ok" size="sm">
                {t('auth.setup.recommended')}
              </Pill>
            ),
          },
          {
            value: 'passkey',
            title: t('auth.setup.passkeyTitle'),
            description: webauthn ? t('auth.setup.passkeyBody') : t('auth.passkey.unsupported'),
            disabled: !webauthn,
          },
        ]}
      />
      <ErrorText error={error} />
      <Button type="submit" loading={busy}>
        {t('common.continue')}
      </Button>
    </form>
  );
}
