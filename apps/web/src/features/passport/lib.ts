import type { paths } from '@af/sdk';
import type { MessageKey, TFunction } from '@/i18n';

/** The Beauty Passport in the clinic web: API shapes and pure helpers (unit-tested). */
type Json<P extends keyof paths, M extends 'get' | 'post' | 'put'> = paths[P][M] extends { responses: { 200: { content: { 'application/json': infer R } } } }
  ? R
  : paths[P][M] extends { responses: { 201: { content: { 'application/json': infer R } } } }
    ? R
    : never;

export type PassportData = Json<'/patients/{patientId}/passport', 'get'>;
export type Passport = PassportData['passport'];
export type PassportSettings = PassportData['settings'];
export type PassportEntry = NonNullable<Passport['entries']>[number];
export type LinkPage = Json<'/patients/{patientId}/passport/links', 'get'>;
export type PassportLink = LinkPage['items'][number];
export type PassportSection = PassportLink['sections'][number];
export type CreatedLink = Json<'/patients/{patientId}/passport/links', 'post'>;
export type ViewPage = Json<'/passport/links/{linkId}/views', 'get'>;

export const SECTIONS: readonly PassportSection[] = ['procedures', 'products', 'alerts', 'photos'];
export const DEFAULT_SECTIONS: readonly PassportSection[] = ['procedures', 'products', 'alerts'];
/** The consent text version recorded when the patient authorises sharing at the clinic. */
export const SHARING_CONSENT_VERSION = 'web.passport_sharing.2026-12';

const STEPS = [1, 24, 72, 168, 720, 2160] as const;
/** Validity choices (hours) under the organization's maximum, always including its default. */
export function validityOptions(maxHours: number, defaultHours: number): number[] {
  const set = new Set<number>(STEPS.filter((h) => h <= maxHours));
  if (defaultHours >= 1 && defaultHours <= maxHours) set.add(defaultHours);
  if (maxHours >= 1) set.add(maxHours);
  if (set.size === 0) set.add(1);
  return [...set].sort((a, b) => a - b);
}

export function validityLabel(t: TFunction, hours: number, defaultHours?: number): string {
  const days = hours % 24 === 0 ? hours / 24 : null;
  const label = days !== null ? (days === 1 ? t('passport.validity.day') : t('passport.validity.days', { n: days })) : hours === 1 ? t('passport.validity.hour') : t('passport.validity.hours', { n: hours });
  return hours === defaultHours ? t('passport.validity.default', { label }) : label;
}

/** Access codes: 4 to 12 letters or digits (spaces and dashes ignored). */
export function accessCodeValid(code: string): boolean {
  return /^[A-Z0-9]{4,12}$/.test(code.normalize('NFKC').replace(/[\s-]/g, '').toUpperCase());
}

export function linkTone(status: PassportLink['status']): 'ok' | 'line' | 'err' {
  return status === 'active' ? 'ok' : status === 'expired' ? 'line' : 'err';
}

export const kindKey = (kind: string) => `passport.kind.${kind}` as MessageKey;

/** "Botox, Hialuronidase · Glabela, Testa": products (or kinds) and areas of one session. */
export function entryLine(e: PassportEntry, t: TFunction): string {
  const products = [...new Set(e.applications.map((a) => a.productName ?? t(kindKey(a.productKind))))];
  const areas = [...new Set(e.areas.map((a) => a.label))];
  return [products.join(', ') || e.procedure || '', areas.join(', ')].filter(Boolean).join(' · ');
}

/** "01/05/2027": a calendar day (lot expiry, return date) without time-zone shifts. */
export function calendarDay(day: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${day}T12:00:00Z`));
}

export function quantity(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value);
}

/** Organization rules typed in days, sent in hours; the suggested validity cannot pass the longest. */
export function settingsProblem(maxDays: number, defaultDays: number): 'max_range' | 'default_range' | 'above_max' | null {
  if (!Number.isInteger(maxDays) || maxDays < 1 || maxDays > 90) return 'max_range';
  if (!Number.isInteger(defaultDays) || defaultDays < 1) return 'default_range';
  return defaultDays > maxDays ? 'above_max' : null;
}
