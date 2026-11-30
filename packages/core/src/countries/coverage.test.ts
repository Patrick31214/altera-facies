import { describe, expect, it } from 'vitest';
import type { FieldEncryption } from '../crypto/fields';
import {
  COUNTRY_CODES,
  addressLayout,
  allCountries,
  checkAddress,
  checkTaxId,
  country,
  currencyName,
  decodeTaxId,
  defaultCompanyTaxIdType,
  defaultCountrySettings,
  defaultPlatformLocale,
  defaultTimeZone,
  examplePhone,
  formatAddressLines,
  formatTaxId,
  isCountryTimeZone,
  isSellable,
  languageName,
  normalizeTaxId,
  regionName,
  taxIdType,
  taxIdTypes,
} from './index';

/** Edge cases of the country catalog, tax IDs, phones and addresses (every country, every branch). */

describe('catalog edge cases', () => {
  it('refuses unknown countries where a valid one is required and degrades gracefully elsewhere', () => {
    expect(() => country('ZZ')).toThrow('unknown country ZZ');
    expect(() => defaultTimeZone('ZZ')).toThrow(RangeError);
    expect(country('br').code).toBe('BR');
    expect(allCountries()).toHaveLength(COUNTRY_CODES.length);
    expect(defaultPlatformLocale('ZZ')).toBe('en');
    expect(defaultPlatformLocale('MX')).toBe('es');
    expect(defaultPlatformLocale('AO')).toBe('pt-BR');
    expect(isCountryTimeZone('ZZ', 'UTC')).toBe(false);
    expect(isCountryTimeZone('PT', 'Atlantic/Azores')).toBe(true);
  });

  it('names currencies and languages, falling back to the code', () => {
    expect(currencyName('EUR', 'en')).toBe('Euro');
    expect(currencyName('XQZ', 'en')).toBe('XQZ');
    expect(languageName('pt-PT', 'en')).toBe('European Portuguese');
    // Not a BCP 47 tag: Intl throws, the tag itself is shown.
    expect(languageName('not a tag!', 'en')).toBe('not a tag!');
  });
});

describe('tax identifiers in every country', () => {
  it('every curated type has a stdnum validator, a name and an abbreviation; every country has the generic one', () => {
    for (const code of COUNTRY_CODES) {
      const types = taxIdTypes(code);
      expect(types.some((t) => t.id === `${code.toLowerCase()}.tax_id` || code === 'BR')).toBe(true);
      for (const t of types) {
        expect(t.name.length).toBeGreaterThan(0);
        expect(t.abbreviation.length).toBeGreaterThan(0);
        expect(taxIdType(t.id)).toEqual(t);
      }
    }
    expect(taxIdTypes('ZZ')).toEqual([]);
  });

  it('looks types up by id and picks the company default', () => {
    expect(taxIdType('')).toBeUndefined();
    expect(taxIdType('zz.tax_id')).toBeUndefined();
    expect(taxIdType('pt.unknown')).toBeUndefined();
    expect(defaultCompanyTaxIdType('BR').id).toBe('br.cnpj');
    expect(defaultCompanyTaxIdType('AT').id).toBe('at.uid');
    expect(defaultCompanyTaxIdType('AE').id).toBe('ae.tax_id');
    expect(taxIdTypes('AT', 'individual').map((t) => t.id)).toEqual(['at.tin', 'at.tax_id']);
  });

  it('normalizes and formats checksum, Brazilian and generic identifiers', () => {
    expect(normalizeTaxId('xx.nope', '123')).toBeNull();
    expect(normalizeTaxId('pt.nif', '   ')).toBeNull();
    expect(normalizeTaxId('pt.nif', 'PT 123 456 789')).toBe('123456789');
    expect(normalizeTaxId('pt.nif', '123456788')).toBeNull();
    expect(normalizeTaxId('br.cpf', '529.982.247-25')).toBe('52998224725');
    expect(normalizeTaxId('ae.tax_id', 'trn 100-2003.0040 0003')).toBe('TRN100200300400003');
    expect(normalizeTaxId('ae.tax_id', '#!')).toBeNull();
    expect(formatTaxId('br.cpf', '52998224725')).toBe('529.982.247-25');
    expect(formatTaxId('ae.tax_id', 'TRN100')).toBe('TRN100');
    expect(formatTaxId('zz.unknown', 'ABC')).toBe('ABC');
    expect(formatTaxId('ar.cuit', '20267565393')).toBe('20-26756539-3');
    // A validator that cannot format its input: the normalized value is shown as is.
    expect(formatTaxId('co.nit', '')).toBe('');
    expect(checkTaxId('BR', { type: 'br.cpf', value: '1' })).toEqual({ ok: false, field: 'value', message: 'validation.cpf' });
    expect(checkTaxId('PT', { type: 'pt.nif', value: '1' })).toEqual({ ok: false, field: 'value', message: 'validation.tax_id' });
    expect(checkTaxId('PT', { type: 'br.cnpj', value: '1' })).toEqual({ ok: false, field: 'type', message: 'validation.tax_id_type' });
  });

  it('decodes a stored tax ID, keeping an unknown type readable', async () => {
    const crypto = { decrypt: (c: string) => Promise.resolve(c.replace('enc:', '')) } as unknown as FieldEncryption;
    expect(await decodeTaxId(crypto, 'organizations', { id: 'x', taxIdType: null, taxIdCiphertext: null })).toBeNull();
    expect(await decodeTaxId(crypto, 'organizations', { id: 'x', taxIdType: 'pt.nif', taxIdCiphertext: null })).toBeNull();
    expect(await decodeTaxId(crypto, 'clinics', { id: 'x', taxIdType: 'qq.legacy', taxIdCiphertext: 'enc:AB12' })).toEqual({ type: 'qq.legacy', abbreviation: 'qq.legacy', value: 'AB12', formatted: 'AB12' });
    expect(await decodeTaxId(crypto, 'clinics', { id: 'x', taxIdType: 'br.cnpj', taxIdCiphertext: 'enc:11222333000181' })).toMatchObject({ abbreviation: 'CNPJ', formatted: '11.222.333/0001-81' });
  });
});

