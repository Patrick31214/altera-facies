import { describe, expect, it } from 'vitest';
import { allocate, currencyExponent, formatMoney, isMoney, money, parseMoney, sumMoney } from '../money/index';
import {
  COUNTRY_CODES,
  CURRENCY_CODES,
  addressLayout,
  checkAddress,
  checkTaxId,
  countryName,
  defaultCountrySettings,
  defaultPlatformLocale,
  defaultTimeZone,
  examplePhone,
  formatAddressLines,
  formatPhoneFor,
  formatTaxId,
  getCountry,
  isCountryCode,
  isCountryTimeZone,
  isCurrencyCode,
  minorUnits,
  normalizePhoneFor,
  normalizeTaxId,
  phoneCountry,
  regionName,
  taxIdType,
  taxIdTypes,
  zCountryCode,
  zCurrency,
  zPhoneFor,
} from './index';
import { methodsOf, maxInstallmentsOf, providersFor } from '../payments/catalog';

const nbsp = (s: string) => s.replace(/[\u00a0\u202f]/g, ' ');

describe('country catalog', () => {
  it('holds every ISO 3166-1 country with a valid currency, time zone and calling code', () => {
    expect(COUNTRY_CODES).toHaveLength(249);
    for (const code of COUNTRY_CODES) {
      const c = getCountry(code)!;
      expect(isCurrencyCode(c.currency), `${code} currency ${c.currency}`).toBe(true);
      expect(c.timeZones.length, code).toBeGreaterThan(0);
      for (const tz of c.timeZones) expect(() => new Intl.DateTimeFormat('en', { timeZone: tz }), `${code} ${tz}`).not.toThrow();
      expect(c.address.format).toMatch(/%/);
      if (c.address.postalCodePattern) {
        const re = new RegExp(`^(?:${c.address.postalCodePattern})$`, 'i');
        for (const ex of c.address.postalCodeExamples) expect(re.test(ex), `${code} example ${ex}`).toBe(true);
      }
    }
    expect(isCountryCode('XK')).toBe(false);
    expect(isCountryCode('BR')).toBe(true);
  });

  it('describes Brazil with the foundation defaults', () => {
    const br = getCountry('br')!;
    expect(br).toMatchObject({ code: 'BR', currency: 'BRL', languages: ['pt-BR'], callingCodes: [55] });
    expect(defaultTimeZone('BR')).toBe('America/Sao_Paulo');
    expect(isCountryTimeZone('BR', 'America/Manaus')).toBe(true);
    expect(isCountryTimeZone('BR', 'Europe/Lisbon')).toBe(false);
    expect(br.address.regions.map((r) => r[0])).toContain('SP');
    expect(regionName('BR', 'SP')).toBe('São Paulo');
    expect(regionName('BR', null)).toBeNull();
    expect(countryName('BR', 'pt-BR')).toBe('Brasil');
    expect(countryName('DE', 'en')).toBe('Germany');
    expect(defaultPlatformLocale('PT')).toBe('pt-BR');
    expect(defaultPlatformLocale('MX')).toBe('es');
    expect(defaultPlatformLocale('JP')).toBe('en');
    expect(zCountryCode().parse(' pt ')).toBe('PT');
    expect(zCountryCode().safeParse('ZZ').success).toBe(false);
    expect(zCurrency().parse('eur')).toBe('EUR');
    expect(zCurrency().safeParse('XYZ').success).toBe(false);
  });

  it('defaults every country off for sale except Brazil, with the providers that operate there', () => {
    expect(defaultCountrySettings('BR')).toMatchObject({ saleEnabled: true, currency: 'BRL', defaultLocale: 'pt-BR', subscriptionProviders: ['asaas', 'stripe'] });
    expect(defaultCountrySettings('BR').paymentMethods).toEqual(expect.arrayContaining(['pix', 'boleto', 'card']));
    expect(defaultCountrySettings('PT')).toMatchObject({ saleEnabled: false, currency: 'EUR', subscriptionProviders: ['stripe'], defaultTimeZone: 'Europe/Lisbon' });
    expect(defaultCountrySettings('AR').clinicProviders).toEqual(['mercadopago']);
    expect(defaultCountrySettings('AQ').subscriptionProviders).toEqual([]);
    expect(providersFor('MX', 'clinic')).toEqual(['stripe', 'mercadopago']);
    expect(methodsOf('asaas', 'PT')).toEqual([]);
    expect(methodsOf('stripe', 'DE')).toEqual(['card']);
    expect(maxInstallmentsOf('pagarme', 'BR')).toBe(12);
    expect(maxInstallmentsOf('pagarme', 'US')).toBe(1);
  });
});

