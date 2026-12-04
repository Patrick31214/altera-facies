'use client';

import { ApiError, createApiClient, idempotencyKey, unwrap, type ApiClient } from '@af/sdk';
import { createContext, lazy, Suspense, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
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

// Loaded only when the server asks for step-up (it carries the WebAuthn client and the dialog).
const StepUpDialog = lazy(() => import('./StepUpDialog'));

export function ApiProvider({ children }: { children: ReactNode }) {
  const { selection, locale, t } = useApp();
  const { orgId, clinicId } = selection;
  const api = useMemo(
    () =>
      createApiClient({
        baseUrl: '/v1',
        csrfToken: () => readCookie('__Host-af_csrf') ?? readCookie('af_csrf'),
        // The Founder console works in the platform space: no tenant headers there.
        orgId: () => (inPlatformSpace() ? null : orgId),
        clinicId: () => (inPlatformSpace() ? null : clinicId),
        locale: () => locale,
      }),
    [locale, orgId, clinicId],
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
        <Suspense fallback={null}>
          <StepUpDialog
            api={api}
            t={t}
            onDone={(ok) => {
              stepUp.resolve(ok);
              setStepUp(null);
            }}
          />
        </Suspense>
      )}
    </ApiContext.Provider>
  );
}

export function useApi(): ApiContextValue {
  const ctx = useContext(ApiContext);
  if (!ctx) throw new Error('useApi must be used inside ApiProvider');
  return ctx;
}

