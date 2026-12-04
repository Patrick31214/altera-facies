/**
 * Locale-aware number helpers (no currency data: modules that only format numbers stay small).
 */

const formatterCache = new Map<string, Intl.NumberFormat>();

export function numberFormat(locale: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  let formatter = formatterCache.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, options);
    formatterCache.set(key, formatter);
  }
  return formatter;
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

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
