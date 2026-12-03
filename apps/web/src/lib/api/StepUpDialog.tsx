'use client';

import { ApiError, unwrap, type ApiClient } from '@af/sdk';
import { Button, Field, Modal, TextInput } from '@af/ui';
import { startAuthentication } from '@simplewebauthn/browser';
import { useState } from 'react';
import type { useApp } from '../app-context';

/** Re-authentication for sensitive actions (law: step-up), with TOTP, passkey or a recovery code. */
export default function StepUpDialog({ api, t, onDone }: { api: ApiClient; t: ReturnType<typeof useApp>['t']; onDone: (ok: boolean) => void }) {
  const [code, setCode] = useState('');
  const [mode, setMode] = useState<'totp' | 'recovery_code'>('totp');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await unwrap(api.POST('/auth/step-up', { body: body as never }));
      onDone(true);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('common.errorGeneric'));
    } finally {
      setBusy(false);
    }
  };

  const passkey = async () => {
    setBusy(true);
    setError(null);
    try {
      const { challengeId, options } = await unwrap(api.POST('/auth/step-up/passkey/options', { body: {} }));
      const response = await startAuthentication({ optionsJSON: options as never });
      await unwrap(api.POST('/auth/step-up', { body: { method: 'webauthn', challengeId, response: response as never } }));
      onDone(true);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('common.errorGeneric'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) onDone(false);
      }}
      size="sm"
      title={t('common.stepUpTitle')}
      description={t('common.stepUpDescription')}
      footer={
        <>
          <Button variant="ghost" onClick={() => onDone(false)}>
            {t('common.cancel')}
          </Button>
          <Button loading={busy} onClick={() => void submit({ method: mode, code })} disabled={code.trim().length < 6}>
            {t('common.confirm')}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit({ method: mode, code });
        }}
      >
        <Field label={mode === 'totp' ? t('common.stepUpCode') : t('common.stepUpRecovery')} error={error ?? undefined}>
          <TextInput
            value={code}
            onChange={(e) => setCode(e.target.value)}
            inputMode={mode === 'totp' ? 'numeric' : 'text'}
            autoComplete="one-time-code"
          />
        </Field>
      </form>
      <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
        <Button variant="ghost" size="sm" onClick={() => void passkey()} disabled={busy}>
          {t('common.stepUpPasskey')}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => setMode(mode === 'totp' ? 'recovery_code' : 'totp')}>
          {mode === 'totp' ? t('common.stepUpRecovery') : t('common.stepUpCode')}
        </Button>
      </div>
    </Modal>
  );
}
