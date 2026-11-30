import { z } from 'zod';
import { CURRENCY_DATA, type CurrencyCode } from './currencies.generated';
import { COUNTRY_DATA } from './data.generated';
import type { CountryRecord } from './types';

/**
 * The catalog of every ISO 3166-1 country: currency, languages, time zones, calling codes and
 * address format (contracts.md §2). Commercial switches (sale on/off, prices, providers) are not
 * here: they are the Founder's, stored in `country_settings`.
 */
export const DEFAULT_COUNTRY = 'BR';

const BY_CODE = new Map<string, CountryRecord>(COUNTRY_DATA.map((c) => [c.code, c]));

export const COUNTRY_CODES: readonly string[] = COUNTRY_DATA.map((c) => c.code);

export function isCountryCode(code: unknown): code is string {
  return typeof code === 'string' && BY_CODE.has(code);
}

export function getCountry(code: string): CountryRecord | undefined {
  return BY_CODE.get(code.toUpperCase());
}

/** Like getCountry, but the code must exist (validated input). */
export function country(code: string): CountryRecord {
  const c = getCountry(code);
  if (!c) throw new RangeError(`unknown country ${code}`);
  return c;
}

export function allCountries(): readonly CountryRecord[] {
  return COUNTRY_DATA;
}

/** ISO 3166-1 alpha-2, normalized to upper case. */
export const zCountryCode = () =>
  z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .refine((v) => BY_CODE.has(v), 'validation.country');

// ── Currencies (ISO 4217) ──────────────────────────────────────────────────────────
export function isCurrencyCode(code: unknown): code is CurrencyCode {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(CURRENCY_DATA, code);
}

/** The exponent of `amountCents` for a currency (2 for BRL, 0 for JPY, 3 for KWD). */
export function minorUnits(currency: string): number {
  if (!isCurrencyCode(currency)) throw new RangeError(`unknown currency ${currency}`);
  return CURRENCY_DATA[currency].minorUnits;
}

export const CURRENCY_CODES = Object.keys(CURRENCY_DATA) as CurrencyCode[];

export const zCurrency = () =>
  z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .refine((v) => isCurrencyCode(v), 'validation.currency');

// ── Localized names (CLDR through Intl) ───────────────────────────────────────────
const displayNames = new Map<string, Intl.DisplayNames>();

function names(locale: string, type: 'region' | 'currency' | 'language'): Intl.DisplayNames {
  const key = `${locale}:${type}`;
  let n = displayNames.get(key);
  if (!n) {
    n = new Intl.DisplayNames([locale], { type, fallback: 'code' });
    displayNames.set(key, n);
  }
  return n;
}

// With `fallback: 'code'`, Intl.DisplayNames#of always returns a string (the code itself when CLDR has no name).
export function countryName(code: string, locale = 'pt-BR'): string {
  return names(locale, 'region').of(code) as string;
}

export function currencyName(code: string, locale = 'pt-BR'): string {
  return names(locale, 'currency').of(code) as string;
}

export function languageName(tag: string, locale = 'pt-BR'): string {
  try {
    return names(locale, 'language').of(tag) as string;
  } catch {
    return tag;
  }
}

/** The interface languages the platform ships (message catalogs). */
export const PLATFORM_LOCALES = ['pt-BR', 'en', 'es'] as const;
export type PlatformLocale = (typeof PLATFORM_LOCALES)[number];

/** The platform locale that best serves a country's languages (Portuguese → pt-BR, Spanish → es, else en). */
export function defaultPlatformLocale(code: string): PlatformLocale {
  const langs = getCountry(code)?.languages ?? [];
  if (langs.some((l) => l.startsWith('pt-'))) return 'pt-BR';
  if (langs.some((l) => l.startsWith('es-'))) return 'es';
  return 'en';
}

/** A valid IANA time zone of the country. */
export function isCountryTimeZone(code: string, zone: string): boolean {
  return getCountry(code)?.timeZones.includes(zone) ?? false;
}

export function defaultTimeZone(code: string): string {
  return country(code).timeZones[0] as string;
}
