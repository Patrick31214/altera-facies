import { z } from 'zod';
import { country, getCountry } from './catalog';

/**
 * Postal addresses in every country, validated and formatted with Google's address metadata
 * (format, required fields, postal-code pattern, subdivisions).
 */
export interface Address {
  readonly line1: string | null;
  readonly line2: string | null;
  /** Dependent locality: bairro, suburb, neighbourhood. */
  readonly district: string | null;
  readonly city: string | null;
  /** Administrative area: state, province, prefecture (the subdivision key when the country lists them). */
  readonly region: string | null;
  readonly postalCode: string | null;
  readonly sortingCode: string | null;
}

export type AddressField = 'line1' | 'line2' | 'district' | 'city' | 'region' | 'postalCode' | 'sortingCode';

const TOKEN_FIELDS: Record<string, readonly AddressField[]> = {
  A: ['line1', 'line2'],
  D: ['district'],
  C: ['city'],
  S: ['region'],
  Z: ['postalCode'],
  X: ['sortingCode'],
};

export const EMPTY_ADDRESS: Address = { line1: null, line2: null, district: null, city: null, region: null, postalCode: null, sortingCode: null };

export interface AddressLayoutField {
  readonly field: AddressField;
  readonly required: boolean;
  /** Label kind for the field (e.g. state / province / prefecture; zip / postal / pin). */
  readonly labelKind: string;
}

/** The fields a country's address form shows, in the order of its format, one array per line. */
export function addressLayout(code: string): AddressLayoutField[][] {
  const c = country(code);
  const required = new Set(c.address.required.split(''));
  const lines: AddressLayoutField[][] = [];
  const seen = new Set<AddressField>();
  for (const line of c.address.format.split('%n')) {
    const fields: AddressLayoutField[] = [];
    for (const m of line.matchAll(/%([A-Z])/g)) {
      const token = m[1] as string;
      for (const field of TOKEN_FIELDS[token] ?? []) {
        if (field === 'line2') {
          lines.push([{ field: 'line1', required: required.has('A'), labelKind: 'street' }]);
          lines.push([{ field: 'line2', required: false, labelKind: 'street2' }]);
          continue;
        }
        if (field === 'line1' || seen.has(field)) continue;
        seen.add(field);
        fields.push({ field, required: required.has(token), labelKind: labelKindOf(field, c.address) });
      }
    }
    if (fields.length) lines.push(fields);
  }
  return lines;
}

function labelKindOf(field: Exclude<AddressField, 'line1' | 'line2'>, a: ReturnType<typeof country>['address']): string {
  switch (field) {
    case 'district':
      return a.districtLabel;
    case 'city':
      return a.cityLabel;
    case 'region':
      return a.regionLabel;
    case 'postalCode':
      return a.postalCodeLabel;
    case 'sortingCode':
      return 'cedex';
  }
}

const clean = (v: string | null | undefined) => {
  const t = (v ?? '').replace(/\s+/g, ' ').trim();
  return t.length ? t : null;
};

export interface AddressCheck {
  readonly address: Address;
  /** Field → message key ("validation.required", "validation.postal_code", "validation.region"). */
  readonly errors: Partial<Record<AddressField, string>>;
}

/**
 * Normalizes an address for a country: trims, upper-cases the postal code, resolves the region to
 * the country's subdivision key (accepting the key, the local or the latin name, or the ISO code),
 * and checks the required fields and the postal-code pattern. With `partial`, missing required
 * fields are allowed (drafts, a clinic that has not filled its address yet).
 */
