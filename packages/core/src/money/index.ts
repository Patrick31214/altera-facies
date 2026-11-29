/**
 * Money is an integer number of cents plus an ISO 4217 currency (contracts.md §2).
 * Floating point never touches an amount: every operation works on safe integers.
 */
export type Currency = 'BRL' | 'USD' | 'EUR';

export interface Money {
  readonly amountCents: number;
  readonly currency: Currency;
}

export function assertCents(value: number): number {
  if (!Number.isSafeInteger(value)) throw new RangeError(`not an integer number of cents: ${value}`);
  return value;
}

export function money(amountCents: number, currency: Currency = 'BRL'): Money {
  return { amountCents: assertCents(amountCents), currency };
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

export function formatMoney(amountCents: number, currency: Currency = 'BRL', locale = 'pt-BR'): string {
  const key = `${locale}:${currency}`;
  let f = formatters.get(key);
  if (!f) {
    f = new Intl.NumberFormat(locale, { style: 'currency', currency, minimumFractionDigits: 2 });
    formatters.set(key, f);
  }
  // Format from the integer parts so no binary floating-point rounding can occur.
  const negative = amountCents < 0;
  const abs = Math.abs(assertCents(amountCents));
  const parts = f.formatToParts(Math.trunc(abs / 100));
  const decimalSep = f.formatToParts(1.5).find((p) => p.type === 'decimal')?.value ?? ',';
  const cents = String(abs % 100).padStart(2, '0');
  let out = '';
  for (const p of parts) {
    if (p.type === 'fraction') out += cents;
    else if (p.type === 'decimal') out += decimalSep;
    else out += p.value;
  }
  return negative ? `-${out}` : out;
}

/**
 * Parses user input such as "R$ 1.234,56", "1234,5" or "1,234.56" into cents.
 * The last "," or "." followed by 1–2 digits is the decimal separator.
 */
export function parseMoney(input: string): number | null {
  const s = input.replace(/[^\d.,-]/g, '');
  if (!/\d/.test(s)) return null;
  const negative = s.startsWith('-');
  const body = s.replace(/-/g, '');
  const m = /^(.*?)[.,](\d{1,2})$/.exec(body);
  const intPart = (m ? m[1] : body)!.replace(/[.,]/g, '');
  const fracPart = m ? m[2]!.padEnd(2, '0') : '00';
  if (!/^\d*$/.test(intPart)) return null;
  const cents = Number(intPart || '0') * 100 + Number(fracPart);
  if (!Number.isSafeInteger(cents)) return null;
  return negative ? -cents : cents;
}
