import { CURRENCY_DATA } from './currencies.generated';
import { escapeRegExp, numberFormat, separators } from './number-format';

export { centsFromDigits, formatNumber, parseLocaleNumber, separators } from './number-format';

/**
 * Locale-aware formatting helpers shared by the components (money in integer cents, numbers, ISO dates).
 * All money is an integer number of cents plus an ISO 4217 currency (docs/brief/contracts.md §2).
 */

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

