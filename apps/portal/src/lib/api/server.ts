import 'server-only';
import { ApiError, createApiClient, unwrap } from '@af/sdk';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { PATIENT_COOKIE, pickPatient, type ClinicLink, type PortalSession } from '../patient';

const API = process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4000';

/** The portal's session cookies (`__Host-` in production, plain names over http in development). */
export const SESSION_COOKIES = ['__Host-af_portal', 'af_portal'] as const;

/**
 * Server-side API client for server components: forwards the browser's cookies (portal
 * session, device id), language, IP and user agent. Reads only — every change goes through the
 * browser client, which carries the CSRF token.
 */
export const serverApi = cache(async () => {
  const jar = await cookies();
  const h = await headers();
  const cookieHeader = jar
    .getAll()
    .map((c) => `${c.name}=${c.value}`)
    .join('; ');
  return createApiClient({
    baseUrl: `${API}/v1`,
    headers: () => ({
      ...(cookieHeader ? { cookie: cookieHeader } : {}),
      'accept-language': h.get('accept-language') ?? 'pt-BR',
      'x-forwarded-for': h.get('x-forwarded-for') ?? '',
      'user-agent': h.get('user-agent') ?? '',
    }),
  });
});

/** The signed-in patient's session, or null. One request per render; never rotates the token. */
export const getPortalSession = cache(async (): Promise<PortalSession | null> => {
  const jar = await cookies();
  if (!SESSION_COOKIES.some((name) => jar.has(name))) return null;
  const api = await serverApi();
  try {
    const s = await unwrap(api.GET('/portal/session', { params: { query: {} } }));
    return { accountId: s.accountId, locale: s.locale, contacts: s.contacts, passkeys: s.passkeys, clinics: s.clinics };
  } catch (error) {
    if (error instanceof ApiError && error.status < 500) return null;
    throw error;
  }
});

/** Requires a signed-in patient; others go to the sign-in page (and come back afterwards). */
export async function requirePortalSession(): Promise<PortalSession> {
  const session = await getPortalSession();
  if (!session) {
    const path = (await headers()).get('x-af-pathname');
    redirect(path && path !== '/' ? `/entrar?next=${encodeURIComponent(path)}` : '/entrar');
  }
  return session;
}

/** The patient record (clinic) shown now: the one chosen on this device, else the first. */
export const activePatient = cache(async (): Promise<ClinicLink | null> => {
  const session = await getPortalSession();
  if (!session) return null;
  const jar = await cookies();
  return pickPatient(session.clinics, jar.get(PATIENT_COOKIE)?.value);
});

/** Unwraps a server-side call; 403/404 become null so pages can render their "not found" states. */
export async function load<T>(promise: Promise<{ data?: T; error?: unknown; response: Response }>): Promise<T | null> {
  try {
    return await unwrap(promise);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) return null;
    throw error;
  }
}

/** The home summary of a patient record (shared by the shell's badges and the home page). */
export const getHome = cache(async (patientId: string) => {
  const api = await serverApi();
  return load(api.GET('/portal/patients/{patientId}/home', { params: { path: { patientId } } }));
});

export { unwrap, ApiError };
