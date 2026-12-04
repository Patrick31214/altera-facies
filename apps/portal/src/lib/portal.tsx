'use client';

import { ApiError, createApiClient, idempotencyKey, unwrap, type ApiClient } from '@af/sdk';
import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react';
import { messagesTranslator, type Locale, type Messages, type TFunction } from '@/i18n';
import { patientCookie, type ClinicLink, type PortalSession } from './patient';

/** Reads a cookie visible to scripts (the CSRF token, never the session). */
export function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  for (const part of document.cookie.split('; ')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i) === name) return decodeURIComponent(part.slice(i + 1));
  }
  return null;
}

/** Keeps on this device which clinic the portal shows (read by the server on every page). */
export function rememberPatient(patientId: string): void {
  document.cookie = patientCookie(patientId, window.location.protocol === 'https:');
}

/**
 * A full page load, not a client navigation: after signing in or out, or switching clinic, the
 * server must render everything again with the new cookies (and no stale client state).
 */
export function fullLoad(path: string): void {
  window.location.assign(path);
}

export const csrfToken = () => readCookie('__Host-af_portal_csrf') ?? readCookie('af_portal_csrf');

interface PortalContextValue {
  readonly locale: Locale;
  readonly t: TFunction;
  /** Null on the public pages (sign-in, invitation, offline). */
  readonly session: PortalSession | null;
  /** The clinic (patient record) shown now. */
  readonly patient: ClinicLink | null;
  readonly api: ApiClient;
  /**
   * Runs a call and returns its data; throws ApiError. Every change carries an idempotency key,
   * so a retry after a dropped connection never repeats it.
   */
  readonly call: <T>(fn: (api: ApiClient, idempotency: { 'idempotency-key': string }) => Promise<{ data?: T; error?: unknown; response: Response }>) => Promise<T>;
}

const Ctx = createContext<PortalContextValue | null>(null);

export function PortalProvider({ locale, messages, session, patient, children }: { locale: Locale; messages: Messages; session: PortalSession | null; patient: ClinicLink | null; children: ReactNode }) {
  const t = useMemo(() => messagesTranslator(messages), [messages]);
  const api = useMemo(() => createApiClient({ baseUrl: '/v1', csrfToken, locale: () => locale }), [locale]);
  const call = useCallback<PortalContextValue['call']>((fn) => unwrap(fn(api, { 'idempotency-key': idempotencyKey() })), [api]);
  const value = useMemo(() => ({ locale, t, session, patient, api, call }), [locale, t, session, patient, api, call]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function usePortal(): PortalContextValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('usePortal must be used inside PortalProvider');
  return v;
}

/** The active patient record; only inside the signed-in area. */
export function usePatient(): ClinicLink {
  const { patient } = usePortal();
  if (!patient) throw new Error('usePatient needs a signed-in patient');
  return patient;
}

/** The message for any failed call (offline, limits, session ended…). */
export function errorText(t: TFunction, error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'rate_limited') return t('errors.rateLimited', { seconds: Number(error.details.retryAfterSeconds ?? 60) });
    if (error.code === 'unauthenticated') return t('errors.unauthenticated');
    if (error.code === 'not_found') return t('errors.notFound');
    if (error.code === 'validation_failed') return t('errors.validation');
    if (error.status === 0 || error.code === 'service_unavailable') return t('errors.offline');
    return t('errors.generic');
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) return t('errors.offline');
  return t('errors.generic');
}
