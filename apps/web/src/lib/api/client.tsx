'use client';

import { ApiError, createApiClient, idempotencyKey, unwrap, type ApiClient } from '@af/sdk';
import { Button, Modal, TextInput, Field } from '@af/ui';
import { startAuthentication } from '@simplewebauthn/browser';
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { useApp } from '../app-context';
import { TENANT_COOKIES } from '../session';

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  for (const part of document.cookie.split('; ')) {
    const i = part.indexOf('=');
    if (part.slice(0, i) === name) return decodeURIComponent(part.slice(i + 1));
  }
  return null;
}

/** Pages under /founder act on the platform (team, plans…), never inside an organization. */
export function inPlatformSpace(): boolean {
  return typeof window !== 'undefined' && window.location.pathname.startsWith('/founder');
}

export function setTenantCookies(orgId: string | null, clinicId: string | null): void {
  const opts = '; path=/; samesite=strict; max-age=31536000';
  document.cookie = `${TENANT_COOKIES.org}=${orgId ?? ''}${opts}`;
  document.cookie = `${TENANT_COOKIES.clinic}=${clinicId ?? ''}${opts}`;
}

interface ApiContextValue {
  readonly api: ApiClient;
  /**
   * Runs a call; when the server answers `step_up_required`, asks the person to confirm
   * their identity (TOTP, passkey or recovery code) and retries once.
   */
  readonly call: <T>(fn: (api: ApiClient) => Promise<{ data?: T; error?: unknown; response: Response }>) => Promise<T>;
  readonly newIdempotencyKey: () => string;
}

const ApiContext = createContext<ApiContextValue | null>(null);

export function ApiProvider({ children }: { children: ReactNode }) {
  const { selection, locale, t } = useApp();
  const selRef = useRef(selection);
  selRef.current = selection;
  const api = useMemo(
    () =>
      createApiClient({
        baseUrl: '/v1',
        csrfToken: () => readCookie('__Host-af_csrf') ?? readCookie('af_csrf'),
        // The Founder console works in the platform space: no tenant headers there.
        orgId: () => (inPlatformSpace() ? null : selRef.current.orgId),
        clinicId: () => (inPlatformSpace() ? null : selRef.current.clinicId),
        locale: () => locale,
      }),
    [locale],
  );
  const [stepUp, setStepUp] = useState<{ resolve: (ok: boolean) => void } | null>(null);
  const askStepUp = useCallback(() => new Promise<boolean>((resolve) => setStepUp({ resolve })), []);

  const call = useCallback<ApiContextValue['call']>(
    async (fn) => {
      try {
        return await unwrap(fn(api));
      } catch (error) {
        if (error instanceof ApiError && error.code === 'step_up_required') {
          if (await askStepUp()) return unwrap(fn(api));
        }
        throw error;
      }
    },
    [api, askStepUp],
  );

  const value = useMemo(() => ({ api, call, newIdempotencyKey: idempotencyKey }), [api, call]);
  return (
    <ApiContext.Provider value={value}>
      {children}
      {stepUp && (
        <StepUpDialog
          api={api}
          t={t}
          onDone={(ok) => {
            stepUp.resolve(ok);
            setStepUp(null);
          }}
        />
      )}
    </ApiContext.Provider>
  );
}

export function useApi(): ApiContextValue {
  const ctx = useContext(ApiContext);
  if (!ctx) throw new Error('useApi must be used inside ApiProvider');
  return ctx;
}

/** Re-authentication for sensitive actions (law: step-up), with TOTP, passkey or a recovery code. */
function StepUpDialog({ api, t, onDone }: { api: ApiClient; t: ReturnType<typeof useApp>['t']; onDone: (ok: boolean) => void }) {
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
            autoFocus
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
