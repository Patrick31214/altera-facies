import type { PatientPrincipal, Services } from '../actions/types';
import { csrfTokenFor, verifyCsrfToken } from '../auth/tokens';

/**
 * Build 2: the transport resolves the patient portal's session cookie through the resolver the
 * portal module registers (patients are a separate realm from staff users).
 */
export type PatientSessionResolver = (services: Services, token: string) => Promise<PatientPrincipal | null>;
let resolver: PatientSessionResolver | null = null;

export function registerPatientSessionResolver(fn: PatientSessionResolver): void {
  resolver = fn;
}

export function resolvePatientSession(services: Services, token: string): Promise<PatientPrincipal | null> {
  return resolver ? resolver(services, token) : Promise.resolve(null);
}

export const portalCsrfFor = (secretKey: Buffer, sessionId: string) => csrfTokenFor(secretKey, `portal:${sessionId}`);
export const verifyPortalCsrf = (secretKey: Buffer, sessionId: string, token: string | null) => verifyCsrfToken(secretKey, `portal:${sessionId}`, token);
