/**
 * One person can be a patient of several clinics (one portal account, one patient record per
 * clinic). The portal shows one record at a time; the choice is kept in a cookie.
 */
export const PATIENT_COOKIE = 'af_portal_patient';

export interface ClinicLink {
  readonly patientId: string;
  readonly organizationId: string;
  readonly organizationName: string;
  readonly clinic: { readonly id: string; readonly name: string; readonly timeZone: string };
  readonly firstName: string;
  readonly since: string | null;
}

export interface PortalSession {
  readonly accountId: string;
  readonly locale: 'pt-BR' | 'en' | 'es';
  readonly contacts: readonly { id: string; kind: 'phone' | 'email'; hint: string }[];
  readonly passkeys: number;
  readonly clinics: readonly ClinicLink[];
}

/** The saved record when it is still one of the account's, else the first. */
export function pickPatient<T extends Pick<ClinicLink, 'patientId'>>(clinics: readonly T[], saved: string | null | undefined): T | null {
  return clinics.find((c) => c.patientId === saved) ?? clinics[0] ?? null;
}

/** Remembers on this device which clinic the patient is looking at. */
export function patientCookie(patientId: string, secure: boolean): string {
  return `${PATIENT_COOKIE}=${patientId}; path=/; samesite=strict; max-age=31536000${secure ? '; secure' : ''}`;
}

/** A path with one query parameter set (or removed with null), keeping the others: overlay URLs (law 11). */
export function withParam(pathname: string, search: string, key: string, value: string | null): string {
  const params = new URLSearchParams(search);
  if (value === null) params.delete(key);
  else params.set(key, value);
  const q = params.toString();
  return q ? `${pathname}?${q}` : pathname;
}
