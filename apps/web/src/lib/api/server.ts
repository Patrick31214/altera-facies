import 'server-only';
import { ApiError, createApiClient, unwrap } from '@af/sdk';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { resolveSelection, TENANT_COOKIES, type Session, type TenantSelection } from '../session';

const API = process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4000';

/**
 * Server-side API client for server components: forwards the browser's cookies (session,
 * device) and the tenant selection. Reads only — mutations go through the browser client,
 * which carries the CSRF token.
 */
export const serverApi = cache(async () => {
  const jar = await cookies();
  const h = await headers();
  const cookieHeader = jar
    .getAll()
    .map((c) => `${c.name}=${c.value}`)
    .join('; ');
  // Pages under /founder act on the platform space: no tenant headers (see client.tsx).
  const platformSpace = (h.get('x-af-pathname') ?? '').startsWith('/founder');
  const sel = platformSpace ? { orgId: null, clinicId: null } : await tenantSelection();
  return createApiClient({
    baseUrl: `${API}/v1`,
    orgId: () => sel.orgId,
    clinicId: () => sel.clinicId,
    headers: () => ({
      ...(cookieHeader ? { cookie: cookieHeader } : {}),
      'accept-language': h.get('accept-language') ?? 'pt-BR',
      'x-forwarded-for': h.get('x-forwarded-for') ?? '',
      'user-agent': h.get('user-agent') ?? '',
    }),
  });
});

/** The current session (any state), or null when signed out. One request per render. */
export const getSession = cache(async (): Promise<Session | null> => {
  const jar = await cookies();
  if (!jar.get('af_session') && !jar.get('__Host-af_session')) return null;
  const api = createApiClient({
    baseUrl: `${API}/v1`,
    headers: () => ({ cookie: jar.getAll().map((c) => `${c.name}=${c.value}`).join('; ') }),
  });
  try {
    return await unwrap(api.GET('/auth/session'));
  } catch (error) {
    if (error instanceof ApiError && error.status < 500) return null;
    throw error;
  }
});

/** Requires a fully signed-in session; sends pending ones to the 2FA steps. */
export async function requireSession(): Promise<Session> {
  const session = await getSession();
  if (!session) redirect('/entrar');
  if (session.state === 'pending_mfa') redirect('/entrar/verificacao');
  if (session.state === 'pending_mfa_setup') redirect('/entrar/configurar-2fa');
  return session;
}

export const tenantSelection = cache(async (): Promise<TenantSelection> => {
  const jar = await cookies();
  const saved = { orgId: jar.get(TENANT_COOKIES.org)?.value ?? null, clinicId: jar.get(TENANT_COOKIES.clinic)?.value ?? null };
  const session = await getSession();
  return session ? resolveSelection(session, saved) : { orgId: null, clinicId: null };
});

/** Unwraps a server-side call; 403/404 become null so pages can render "not allowed" states. */
export async function load<T>(promise: Promise<{ data?: T; error?: unknown; response: Response }>): Promise<T | null> {
  try {
    return await unwrap(promise);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) return null;
    throw error;
  }
}

export { unwrap, ApiError };
