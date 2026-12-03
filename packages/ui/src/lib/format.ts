import { CURRENCY_DATA } from './currencies.generated';

/**
 * Locale-aware formatting helpers shared by the components (money in integer cents, numbers, ISO dates).
 * All money is an integer number of cents plus an ISO 4217 currency (docs/brief/contracts.md §2).
 */

const formatterCache = new Map<string, Intl.NumberFormat>();

function numberFormat(locale: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  let formatter = formatterCache.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, options);
    formatterCache.set(key, formatter);
  }
  return formatter;
}

/**
 * Number of minor units (the exponent of `amountCents`) for a currency, from ISO 4217 (contracts.md §2):
 * 2 for BRL, 0 for JPY, 3 for KWD. Browsers' CLDR data differs for a few currencies (IQD, LBP…);
 * ISO 4217 is what the API uses, so it wins. Unknown codes fall back to the browser.
 */
export function currencyDigits(currency: string, locale = 'pt-BR'): number {
  const iso = (CURRENCY_DATA as Record<string, { minorUnits: number } | undefined>)[currency];
  if (iso) return iso.minorUnits;
  return numberFormat(locale, { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
}

/** Formats integer cents as currency: 123456 → "R$ 1.234,56" (with a no-break space after the symbol). */
export function formatMoney(cents: number, currency = 'BRL', locale = 'pt-BR'): string {
  if (!Number.isSafeInteger(cents))
    throw new RangeError(`Money must be an integer number of cents: ${cents}`);
  const digits = currencyDigits(currency, locale);
  return numberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(cents / 10 ** digits);
}

/** Decimal and group separators of a locale. */
export function separators(locale: string): { decimal: string; group: string } {
  const parts = numberFormat(locale, { useGrouping: true }).formatToParts(12345.6);
  return {
    decimal: parts.find((p) => p.type === 'decimal')?.value ?? '.',
    group: parts.find((p) => p.type === 'group')?.value ?? ',',
  };
}

/**
 * Parses human money text into integer cents: "R$ 1.234,56" → 123456, "1234" → 123400, "12,5" → 1250.
 * Returns null when the text holds no digits.
 */
export function parseMoneyToCents(text: string, currency = 'BRL', locale = 'pt-BR'): number | null {
  const { decimal } = separators(locale);
  const negative = text.includes('-') || /\(.*\)/.test(text);
  const cleaned = text.replace(new RegExp(`[^0-9${escapeRegExp(decimal)}]`, 'g'), '');
  if (!/\d/.test(cleaned)) return null;
  const digits = currencyDigits(currency, locale);
  const lastDecimal = cleaned.lastIndexOf(decimal);
  let integerPart = cleaned;
  let fraction = '';
  if (lastDecimal !== -1 && digits > 0) {
    integerPart = cleaned.slice(0, lastDecimal);
    fraction = cleaned.slice(lastDecimal + decimal.length);
  }
  integerPart = integerPart.split(decimal).join('');
  fraction = fraction.replace(/\D/g, '').slice(0, digits).padEnd(digits, '0');
  const cents = Number(`${integerPart || '0'}${fraction}`);
  if (!Number.isSafeInteger(cents)) return null;
  return negative ? -cents : cents;
}

/**
 * Cash-register entry used while typing in a money field: every digit typed shifts in from the right,
 * so typing "123456" gives 123456 cents (R$ 1.234,56). Returns null when no digit remains.
 */
export function centsFromDigits(text: string): number | null {
  const digits = text.replace(/\D/g, '').replace(/^0+(?=\d)/, '');
  if (!digits) return null;
  const cents = Number(digits);
  return Number.isSafeInteger(cents) ? cents : null;
}

export function formatNumber(
  value: number,
  locale = 'pt-BR',
  options: Intl.NumberFormatOptions = {},
): string {
  return numberFormat(locale, options).format(value);
}

/**
 * Parses a localized decimal number: "1.234,5" (pt-BR) → 1234.5. Returns null when empty or invalid.
 */
export function parseLocaleNumber(text: string, locale = 'pt-BR'): number | null {
  const { decimal, group } = separators(locale);
  const trimmed = text.trim();
  if (!trimmed) return null;
  const normalized = trimmed
    .split(group === '\u00a0' || group === '\u202f' ? /[\s\u00a0\u202f]/ : group)
    .join('')
    .replace(decimal, '.');
  if (!/^-?\d*(\.\d*)?$/.test(normalized) || normalized === '-' || normalized === '.') return null;
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
