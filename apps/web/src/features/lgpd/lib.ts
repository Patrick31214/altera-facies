import type { paths } from '@af/sdk';

/** LGPD in the clinic web: API shapes and pure helpers (unit-tested). */
type Ok<T> = T extends { responses: { 200: { content: { 'application/json': infer R } } } } ? R : T extends { responses: { 201: { content: { 'application/json': infer R } } } } ? R : never;

export type RequestPage = Ok<paths['/lgpd/requests']['get']>;
export type StaffRequest = RequestPage['items'][number];
export type RequestDetail = Ok<paths['/lgpd/requests/{requestId}']['get']>;
export type Current = NonNullable<RequestDetail['current']>;
export type LgpdSettings = Ok<paths['/lgpd/settings']['get']>;
export type RequestKind = StaffRequest['kind'];
export type RequestSection = NonNullable<StaffRequest['section']>;
export type LegalBasis = NonNullable<StaffRequest['legalBasis']>;
export type AcceptBody = NonNullable<paths['/lgpd/requests/{requestId}/accept']['post']['requestBody']>['content']['application/json'];

export const KINDS: readonly RequestKind[] = ['export', 'correction', 'deletion'];
export const SECTIONS: readonly RequestSection[] = ['identity', 'contact', 'address', 'anamnesis', 'clinical_record', 'other'];
export const BASES: readonly LegalBasis[] = ['legal_retention', 'regular_exercise_of_rights', 'health_protection', 'consent_withdrawn', 'not_applicable', 'other'];
/** Bases that can justify keeping data when a deletion is accepted (the rest, for rejections, are checked by the server). */
export const DELETION_BASES: readonly LegalBasis[] = ['legal_retention', 'regular_exercise_of_rights', 'health_protection', 'other'];
/** Bases that can justify a rejection (mirrors the server rule). */
export function rejectionBases(kind: RequestKind): LegalBasis[] {
  return BASES.filter((b) => b !== 'consent_withdrawn' && !(kind === 'deletion' && b === 'not_applicable'));
}

