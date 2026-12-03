import { formatMoney } from '@af/ui';

/**
 * Pure helpers of the stock screens: calendar dates (expiry dates are dates of the unit's calendar,
 * never instants, so they are formatted in UTC), quantities in the product's unit, expiry tones and
 * the FEFO default of lot pickers.
 */

export type ExpiryTone = 'err' | 'warn' | 'neutral' | 'ok';

/** Whole days from `from` to `to` (both YYYY-MM-DD). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** YYYY-MM-DD plus `n` days. */
export function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/** "12 mar 2027" for a calendar date. */
export function calendarDate(date: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${date}T12:00:00Z`))
    .replace(/\./g, '');
}

/** "12/03" for a chart axis. */
export function shortDate(date: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', timeZone: 'UTC' }).format(
    new Date(`${date}T12:00:00Z`),
  );
}

/** An instant in the unit's time zone ("03/12/2026 14:05"). */
export function instant(iso: string, locale: string, timeZone?: string): string {
  return new Intl.DateTimeFormat(locale, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    ...(timeZone ? { timeZone } : {}),
  }).format(new Date(iso));
}

/** A quantity with up to three decimals ("1,5"), no unit. */
export function quantity(n: number, locale: string, maxDigits = 3): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: maxDigits }).format(n);
}

/** The translator slice the unit helpers need (the app's `t`). */
export type UnitT = (key: `stock.unitShort.${'U' | 'ml' | 'vial'}`) => string;

/** The short label of a stock unit from the catalog ("U", "ml", "fr."); an unknown unit is shown as stored. */
export function unitLabel(t: UnitT, unit: string): string {
  return unit === 'U' || unit === 'ml' || unit === 'vial' ? t(`stock.unitShort.${unit}`) : unit;
}

/** A quantity in the product's stock unit ("150 U", "1,5 ml", "2 fr."). */
export function withUnit(t: UnitT, n: number, unit: string, locale: string): string {
  return `${quantity(n, locale)} ${unitLabel(t, unit)}`;
}

export function money(
  m: { amountCents: number; currency: string } | null | undefined,
  locale: string,
): string {
  return m ? formatMoney(m.amountCents, m.currency, locale) : '—';
}

/** The tone of an expiry badge: expired, within 30 days, within 90 days, later. */
export function expiryTone(daysToExpiry: number): ExpiryTone {
  if (daysToExpiry < 0) return 'err';
  if (daysToExpiry <= 30) return 'warn';
  if (daysToExpiry <= 90) return 'neutral';
  return 'ok';
}

export interface PickableLot {
  readonly id: string;
  readonly expiresOn: string;
  readonly remaining: number;
  readonly locationId?: string | null;
}

/**
 * FEFO (first expiry, first out): the lots a picker offers in order — usable lots (not expired, with
 * stock) by expiry date, then code order is kept stable by id — and the one it selects by default:
 * the earliest-expiring lot that covers `needed` on its own, else the earliest-expiring lot.
 * A location narrows the choice when it has a usable lot.
 */
export function fefoOrder<L extends PickableLot>(lots: readonly L[], today: string): L[] {
  return lots
    .filter((l) => l.remaining > 0 && l.expiresOn >= today)
    .slice()
    .sort((a, b) =>
      a.expiresOn < b.expiresOn ? -1 : a.expiresOn > b.expiresOn ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
    );
}

export function defaultLot<L extends PickableLot>(
  lots: readonly L[],
  today: string,
  opts: { needed?: number; locationId?: string | null } = {},
): L | null {
  let usable = fefoOrder(lots, today);
  if (opts.locationId) {
    const here = usable.filter((l) => l.locationId === opts.locationId);
    if (here.length) usable = here;
  }
  if (!usable.length) return null;
  const needed = opts.needed ?? 0;
  if (needed > 0) {
    const covering = usable.find((l) => l.remaining >= needed);
    if (covering) return covering;
  }
  return usable[0]!;
}

/**
 * Cost of one stock unit (one U, one ml, one vial) from the price of one sealed package, in minor
 * units: `packageCents ÷ quantityPerPackage`, rounded half up to the minor unit. Lots store this
 * per-unit cost (Finance costs a session as quantity used × unit cost); null when it cannot be
 * computed (no price, or a content that is not positive).
 */
export function costPerStockUnit(
  packageCents: number | null,
  quantityPerPackage: number | null | undefined,
): number | null {
  if (packageCents === null || !Number.isSafeInteger(packageCents) || packageCents < 0) return null;
  if (
    quantityPerPackage === null ||
    quantityPerPackage === undefined ||
    !Number.isFinite(quantityPerPackage) ||
    quantityPerPackage <= 0
  )
    return null;
  return Math.round(packageCents / quantityPerPackage);
}

/** Sum of money amounts in one currency (null when there is none or currencies differ). */
export function sumMoney(
  items: readonly ({ amountCents: number; currency: string } | null)[],
): { amountCents: number; currency: string } | null {
  const present = items.filter((m): m is { amountCents: number; currency: string } => m !== null);
  if (!present.length) return null;
  const currency = present[0]!.currency;
  if (present.some((m) => m.currency !== currency)) return null;
  return { amountCents: present.reduce((n, m) => n + m.amountCents, 0), currency };
}