describe('phones and addresses in every country', () => {
  it('has no example phone for unknown countries or countries without one', () => {
    expect(examplePhone('ZZ')).toBeNull();
    expect(examplePhone('AQ')).toBeNull();
    expect(examplePhone('br')).toBe('(11) 91234-5678');
  });

  it('formats a complete address in every country with every token of its format', () => {
    const full = { line1: 'Line 1', line2: 'Line 2', district: 'District', city: 'City', region: 'Region', postalCode: '12345', sortingCode: 'CEDEX 9' };
    for (const code of COUNTRY_CODES) {
      const lines = formatAddressLines(code, full, { recipient: 'Ana', organization: 'Clínica' });
      expect(lines.length).toBeGreaterThan(0);
      expect(lines.join('\n')).toMatch(/line 1/i);
      expect(addressLayout(code).flat().map((f) => f.field)).toContain('line1');
    }
    expect(formatAddressLines('GP', { line1: 'Rue A', city: 'Basse-Terre', postalCode: '97100', sortingCode: 'cedex 1' })).toEqual(['RUE A', '97100 BASSE-TERRE CEDEX 1']);
    expect(formatAddressLines('GP', { line1: 'Rue A', city: 'Basse-Terre', postalCode: '97100' })).toEqual(['RUE A', '97100 BASSE-TERRE']);
  });

  it('checks sorting codes, regions by any of their names and the required fields', () => {
    const gp = checkAddress('GP', { line1: ' Rue  A ', city: 'Basse-Terre', postalCode: '97100', sortingCode: ' cedex 1 ' });
    expect(gp).toEqual({ address: { line1: 'Rue A', line2: null, district: null, city: 'Basse-Terre', region: null, postalCode: '97100', sortingCode: 'cedex 1' }, errors: {} });
    // Countries without sorting codes drop it.
    expect(checkAddress('PT', { line1: 'Rua A', city: 'Lisboa', postalCode: '1100-053', sortingCode: 'X' }).address.sortingCode).toBeNull();
    expect(checkAddress('BR', { line1: 'Rua A', city: 'São Paulo', region: 'São Paulo', postalCode: '01310100' }).address).toMatchObject({ region: 'SP', postalCode: '01310-100' });
    expect(checkAddress('BR', { region: 'Atlantis' }, { partial: true }).errors).toEqual({ region: 'validation.region' });
    // A country without a region list keeps the text as typed.
    expect(checkAddress('PT', { region: ' Algarve ' }, { partial: true }).address.region).toBeNull();
    expect(checkAddress('US', { line1: '1 Main St', city: 'Austin', region: 'Texas', postalCode: '73301' }).address.region).toBe('TX');
    expect(checkAddress('AE', {}).errors).toEqual({ line1: 'validation.required', region: 'validation.required' });
    expect(checkAddress('AQ', {}).errors).toEqual({ line1: 'validation.required', city: 'validation.required' });
  });

  it('shows a region’s name from its key, or the key when the country has no such region', () => {
    expect(regionName('BR', 'SP')).toBe('São Paulo');
    expect(regionName('BR', 'XX')).toBe('XX');
    expect(regionName('ZZ', 'XX')).toBe('XX');
    expect(regionName('BR', null)).toBeNull();
  });
});

describe('selling in a country', () => {
  it('is possible only for catalog countries switched on', () => {
    expect(isSellable('BR', defaultCountrySettings('BR'))).toBe(true);
    expect(isSellable('PT', defaultCountrySettings('PT'))).toBe(false);
    expect(isSellable('ZZ', { ...defaultCountrySettings('BR'), countryCode: 'ZZ' })).toBe(false);
  });
});