describe('money in every ISO 4217 currency', () => {
  it('uses the ISO 4217 exponent', () => {
    expect(CURRENCY_CODES.length).toBeGreaterThan(150);
    expect(minorUnits('BRL')).toBe(2);
    expect(minorUnits('JPY')).toBe(0);
    expect(minorUnits('KWD')).toBe(3);
    expect(minorUnits('IQD')).toBe(3);
    expect(currencyExponent('CLP')).toBe(0);
    expect(() => minorUnits('XXX1')).toThrow();
    expect(() => money(1, 'NOPE' as never)).toThrow(/currency/);
  });
  it('formats and parses minor units without floating point', () => {
    expect(nbsp(formatMoney(123_456, 'BRL', 'pt-BR'))).toBe('R$ 1.234,56');
    expect(formatMoney(123_456, 'JPY', 'ja')).toMatch(/123,456/);
    expect(nbsp(formatMoney(1_234_567, 'KWD', 'en'))).toBe('KWD 1,234.567');
    expect(nbsp(formatMoney(-5, 'EUR', 'pt-PT'))).toBe('-0,05 €');
    expect(formatMoney(150_000, 'CLP', 'es-CL')).toMatch(/150\.000/);
    expect(parseMoney('1.234,567', 'KWD')).toBe(1_234_567);
    expect(parseMoney('¥ 1,500', 'JPY')).toBe(1_500);
    expect(parseMoney('12,5', 'KWD')).toBe(12_500);
    expect(parseMoney('9.99', 'USD')).toBe(999);
  });
  it('sums, allocates exactly and recognizes Money values', () => {
    expect(sumMoney('USD', [money(150, 'USD'), money(250, 'USD')])).toEqual({ amountCents: 400, currency: 'USD' });
    expect(sumMoney('USD', [])).toEqual({ amountCents: 0, currency: 'USD' });
    expect(allocate(1_000, [1, 1, 1])).toEqual([334, 333, 333]);
    expect(allocate(-100, [3, 1])).toEqual([-75, -25]);
    expect(allocate(10_001, [9_000, 1_000]).reduce((a, b) => a + b, 0)).toBe(10_001);
    expect(() => allocate(100, [])).toThrow();
    expect(() => allocate(100, [0, 0])).toThrow();
    expect(isMoney({ amountCents: 5, currency: 'BRL' })).toBe(true);
    expect(isMoney({ amountCents: 5.5, currency: 'BRL' })).toBe(false);
    expect(isMoney({ amountCents: 5, currency: 'ZZZ' })).toBe(false);
    expect(isMoney(null)).toBe(false);
  });
});

describe('tax identifiers', () => {
  it('keeps the Brazilian validators (CPF, numeric and alphanumeric CNPJ)', () => {
    expect(taxIdTypes('BR').map((t) => t.id)).toEqual(['br.cnpj', 'br.cpf']);
    expect(normalizeTaxId('br.cnpj', '11.222.333/0001-81')).toBe('11222333000181');
    expect(normalizeTaxId('br.cnpj', '12.ABC.345/01DE-35')).toBe('12ABC34501DE35');
    expect(normalizeTaxId('br.cpf', '529.982.247-25')).toBe('52998224725');
    expect(normalizeTaxId('br.cpf', '111.111.111-11')).toBeNull();
    expect(formatTaxId('br.cnpj', '11222333000181')).toBe('11.222.333/0001-81');
    expect(formatTaxId('br.cpf', '52998224725')).toBe('529.982.247-25');
  });
  it('validates checksums of other countries and offers a generic type everywhere', () => {
    expect(normalizeTaxId('pt.nif', '123456789')).toBe('123456789');
    expect(normalizeTaxId('pt.nif', '123456788')).toBeNull();
    expect(normalizeTaxId('us.ein', '12-3456789')).toBe('123456789');
    expect(formatTaxId('us.ein', '123456789')).toBe('12-3456789');
    expect(normalizeTaxId('mx.rfc', 'GODE561231GR8')).toBe('GODE561231GR8');
    expect(normalizeTaxId('nope.x', '1')).toBeNull();
    expect(normalizeTaxId('pt.nif', '   ')).toBeNull();
    expect(taxIdTypes('AQ').map((t) => t.id)).toEqual(['aq.tax_id']);
    expect(normalizeTaxId('aq.tax_id', 'ab-12.34')).toBe('AB1234');
    expect(normalizeTaxId('aq.tax_id', '#')).toBeNull();
    expect(formatTaxId('aq.tax_id', 'AB1234')).toBe('AB1234');
    expect(taxIdType('de.vat')?.entity).toBe('company');
    expect(taxIdTypes('US', 'company').map((t) => t.id)).toEqual(['us.ein', 'us.tax_id']);
    expect(taxIdTypes('ZZ')).toEqual([]);
  });
  it('checks a {type, value} pair for a country and entity', () => {
    expect(checkTaxId('BR', { type: 'br.cnpj', value: '11.222.333/0001-81' }, 'company')).toMatchObject({ ok: true, value: '11222333000181' });
    expect(checkTaxId('BR', { type: 'br.cpf', value: '52998224725' }, 'company')).toEqual({ ok: false, field: 'type', message: 'validation.tax_id_type' });
    expect(checkTaxId('BR', { type: 'br.cnpj', value: '1' })).toEqual({ ok: false, field: 'value', message: 'validation.cnpj' });
    expect(checkTaxId('BR', { type: 'br.cpf', value: '1' })).toEqual({ ok: false, field: 'value', message: 'validation.cpf' });
    expect(checkTaxId('PT', { type: 'pt.nif', value: '1' })).toEqual({ ok: false, field: 'value', message: 'validation.tax_id' });
    expect(checkTaxId('PT', { type: 'br.cnpj', value: '11222333000181' })).toMatchObject({ ok: false, field: 'type' });
  });
});

