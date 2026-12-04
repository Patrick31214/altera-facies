import type { paths } from '@af/sdk';
import type { Locale, TFunction } from '@/i18n';
import { formatDate } from './format';

/** The Beauty Passport in the portal: API shapes and pure helpers (unit-tested). */
export type PortalPassport = paths['/portal/patients/{patientId}/passport']['get']['responses']['200']['content']['application/json'];
export type Passport = PortalPassport['passport'];
export type PassportSettings = PortalPassport['settings'];
export type PassportEntry = NonNullable<Passport['entries']>[number];
export type PassportLinkPage = paths['/portal/patients/{patientId}/passport/links']['get']['responses']['200']['content']['application/json'];
export type PassportLink = PassportLinkPage['items'][number];
export type PassportView = PassportLink['recentViews'][number];
export type CreatedLink = paths['/portal/patients/{patientId}/passport/links']['post']['responses']['201']['content']['application/json'];
export type PassportSection = PassportLink['sections'][number];

export const SECTIONS: readonly PassportSection[] = ['procedures', 'products', 'alerts', 'photos'];
/** What a new link shares unless the patient changes it (photos only when they choose). */
export const DEFAULT_SECTIONS: readonly PassportSection[] = ['procedures', 'products', 'alerts'];

/** Validity choices (hours) offered under the clinic's maximum; the clinic's default is always one of them. */
const VALIDITY_STEPS = [1, 24, 72, 168, 720, 2160] as const;
export function validityOptions(maxHours: number, defaultHours: number): number[] {
  const set = new Set<number>(VALIDITY_STEPS.filter((h) => h <= maxHours));
  if (defaultHours >= 1 && defaultHours <= maxHours) set.add(defaultHours);
  if (set.size === 0) set.add(Math.max(1, maxHours));
  return [...set].sort((a, b) => a - b);
}

/** "1 hora", "3 dias"…: the unit and amount of a validity in hours. */
export function validityParts(hours: number): { unit: 'hours' | 'days'; n: number } {
  return hours % 24 === 0 ? { unit: 'days', n: hours / 24 } : { unit: 'hours', n: hours };
}

export function linkTone(status: PassportLink['status']): 'ok' | 'line' | 'err' {
  return status === 'active' ? 'ok' : status === 'expired' ? 'line' : 'err';
}

/** Codes are letters and digits (spaces and dashes are ignored), 4 to 12 of them. */
export function accessCodeValid(code: string): boolean {
  const c = code.normalize('NFKC').replace(/[\s-]/g, '').toUpperCase();
  return /^[A-Z0-9]{4,12}$/.test(c);
}

/** "Toxina · glabela, testa": the product (or kind) and the treated areas of one session. */
export function entryLine(e: PassportEntry, kindLabel: (kind: string) => string): string {
  const products = [...new Set(e.applications.map((a) => a.productName ?? kindLabel(a.productKind)))];
  const areas = [...new Set(e.areas.map((a) => a.label))];
  return [products.join(', ') || e.procedure || '', areas.join(', ')].filter(Boolean).join(' · ');
}

/** The lot codes of one session, in order, without repeats. */
export function entryLots(e: PassportEntry): string[] {
  return [...new Set(e.applications.map((a) => a.lotCode).filter((x): x is string => !!x))];
}

/** "1 hora", "3 dias", "30 dias (padrão)": the label of a validity choice. */
export function validityLabel(t: TFunction, hours: number, defaultHours?: number): string {
  const { unit, n } = validityParts(hours);
  const label = unit === 'days' ? (n === 1 ? t('passport.validity.day') : t('passport.validity.days', { n })) : n === 1 ? t('passport.validity.hour') : t('passport.validity.hours', { n });
  return hours === defaultHours ? t('passport.validity.default', { label }) : label;
}

/** "Tratamentos, Produtos e lotes": the shared parts of a link, in the canonical order. */
export function sectionsText(t: TFunction, sections: readonly PassportSection[]): string {
  return SECTIONS.filter((s) => sections.includes(s))
    .map((s) => t(`passport.section.${s}`))
    .join(', ');
}

/** A calendar day ("2027-05-01", e.g. a lot's expiry) in the locale's order, without time-zone shifts. */
export function formatCalendarDate(day: string, locale: Locale): string {
  return formatDate(`${day}T12:00:00Z`, locale, 'UTC');
}

/** Quantities as recorded ("0,5", "20"): up to two decimals, in the locale's notation. */
export function formatQuantity(value: number, locale: Locale): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value);
}

/** The links list after one changed (created or revoked): the new version replaces the old, newest first. */
export function upsertLink(items: readonly PassportLink[], link: PassportLink): PassportLink[] {
  return [link, ...items.filter((l) => l.id !== link.id)].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