/** The queue filters, read from and written to the URL (law 11: closing a request keeps them). */
export interface QueueFilters {
  readonly status: 'open' | 'closed' | 'all';
  readonly kind: RequestKind | 'all';
  readonly assigned: 'me' | 'nobody' | 'anyone';
  readonly overdue: boolean;
  /** One patient's requests (from the patient record). */
  readonly patientId: string | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function readFilters(params: URLSearchParams): QueueFilters {
  const status = params.get('situacao');
  const kind = params.get('tipo');
  const assigned = params.get('responsavel');
  return {
    status: status === 'closed' || status === 'all' ? status : 'open',
    kind: KINDS.includes(kind as RequestKind) ? (kind as RequestKind) : 'all',
    assigned: assigned === 'me' || assigned === 'nobody' ? assigned : 'anyone',
    overdue: params.get('atrasados') === '1',
    patientId: UUID_RE.test(params.get('paciente') ?? '') ? params.get('paciente') : null,
  };
}

export function filtersQuery(f: QueueFilters): string {
  const p = new URLSearchParams();
  if (f.status !== 'open') p.set('situacao', f.status);
  if (f.kind !== 'all') p.set('tipo', f.kind);
  if (f.assigned !== 'anyone') p.set('responsavel', f.assigned);
  if (f.overdue) p.set('atrasados', '1');
  if (f.patientId) p.set('paciente', f.patientId);
  const s = p.toString();
  return s ? `?${s}` : '';
}

export function statusTone(status: StaffRequest['status']): 'ok' | 'warn' | 'err' | 'line' | 'neutral' {
  if (status === 'completed') return 'ok';
  if (status === 'rejected') return 'err';
  if (status === 'cancelled') return 'line';
  return status === 'in_review' ? 'warn' : 'neutral';
}

export function deadlineTone(deadline: StaffRequest['deadline']): 'ok' | 'warn' | 'err' | 'line' {
  return deadline === 'overdue' ? 'err' : deadline === 'due_soon' ? 'warn' : deadline === 'on_time' ? 'ok' : 'line';
}

type Address = { line1?: string | null; line2?: string | null; district?: string | null; city?: string | null; region?: string | null; postalCode?: string | null; country?: string | null };
export const ADDRESS_FIELDS = ['line1', 'line2', 'district', 'city', 'region', 'postalCode'] as const;
export type AddressField = (typeof ADDRESS_FIELDS)[number];

export interface CorrectionDraft {
  fullName: string;
  socialName: string;
  birthDate: string;
  address: Record<AddressField, string>;
  removeContactIds: string[];
  addPhone: string;
  addEmail: string;
}

export function draftFrom(current: Current | null): CorrectionDraft {
  const a = (current?.address ?? {}) as Address;
  return {
    fullName: current?.fullName ?? '',
    socialName: current?.socialName ?? '',
    birthDate: current?.birthDate ?? '',
    address: Object.fromEntries(ADDRESS_FIELDS.map((k) => [k, a[k] ?? ''])) as Record<AddressField, string>,
    removeContactIds: [],
    addPhone: '',
    addEmail: '',
  };
}

const norm = (v: string) => v.trim();
const orNull = (v: string) => (norm(v) ? norm(v) : null);

/**
 * Only what changed goes to the server (applied through the patient actions, with before and
 * after). Returns null when nothing changed.
 */
export function correctionChanges(current: Current | null, d: CorrectionDraft, country: string): AcceptBody['changes'] | null {
  if (!current) return null;
  const patient: Record<string, unknown> = {};
  if (norm(d.fullName) && norm(d.fullName) !== current.fullName) patient.fullName = norm(d.fullName);
  if (orNull(d.socialName) !== (current.socialName ?? null)) patient.socialName = orNull(d.socialName);
  if (orNull(d.birthDate) !== (current.birthDate ?? null)) patient.birthDate = orNull(d.birthDate);
  const before = (current.address ?? {}) as Address;
  if (ADDRESS_FIELDS.some((k) => orNull(d.address[k]) !== (before[k] ?? null))) {
    patient.address = { country: before.country ?? country, ...Object.fromEntries(ADDRESS_FIELDS.map((k) => [k, orNull(d.address[k])])) };
  }
  const addContacts = [
    ...(norm(d.addPhone) ? [{ kind: 'phone' as const, value: norm(d.addPhone) }] : []),
    ...(norm(d.addEmail) ? [{ kind: 'email' as const, value: norm(d.addEmail) }] : []),
  ];
  const removeContactIds = d.removeContactIds.filter((id) => current.contacts.some((c) => c.id === id));
  if (!Object.keys(patient).length && !addContacts.length && !removeContactIds.length) return null;
  return {
    ...(Object.keys(patient).length ? { patient } : {}),
    ...(addContacts.length ? { addContacts } : {}),
    ...(removeContactIds.length ? { removeContactIds } : {}),
  };
}

/** A before/after value as one readable line (addresses and contact lists flattened). */
export function valueText(v: unknown): string {
  if (v === null || v === undefined || v === '') return '—';
  if (Array.isArray(v)) return v.map(valueText).join('; ') || '—';
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if ('value' in o) return String(o.value);
    return (
      Object.entries(o)
        .filter(([k, x]) => k !== 'country' && x !== null && x !== '')
        .map(([, x]) => valueText(x))
        .join(', ') || '—'
    );
  }
  return typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string' ? String(v) : '—';
}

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

/**
 * Downloads without leaving the page and without the file entering the offline cache (the
 * service worker caches page navigations; a plain fetch of /v1/lgpd/exports is not cached).
 */
export async function downloadFile(url: string, fileName: string): Promise<void> {
  const response = await fetch(url, { cache: 'no-store', credentials: 'same-origin' });
  if (!response.ok) throw new Error(`download_failed_${response.status}`);
  const href = URL.createObjectURL(await response.blob());
  try {
    const a = document.createElement('a');
    a.href = href;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(href), 10_000);
  }
}
