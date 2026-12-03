import { currencyDigits, formatMoney } from '@af/ui/format';
import type { Granularity } from './url';

/**
 * Finance formatting: money always with its own currency (never converted, never summed across
 * currencies), margins in basis points, calendar days ("YYYY-MM-DD", already local to the unit).
 */

export function money(cents: number, currency: string, locale: string): string {
  return formatMoney(Math.round(cents), currency, locale);
}

/** Large amounts in compact form for tiles ("R$ 214,6 mil"); small ones in full. */
export function moneyCompact(cents: number, currency: string, locale: string): string {
  const unit = 10 ** currencyDigits(currency);
  if (Math.abs(cents) < 10_000 * unit) return money(cents, currency, locale);
  return new Intl.NumberFormat(locale, { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 1 }).format(cents / unit);
}

/** Minor units as a plain decimal in the currency's precision, for editable fields. */
export function toMajor(cents: number, currency: string): number {
  return cents / 10 ** currencyDigits(currency);
}

export function percentBp(bp: number | null, locale: string, digits = 1): string {
  if (bp === null) return '—';
  return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: digits }).format(bp / 10_000);
}

export function signedPercentBp(bp: number | null, locale: string): string {
  if (bp === null) return '—';
  return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero' }).format(bp / 10_000);
}

/** A calendar day ("2026-12-03" → "3 de dez." style, per locale). */
export function day(date: string, locale: string, withYear = false): string {
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`)).replace(/\./g, '');
}

/** The label of a series bucket: a day, the week starting that Monday, or "YYYY-MM". */
export function bucketLabel(bucket: string, g: Granularity, locale: string): string {
  if (g === 'month') {
    const [y, m] = bucket.split('-').map(Number);
    return new Intl.DateTimeFormat(locale, { month: 'short', year: '2-digit', timeZone: 'UTC' })
      .format(new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, 15)))
      .replace(/\./g, '');
  }
  return day(bucket, locale);
}

/** "3 dez – 31 dez 2026" for a period. */
export function periodLabel(from: string, to: string, locale: string): string {
  return `${day(from, locale, from.slice(0, 4) !== to.slice(0, 4))} – ${day(to, locale, true)}`;
}

/** Tone of a margin: negative is danger, below target warns. */
export function marginTone(bp: number | null, targetBp: number | null): 'danger' | 'warn' | 'ok' | 'muted' {
  if (bp === null) return 'muted';
  if (bp < 0) return 'danger';
  if (targetBp !== null && bp < targetBp) return 'warn';
  return 'ok';
}

/** Hourly cost per minute shown as cost of a session length (cents, rounded half away from zero). */
export function costOfMinutes(minutes: number, hourlyCents: number): number {
  const v = (minutes * hourlyCents) / 60;
  return Math.sign(v) * Math.round(Math.abs(v));
}

/** Currencies to choose from: the preferred ones first, then every ISO 4217 code the runtime knows. */
export function currencyOptions(locale: string, preferred: readonly string[]): { value: string; label: string }[] {
  const all = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('currency') : [];
  const names = new Intl.DisplayNames(locale, { type: 'currency' });
  const codes = [...new Set([...preferred.filter(Boolean), ...all])];
  return codes.map((c) => ({ value: c, label: `${c} · ${names.of(c) ?? c}` }));
}

/** Change of the suggested price against the current one, in basis points (null without a price). */
export function priceChangeBp(s: { currentPriceCents: number | null; suggestedPriceCents: number }): number | null {
  if (!s.currentPriceCents) return null;
  return Math.round(((s.suggestedPriceCents - s.currentPriceCents) * 10_000) / s.currentPriceCents);
}
