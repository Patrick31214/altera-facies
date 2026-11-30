'use client';

import { Field, TextInput } from '@af/ui';
import { startRegistration } from '@simplewebauthn/browser';
import { useId, useState } from 'react';
import { ErrorText, fieldErrors } from '@/components/ErrorText';
import { RouteModal, useOverlay } from '@/components/overlay/RouteOverlay';
import { useWebAuthnSupport } from '@/features/auth/MfaSetup';
import { passkeyFailure, suggestedPasskeyName } from '@/features/auth/passkey';
import { useApi } from '@/lib/api/client';
import { useT } from '@/lib/app-context';
import { OverlayFooter } from './OverlayFooter';

/** "Adicionar passkey" (/conta/seguranca/passkeys/nova): name it, then the browser creates it. */
export function PasskeyAddOverlay({ mode, userAgent }: { mode: 'intercepted' | 'page'; userAgent: string }) {
  const t = useT();
  const formId = useId();
  const supported = useWebAuthnSupport();
  const [busy, setBusy] = useState(false);
  return (
    <RouteModal
      mode={mode}
      parentHref="/conta#passkeys"
      eyebrow={t('account.security.title')}
      title={t('account.passkeys.addTitle')}
      description={t('account.passkeys.addDescription')}
      footer={
        <OverlayFooter
          formId={formId}
          busy={busy}
          disabled={!supported}
          submitLabel={t('auth.passkey.create')}
        />
      }
    >
      <PasskeyForm
        formId={formId}
        defaultName={suggestedPasskeyName(userAgent)}
        supported={supported}
        onBusy={setBusy}
      />
    </RouteModal>
  );
}

function PasskeyForm({
  formId,
  defaultName,
  supported,
  onBusy,
}: {
  formId: string;
  defaultName: string;
  supported: boolean;
  onBusy: (b: boolean) => void;
}) {
  const t = useT();
  const { call } = useApi();
  const overlay = useOverlay();
  const [name, setName] = useState(defaultName);
  const [error, setError] = useState<unknown>(null);

  const submit = async () => {
    onBusy(true);
    setError(null);
    try {
      const { options } = await call((api) => api.POST('/account/security/passkeys/options', { body: {} }));
      const response = await startRegistration({ optionsJSON: options as never });
      await call((api) =>
        api.POST('/account/security/passkeys', { body: { response: response as never, name: name.trim() } }),
      );
      overlay.closeAfterSave();
    } catch (e) {
      setError(passkeyFailure(e, t));
      onBusy(false);
    }
  };

  return (
    <form
      id={formId}
      className="stack stack--lg"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) void submit();
      }}
    >
      {!supported && <p className="af-error-text">{t('auth.passkey.unsupported')}</p>}
      <Field
        label={t('auth.passkey.nameLabel')}
        hint={t('auth.passkey.nameHint')}
        error={fieldErrors(error).name}
      >
        <TextInput value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required />
      </Field>
      <ErrorText error={error} />
    </form>
  );
}
