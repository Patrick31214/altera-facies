import type { paths } from '@af/sdk';
import type { TFunction } from '@/i18n';

/** Privacy self-service (LGPD) in the portal: API shapes and pure helpers (unit-tested). */
export type Privacy = paths['/portal/patients/{patientId}/privacy']['get']['responses']['200']['content']['application/json'];
export type PrivacyConsent = Privacy['consents'][number];
export type PrivacyRequest = Privacy['requests'][number];
export type RequestKind = PrivacyRequest['kind'];
export type RequestSection = NonNullable<PrivacyRequest['section']>;
export type ExportInfo = NonNullable<PrivacyRequest['export']>;

export const REQUEST_KINDS: readonly RequestKind[] = ['export', 'correction', 'deletion'];
export const REQUEST_SECTIONS: readonly RequestSection[] = ['identity', 'contact', 'address', 'anamnesis', 'clinical_record', 'other'];

/** The URL value of each request form (`?pedir=copia|correcao|exclusao`). */
export const KIND_PARAM: Record<RequestKind, string> = { export: 'copia', correction: 'correcao', deletion: 'exclusao' };
export function kindFromParam(value: string | null): RequestKind | null {
  return REQUEST_KINDS.find((k) => KIND_PARAM[k] === value) ?? null;
}

export function isOpen(r: Pick<PrivacyRequest, 'status'>): boolean {
  return r.status === 'open' || r.status === 'in_review';
}

/** The patient may cancel an open correction or deletion; an export runs by itself. */
export function canCancel(r: Pick<PrivacyRequest, 'status' | 'kind'>): boolean {
  return isOpen(r) && r.kind !== 'export';
}

export function statusTone(status: PrivacyRequest['status']): 'ok' | 'warn' | 'err' | 'line' | 'neutral' {
  if (status === 'completed') return 'ok';
  if (status === 'rejected') return 'err';
  if (status === 'cancelled') return 'line';
  return status === 'in_review' ? 'warn' : 'neutral';
}

/** Whether the export can be downloaded now (ready and not past its expiry). */
export function exportDownloadable(e: ExportInfo | null, now: Date): boolean {
  return !!e && e.status === 'ready' && !!e.expiresAt && new Date(e.expiresAt).getTime() > now.getTime();
}

/** Open requests of one kind (the server accepts at most a few at a time). */
export function openOfKind(requests: readonly PrivacyRequest[], kind: RequestKind): number {
  return requests.filter((r) => r.kind === kind && isOpen(r)).length;
}

/** "2,4 MB": a file size in the locale's notation. */
export function formatBytes(bytes: number, locale: string): string {
  const units = ['B', 'KB', 'MB', 'GB'] as const;
  let value = bytes;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: i === 0 ? 0 : 1 }).format(value)} ${units[i]}`;
}

/** "nome, endereço": the corrected fields in the patient's words (unknown keys are left out). */
export function appliedFieldsText(t: TFunction, fields: readonly string[]): string {
  const known = new Set(['fullName', 'birthDate', 'socialName', 'sex', 'gender', 'occupation', 'address', 'emergencyContact', 'notes', 'contacts.add', 'contacts.remove']);
  return fields
    .filter((f) => known.has(f))
    .map((f) => t(`privacy.field.${f as 'fullName'}`))
    .join(', ');
}

/** Codes are digits; spaces and dashes typed by the patient are ignored. */
export function normalizeCode(code: string): string {
  return code.replace(/[\s-]/g, '');
}

/**
 * Downloads a file without leaving the page and without it ever entering the offline cache: a
 * plain fetch (the service worker only caches page navigations and a few listed API reads), then
 * a temporary object URL that is released right after the browser takes the file.
 */
export async function downloadFile(url: string, fileName: string): Promise<void> {
  const response = await fetch(url, { cache: 'no-store', credentials: 'same-origin' });
  if (!response.ok) throw new Error(`download_failed_${response.status}`);
  const blob = await response.blob();
  const href = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = href;
    a.download = fileName;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(href), 10_000);
  }
}
