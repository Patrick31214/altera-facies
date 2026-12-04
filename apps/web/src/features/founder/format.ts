import { currencyDigits, formatMoney, type IsoDate } from '@af/ui';

/**
 * Formatting for the Founder console. Money is integer cents; percentages are basis points
 * (30% = 3000). Dates are shown in the platform's time zone (the same one the spend counters
 * and the billing periods use).
 */
export const PLATFORM_TIME_ZONE = 'America/Sao_Paulo';
export const PLATFORM_CURRENCY = 'BRL';

export function money(cents: number, locale: string, currency = PLATFORM_CURRENCY): string {
  return formatMoney(Math.round(cents), currency, locale);
}

/** Large amounts in compact form for KPI tiles ("R$ 214,6 mil"); small ones in full. */
export function moneyCompact(cents: number, locale: string, currency = PLATFORM_CURRENCY): string {
  if (Math.abs(cents) < 1_000_000) return money(cents, locale, currency);
  return new Intl.NumberFormat(locale, { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 1 }).format(cents / 10 ** currencyDigits(currency));
}

export function percentBp(bp: number, locale: string, maxDigits = 1): string {
  return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: maxDigits }).format(bp / 10_000);
}

export function signedPercentBp(bp: number, locale: string): string {
  return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero' }).format(bp / 10_000);
}

export function integer(n: number, locale: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(n);
}

export function dateShort(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: PLATFORM_TIME_ZONE }).format(new Date(iso)).replace('.', '');
}

export function dateMedium(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { day: '2-digit', month: 'short', year: 'numeric', timeZone: PLATFORM_TIME_ZONE }).format(new Date(iso)).replace(/\./g, '');
}

export function dateTime(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: PLATFORM_TIME_ZONE }).format(new Date(iso));
}

export function timeOfDay(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', timeZone: PLATFORM_TIME_ZONE }).format(new Date(iso));
}

/** "2026-03" → "mar". */
export function monthLabel(month: string, locale: string): string {
  const [y, m] = month.split('-').map(Number);
  return new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' })
    .format(new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, 15)))
    .replace('.', '');
}

/** The calendar day of an instant in the platform time zone. */
export function isoToDate(iso: string | null): IsoDate | null {
  if (!iso) return null;
  return new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: PLATFORM_TIME_ZONE }).format(new Date(iso));
}

function offsetOf(date: IsoDate, time: string): string {
  // The zone's UTC offset at that local date and time ("GMT-03:00" → "-03:00").
  const probe = new Date(`${date}T${time}Z`);
  const name = new Intl.DateTimeFormat('en-US', { timeZone: PLATFORM_TIME_ZONE, timeZoneName: 'longOffset' })
    .formatToParts(probe)
    .find((p) => p.type === 'timeZoneName')?.value;
  const m = /GMT([+-]\d{2}):?(\d{2})?/.exec(name ?? '');
  return m ? `${m[1]}:${m[2] ?? '00'}` : 'Z';
}

/** Start of a calendar day in the platform time zone, as an ISO instant. */
export function startOfDayIso(date: IsoDate | null): string | null {
  return date ? `${date}T00:00:00${offsetOf(date, '00:00:00')}` : null;
}

/** End of a calendar day (23:59:59) in the platform time zone, as an ISO instant. */
export function endOfDayIso(date: IsoDate | null): string | null {
  return date ? `${date}T23:59:59${offsetOf(date, '23:59:59')}` : null;
}

/** Where a promotional window stands right now. */
export function windowState(from: string | null, until: string | null, now = Date.now()): 'scheduled' | 'active' | 'ended' {
  if (until && new Date(until).getTime() <= now) return 'ended';
  if (from && new Date(from).getTime() > now) return 'scheduled';
  return 'active';
}