describe('phones (E.164)', () => {
  it('reads national numbers in the context country and international numbers anywhere', () => {
    expect(normalizePhoneFor('(11) 91234-5678')).toBe('+5511912345678');
    expect(normalizePhoneFor('+55 11 91234-5678', 'PT')).toBe('+5511912345678');
    expect(normalizePhoneFor('912 345 678', 'PT')).toBe('+351912345678');
    expect(normalizePhoneFor('00351 912 345 678', 'BR')).toBe('+351912345678');
    expect(normalizePhoneFor('(201) 555-0123', 'US')).toBe('+12015550123');
    expect(normalizePhoneFor('123', 'US')).toBeNull();
    expect(normalizePhoneFor('', 'US')).toBeNull();
    expect(normalizePhoneFor('912345678', 'ZZ')).toBeNull();
    expect(zPhoneFor('PT').parse('912345678')).toBe('+351912345678');
    expect(zPhoneFor('PT').safeParse('1').success).toBe(false);
  });
  it('formats nationally at home and internationally abroad', () => {
    expect(formatPhoneFor('+5511912345678', 'BR')).toBe('(11) 91234-5678');
    expect(formatPhoneFor('+5511912345678', 'PT')).toBe('+55 (11) 91234-5678');
    expect(formatPhoneFor('+351912345678', 'PT')).toBe('912 345 678');
    expect(formatPhoneFor('+351912345678', 'BR')).toBe('+351 912 345 678');
    expect(formatPhoneFor('nonsense', 'BR')).toBe('nonsense');
    expect(phoneCountry('+351912345678')).toBe('PT');
    expect(phoneCountry('+5511912345678')).toBe('BR');
    expect(phoneCountry('+999')).toBeNull();
    expect(examplePhone('BR')).toBe('(11) 91234-5678');
    expect(examplePhone('PT')).toMatch(/^9\d{2} \d{3} \d{3}$/);
    expect(examplePhone('AQ')).toBeNull();
  });
});

describe('addresses', () => {
  it('lays out the form in the country’s order with its labels', () => {
    const br = addressLayout('BR');
    expect(br.flat().map((f) => f.field)).toEqual(['line1', 'line2', 'district', 'city', 'region', 'postalCode']);
    expect(br.flat().find((f) => f.field === 'region')).toMatchObject({ required: true, labelKind: 'state' });
    expect(addressLayout('US').flat().find((f) => f.field === 'postalCode')?.labelKind).toBe('zip');
    expect(addressLayout('GP').flat().map((f) => f.field)).toContain('sortingCode');
    // Côte d’Ivoire repeats the sorting code in its format: the form shows it once.
    expect(addressLayout('CI').flat().filter((f) => f.field === 'sortingCode')).toHaveLength(1);
  });
  it('normalizes and validates (region names, postal codes, required fields)', () => {
    const ok = checkAddress('BR', { line1: ' Av. Paulista,  1000 ', district: 'Bela Vista', city: 'São Paulo', region: 'são paulo', postalCode: '01310100' });
    expect(ok.errors).toEqual({});
    expect(ok.address).toMatchObject({ line1: 'Av. Paulista, 1000', region: 'SP', postalCode: '01310-100' });
    const bad = checkAddress('BR', { city: 'São Paulo', region: 'Narnia', postalCode: '123' });
    expect(bad.errors).toEqual({ region: 'validation.region', postalCode: 'validation.postal_code', line1: 'validation.required' });
    expect(checkAddress('BR', { city: 'Recife' }, { partial: true }).errors).toEqual({});
    const pt = checkAddress('PT', { line1: 'Rua Augusta 10', city: 'Lisboa', postalCode: '1100-053', region: 'ignored', district: 'ignored' });
    expect(pt.errors).toEqual({});
    expect(pt.address).toMatchObject({ region: null, district: null, postalCode: '1100-053' });
    expect(checkAddress('AQ', { line1: 'McMurdo Station', city: 'Ross Island' }).errors).toEqual({});
  });
  it('formats envelope lines in the country’s format', () => {
    expect(formatAddressLines('BR', { line1: 'Av. Paulista, 1000', line2: 'Sala 2', district: 'Bela Vista', city: 'São Paulo', region: 'SP', postalCode: '01310-100' }, { organization: 'Clínica Aurora' })).toEqual([
      'Clínica Aurora',
      'Av. Paulista, 1000',
      'Sala 2',
      'Bela Vista',
      'SÃO PAULO-SP',
      '01310-100',
    ]);
    expect(formatAddressLines('BR', { city: 'Recife' })).toEqual(['RECIFE']);
    expect(formatAddressLines('US', { line1: '1 Main St', city: 'Springfield', region: 'IL', postalCode: '62701' }, { recipient: 'Ana' })).toEqual(['Ana', '1 Main St', 'SPRINGFIELD, IL 62701']);
  });
});
