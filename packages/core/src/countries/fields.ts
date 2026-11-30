import { z } from 'zod';
import { AppError } from '../errors';
import { aadFor, type FieldEncryption } from '../crypto/fields';
import { checkAddress, zAddress, zAddressInput, type Address } from './address';
import { checkTaxId, formatTaxId, taxIdType, zTaxIdInput } from './tax-ids';

/**
 * Tax-ID and address columns of organizations and clinics (migration 0100).
 *
 * The tax-ID columns were the foundation's CNPJ columns: their ciphertexts stay bound to the AAD
 * label "cnpj" so existing values decrypt without re-encryption. The label is only a binding; the
 * value's type is `tax_id_type`.
 */
export const TAX_ID_AAD_COLUMN = 'cnpj';

export type TaxIdTable = 'organizations' | 'clinics';

export interface TaxIdColumns {
  taxIdType: string | null;
  taxIdCiphertext: string | null;
  taxIdBidx: Buffer | null;
}

/** Blind index of a normalized tax ID (CNPJ and CPF keep the foundation's index kinds). */
export function taxIdBlindIndex(crypto: FieldEncryption, typeId: string, normalized: string): Buffer {
  if (typeId === 'br.cnpj') return crypto.blindIndex('cnpj', normalized);
  if (typeId === 'br.cpf') return crypto.blindIndex('cpf', normalized);
  return crypto.blindIndex('tax_id', `${typeId}:${normalized}`);
}

/**
 * Validates a tax ID for the country and returns the encrypted columns. `null` clears it.
 * Throws validation_failed with the field path given.
 */
export function encodeTaxId(
  crypto: FieldEncryption,
  table: TaxIdTable,
  rowId: string,
  countryCode: string,
  input: { type: string; value: string } | null,
  field = 'taxId',
): TaxIdColumns {
  if (!input) return { taxIdType: null, taxIdCiphertext: null, taxIdBidx: null };
  const r = checkTaxId(countryCode, input, 'company');
  // The legacy CNPJ shorthand reports its error on the field itself.
  if (!r.ok) throw new AppError('validation_failed', { details: { fields: { [field === 'cnpj' ? field : `${field}.${r.field}`]: r.message } } });
  return {
    taxIdType: r.type.id,
    taxIdCiphertext: crypto.encrypt(r.value, aadFor(table, TAX_ID_AAD_COLUMN, rowId)),
    taxIdBidx: taxIdBlindIndex(crypto, r.type.id, r.value),
  };
}

export const zTaxIdOut = z.object({
  type: z.string(),
  abbreviation: z.string(),
  value: z.string(),
  formatted: z.string(),
});

export async function decodeTaxId(
  crypto: FieldEncryption,
  table: TaxIdTable,
  row: { id: string; taxIdType: string | null; taxIdCiphertext: string | null },
): Promise<z.input<typeof zTaxIdOut> | null> {
  if (!row.taxIdType || !row.taxIdCiphertext) return null;
  const value = await crypto.decrypt(row.taxIdCiphertext, aadFor(table, TAX_ID_AAD_COLUMN, row.id));
  const type = taxIdType(row.taxIdType);
  return { type: row.taxIdType, abbreviation: type?.abbreviation ?? row.taxIdType, value, formatted: formatTaxId(row.taxIdType, value) };
}

export interface AddressColumns {
  addressLine1: string | null;
  addressLine2: string | null;
  district: string | null;
  city: string | null;
  region: string | null;
  postalCode: string | null;
  sortingCode: string | null;
}

export function addressOf(row: AddressColumns): Address {
  return {
    line1: row.addressLine1,
    line2: row.addressLine2,
    district: row.district,
    city: row.city,
    region: row.region,
    postalCode: row.postalCode,
    sortingCode: row.sortingCode,
  };
}

/**
 * Validates an address for the country (partial: every field optional, but what is given must be
 * valid) and returns the columns. Throws validation_failed with `address.<field>` paths.
 */
export function encodeAddress(countryCode: string, input: Partial<Address>, options: { partial?: boolean; field?: string } = {}): AddressColumns {
  const { address, errors } = checkAddress(countryCode, input, { partial: options.partial ?? true });
  const keys = Object.keys(errors);
  if (keys.length) {
    const prefix = options.field ?? 'address';
    throw new AppError('validation_failed', { details: { fields: Object.fromEntries(keys.map((k) => [`${prefix}.${k}`, errors[k as keyof typeof errors] as string])) } });
  }
  return {
    addressLine1: address.line1,
    addressLine2: address.line2,
    district: address.district,
    city: address.city,
    region: address.region,
    postalCode: address.postalCode,
    sortingCode: address.sortingCode,
  };
}

export { zAddress, zAddressInput, zTaxIdInput };
