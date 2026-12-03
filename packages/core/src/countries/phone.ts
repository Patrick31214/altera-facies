import { getExampleNumber, parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js/max';
import examples from 'libphonenumber-js/mobile/examples';
import { z } from 'zod';
import { formatPhone as formatBrPhone, normalizePhone as normalizeBrPhone } from '../validators/index';
import { DEFAULT_COUNTRY, getCountry } from './catalog';

/**
 * Phone numbers in every country, stored in E.164 (contracts.md §2). Brazilian numbers keep the
 * foundation's rules (DDD list, 9-digit mobiles). Other countries use libphonenumber's full
 * metadata (Google's libphonenumber via libphonenumber-js, MIT).
 *
 * A number typed without "+" is read in the context country; with "+" (or "00") it may be from
 * anywhere (a Brazilian clinic can have a Portuguese patient).
 */
export function normalizePhoneFor(input: string, countryCode: string = DEFAULT_COUNTRY): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const international = trimmed.startsWith('+') || trimmed.startsWith('00');
  const context = countryCode.toUpperCase();
  const asInternational = trimmed.startsWith('00') ? `+${trimmed.slice(2)}` : trimmed;
  if (context === 'BR' && !international) return normalizeBrPhone(trimmed);
  if (international && /^\+55/.test(asInternational.replace(/[^\d+]/g, ''))) return normalizeBrPhone(asInternational);
  if (!getCountry(context)) return null;
  const parsed = parsePhoneNumberFromString(asInternational, international ? undefined : (context as CountryCode));
  return parsed?.isValid() ? parsed.number : null;
}

/** National format for numbers of the context country, international format for the others. */
export function formatPhoneFor(e164: string, countryCode: string = DEFAULT_COUNTRY): string {
  if (e164.startsWith('+55')) {
    const br = formatBrPhone(e164);
    return countryCode.toUpperCase() === 'BR' ? br : `+55 ${br}`;
  }
  const parsed = parsePhoneNumberFromString(e164);
  if (!parsed) return e164;
  return parsed.country === countryCode.toUpperCase() ? parsed.formatNational() : parsed.formatInternational();
}

/** The country a stored E.164 number belongs to (null when unknown). */
export function phoneCountry(e164: string): string | null {
  if (e164.startsWith('+55')) return 'BR';
  return parsePhoneNumberFromString(e164)?.country ?? null;
}

/** An example mobile number, nationally formatted, for placeholders. */
export function examplePhone(countryCode: string): string | null {
  const c = countryCode.toUpperCase();
  if (c === 'BR') return '(11) 91234-5678';
  // libphonenumber answers undefined (never throws) for countries without an example.
  return getExampleNumber(c as CountryCode, examples)?.formatNational() ?? null;
}

/** Zod schema that normalizes to E.164 in the context country. */
export const zPhoneFor = (countryCode: string) =>
  z.string().transform((v, ctx) => {
    const n = normalizePhoneFor(v, countryCode);
    if (n === null) {
      ctx.addIssue({ code: 'custom', message: 'validation.phone' });
      return z.NEVER;
    }
    return n;
  });
