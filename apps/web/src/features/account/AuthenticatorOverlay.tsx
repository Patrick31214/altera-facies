'use client';

import { Button } from '@af/ui';
import { useState } from 'react';
import { ErrorText } from '@/components/ErrorText';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { TotpEnrollment, type TotpSetup } from '@/features/auth/TotpEnrollment';
import { useApi } from '@/lib/api/client';
import { useT } from '@/lib/app-context';

/**
 * "Trocar aplicativo" (/conta/seguranca/autenticador): a new authenticator app replaces the
 * current one only when its first code is confirmed. Requires a fresh identity check (step-up).
 */
export function AuthenticatorOverlay({ mode, hasTotp }: { mode: 'intercepted' | 'page'; hasTotp: boolean }) {
  const t = useT();
  return (
    <RouteSheet
      mode={mode}
      parentHref="/conta#autenticador"
      eyebrow={t('account.security.title')}
      title={hasTotp ? t('account.totp.replaceTitle') : t('account.totp.setupTitle')}
      description={hasTotp ? t('account.totp.replaceDescription') : t('account.totp.setupDescription')}
    >
      <AuthenticatorFlow />
    </RouteSheet>
  );
}

function AuthenticatorFlow() {
  const t = useT();
  const { call } = useApi();
  const overlay = useOverlay();
  const [setup, setSetup] = useState<TotpSetup | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  if (setup) {
    return (
      <TotpEnrollment
        setup={setup}
        submitLabel={t('account.totp.confirm')}
        onConfirm={async (code) => {
          await call((api) =>
            api.POST('/account/security/totp/confirm', { body: { factorId: setup.factorId, code } }),
          );
          overlay.closeAfterSave();
        }}
      />
    );
  }

  return (
    <div className="stack stack--lg">
      <p className="small muted">{t('account.totp.intro')}</p>
      <ErrorText error={error} />
      <div className="row">
        <Button
          loading={busy}
          onClick={() => {
            setBusy(true);
            setError(null);
            void call((api) => api.POST('/account/security/totp', { body: {} }))
              .then(setSetup)
              .catch(setError)
              .finally(() => setBusy(false));
          }}
        >
          {t('account.totp.start')}
        </Button>
      </div>
    </div>
  );
}
