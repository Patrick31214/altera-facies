import { CURRENCY_DATA, type CurrencyCode } from '../countries/currencies.generated';

/**
 * Money is an integer number of minor units (`amountCents`: cents for BRL, USD and EUR; the
 * exponent comes from ISO 4217) plus an ISO 4217 currency (contracts.md §2). Every active ISO 4217
 * currency is supported. Floating point never touches an amount: every operation works on safe integers.
 */
export type Currency = CurrencyCode;

function exponentOf(currency: string): number {
  const c = (CURRENCY_DATA as Record<string, { minorUnits: number } | undefined>)[currency];
  if (!c) throw new RangeError(`unknown currency ${currency}`);
  return c.minorUnits;
}

export interface Money {
  readonly amountCents: number;
  readonly currency: Currency;
}

export function assertCents(value: number): number {
  if (!Number.isSafeInteger(value)) throw new RangeError(`not an integer number of cents: ${value}`);
  return value;
}

export function money(amountCents: number, currency: Currency = 'BRL'): Money {
  exponentOf(currency);
  return { amountCents: assertCents(amountCents), currency };
}

/** A currency's exponent: 2 for BRL, 0 for JPY, 3 for KWD. */
export function currencyExponent(currency: string): number {
  return exponentOf(currency);
}

/** Sums amounts of one currency (an empty list is zero). */
export function sumMoney(currency: Currency, items: readonly Money[]): Money {
  return items.reduce((acc, m) => addMoney(acc, m), money(0, currency));
}

/**
 * Splits an amount into parts proportional to integer weights (largest remainder, so the parts
 * always add up to the total exactly). Used for payment splits and pro-rata refunds.
 */
export function allocate(amountCents: number, weights: readonly number[]): number[] {
  assertCents(amountCents);
  if (!weights.length || weights.some((w) => !Number.isSafeInteger(w) || w < 0)) throw new RangeError('invalid weights');
  const total = weights.reduce((a, b) => a + b, 0);
  if (total === 0) throw new RangeError('weights add up to zero');
  const sign = amountCents < 0 ? -1 : 1;
  const abs = Math.abs(amountCents);
  const raw = weights.map((w) => Math.floor((abs * w) / total));
  let rest = abs - raw.reduce((a, b) => a + b, 0);
  const order = weights
    .map((w, i) => ({ i, r: (abs * w) % total }))
    .sort((a, b) => b.r - a.r || a.i - b.i);
  for (const { i } of order) {
    if (rest <= 0) break;
    raw[i] = (raw[i] as number) + 1;
    rest--;
  }
  return raw.map((v) => sign * v);
}

export function addMoney(a: Money, b: Money): Money {
  if (a.currency !== b.currency) throw new Error(`currency mismatch: ${a.currency} vs ${b.currency}`);
  return money(a.amountCents + b.amountCents, a.currency);
}

/** Integer division rounding half away from zero (commercial rounding). */
export function divRound(numerator: number, denominator: number): number {
  assertCents(numerator);
  if (!Number.isSafeInteger(denominator) || denominator === 0) throw new RangeError('invalid denominator');
  const sign = Math.sign(numerator) * Math.sign(denominator);
  const n = Math.abs(numerator);
  const d = Math.abs(denominator);
  const q = Math.floor(n / d);
  const r = n - q * d;
  return sign * (r * 2 >= d ? q + 1 : q);
}

/** Applies a percentage expressed in basis points (1% = 100 bp). */
export function percentOf(amountCents: number, basisPoints: number): number {
  return divRound(assertCents(amountCents) * basisPoints, 10_000);
}

export type Discount =
  | { readonly kind: 'percent'; readonly percentBp: number }
  | { readonly kind: 'fixed'; readonly amountOffCents: number };

/** Price after a discount, never below zero. */
export function applyDiscount(priceCents: number, discount: Discount | null): number {
  assertCents(priceCents);
  if (!discount) return priceCents;
  const off = discount.kind === 'percent' ? percentOf(priceCents, discount.percentBp) : discount.amountOffCents;
  return Math.max(0, priceCents - off);
}

/** Monthly-equivalent amount of a billing cycle price (annual / 12), for MRR. */
export function monthlyEquivalent(priceCents: number, cycle: 'monthly' | 'annual'): number {
  return cycle === 'annual' ? divRound(priceCents, 12) : assertCents(priceCents);
}

/** Usage pricing: quantity × price, where the price is quoted per `perQuantity` units. */
export function usageAmount(quantity: number, unitPriceCents: number, perQuantity = 1): number {
  return divRound(assertCents(quantity) * assertCents(unitPriceCents), perQuantity);
}

const formatters = new Map<string, Intl.NumberFormat>();

function formatter(locale: string, currency: string, digits: number): Intl.NumberFormat {
  const key = `${locale}:${currency}`;
  let f = formatters.get(key);
  if (!f) {
    f = new Intl.NumberFormat(locale, { style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits });
    formatters.set(key, f);
  }
  return f;
}

/** Formats minor units in any ISO 4217 currency ("R$ 1.234,56", "¥1,235", "KWD 1.235"). */
export function formatMoney(amountCents: number, currency: string = 'BRL', locale = 'pt-BR'): string {
  const digits = exponentOf(currency);
  const f = formatter(locale, currency, digits);
  // Format from the integer parts so no binary floating-point rounding can occur.
  const negative = amountCents < 0;
  const abs = Math.abs(assertCents(amountCents));
  const scale = 10 ** digits;
  const parts = f.formatToParts(Math.trunc(abs / scale));
  const decimalSep = new Intl.NumberFormat(locale).formatToParts(1.5).find((p) => p.type === 'decimal')?.value ?? ',';
  const fraction = digits > 0 ? String(abs % scale).padStart(digits, '0') : '';
  let out = '';
  let wroteFraction = false;
  for (const p of parts) {
    if (p.type === 'fraction') {
      out += fraction;
      wroteFraction = true;
    } else if (p.type === 'decimal') out += decimalSep;
    else out += p.value;
  }
  if (digits > 0 && !wroteFraction) throw new Error(`formatter for ${currency} has no fraction part`);
  return negative ? `-${out}` : out;
}

/**
 * Parses user input such as "R$ 1.234,56", "1234,5" or "1,234.56" into minor units of the
 * currency (default BRL). The last "," or "." followed by 1..exponent digits is the decimal separator.
 */
export function parseMoney(input: string, currency: string = 'BRL'): number | null {
  const digits = exponentOf(currency);
  const s = input.replace(/[^\d.,-]/g, '');
  if (!/\d/.test(s)) return null;
  const negative = s.startsWith('-');
  const body = s.replace(/-/g, '');
  const m = digits > 0 ? new RegExp(`^(.*?)[.,](\\d{1,${digits}})$`).exec(body) : null;
  const intPart = (m ? m[1] : body)!.replace(/[.,]/g, '');
  const fracPart = m ? m[2]!.padEnd(digits, '0') : '0'.repeat(digits);
  if (!/^\d*$/.test(intPart)) return null;
  const minor = Number(intPart || '0') * 10 ** digits + Number(fracPart || '0');
  if (!Number.isSafeInteger(minor)) return null;
  return negative ? -minor : minor;
}

/** Zod shape of a Money value in every API: { amountCents, currency }. */
export function isMoney(v: unknown): v is Money {
  return (
    typeof v === 'object' &&
    v !== null &&
    Number.isSafeInteger((v as Money).amountCents) &&
    typeof (v as Money).currency === 'string' &&
    Object.prototype.hasOwnProperty.call(CURRENCY_DATA, (v as Money).currency)
  );
}