export function checkAddress(code: string, input: Partial<Address>, options: { partial?: boolean } = {}): AddressCheck {
  const c = country(code);
  const errors: Partial<Record<AddressField, string>> = {};
  const used = new Set(Array.from(c.address.format.matchAll(/%([A-Z])/g), (m) => m[1]));
  let postal = clean(input.postalCode);
  if (postal) postal = postal.toUpperCase();
  let region = clean(input.region);
  if (region && c.address.regions.length) {
    const needle = fold(region);
    const match = c.address.regions.find(([key, name, latin, iso]) => [key, name, latin, iso].some((v) => v && fold(v) === needle));
    if (match) region = match[0];
    else errors.region = 'validation.region';
  }
  if (postal && c.address.postalCodePattern) {
    const re = new RegExp(`^(?:${c.address.postalCodePattern})$`, 'i');
    if (!re.test(postal)) errors.postalCode = 'validation.postal_code';
    else if (code.toUpperCase() === 'BR') postal = postal.replace(/\D/g, '').replace(/^(\d{5})(\d{3})$/, '$1-$2');
  }
  const address: Address = {
    line1: clean(input.line1),
    line2: clean(input.line2),
    district: used.has('D') ? clean(input.district) : null,
    city: clean(input.city),
    region: used.has('S') ? region : null,
    postalCode: used.has('Z') ? postal : null,
    sortingCode: used.has('X') ? clean(input.sortingCode) : null,
  };
  if (!options.partial) {
    // Required tokens are always address tokens (A, D, C, S, Z, X) in the metadata.
    for (const token of c.address.required) {
      for (const field of TOKEN_FIELDS[token]!) {
        if (field === 'line2') continue;
        if (!address[field] && !errors[field]) errors[field] = 'validation.required';
      }
    }
  }
  return { address, errors };
}

function fold(v: string): string {
  return v.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9\u0080-￿]/g, '');
}

/** The region's display name (local) from its stored key. */
export function regionName(code: string, key: string | null): string | null {
  if (!key) return null;
  const r = getCountry(code)?.address.regions.find(([k]) => k === key);
  return r ? r[1] : key;
}

/**
 * The address as envelope lines, following the country's format (the name and organization
 * tokens are filled from `recipient` and `organization` when given).
 */
export function formatAddressLines(code: string, address: Partial<Address>, extra: { recipient?: string | null; organization?: string | null } = {}): string[] {
  const c = country(code);
  const upper = new Set(c.address.uppercase.split(''));
  const value = (token: string): string => {
    const v = (() => {
      switch (token) {
        case 'N':
          return extra.recipient ?? '';
        case 'O':
          return extra.organization ?? '';
        case 'A':
          return [address.line1, address.line2].filter(Boolean).join('\n');
        case 'D':
          return address.district ?? '';
        case 'C':
          return address.city ?? '';
        case 'S':
          return address.region ?? '';
        case 'Z':
          return address.postalCode ?? '';
        case 'X':
          return address.sortingCode ?? '';
        default:
          return '';
      }
    })();
    return upper.has(token) ? v.toUpperCase() : v;
  };
  const lines: string[] = [];
  for (const line of c.address.format.split('%n')) {
    // Separators next to an empty token are dropped ("São Paulo-SP" vs "São Paulo").
    const parts = line.split(/(%[A-Z])/).filter((p) => p !== '');
    let out = '';
    let pendingSep = '';
    for (const p of parts) {
      if (p.startsWith('%')) {
        const v = value(p.slice(1));
        if (v) {
          out += (out ? pendingSep : '') + v;
          pendingSep = '';
        }
      } else {
        pendingSep = p;
      }
    }
    for (const l of out.split('\n')) if (l.trim()) lines.push(l.trim());
  }
  return lines;
}

export const zAddressInput = () =>
  z.object({
    line1: z.string().max(200).nullable().optional(),
    line2: z.string().max(200).nullable().optional(),
    district: z.string().max(120).nullable().optional(),
    city: z.string().max(120).nullable().optional(),
    region: z.string().max(120).nullable().optional(),
    postalCode: z.string().max(20).nullable().optional(),
    sortingCode: z.string().max(20).nullable().optional(),
  });

export const zAddress = () =>
  z.object({
    line1: z.string().nullable(),
    line2: z.string().nullable(),
    district: z.string().nullable(),
    city: z.string().nullable(),
    region: z.string().nullable(),
    postalCode: z.string().nullable(),
    sortingCode: z.string().nullable(),
  });
