import { describe, expect, it } from 'vitest';
import {
  formatCep, formatCnpj, formatCpf, formatPhone, isValidCep, isValidCnpj, isValidCpf, isValidPhone,
  normalizeCnpj, normalizeEmail, normalizePhone, slugify, zCpf, zEmail, zPhone,
} from './index';

describe('CPF', () => {
  it('accepts valid numbers with or without punctuation', () => {
    expect(isValidCpf('529.982.247-25')).toBe(true);
    expect(isValidCpf('52998224725')).toBe(true);
    expect(formatCpf('52998224725')).toBe('529.982.247-25');
  });
  it('rejects wrong check digits, wrong lengths and repeated digits', () => {
    expect(isValidCpf('529.982.247-24')).toBe(false);
    expect(isValidCpf('529.982.247-15')).toBe(false);
    expect(isValidCpf('1234567890')).toBe(false);
    expect(isValidCpf('111.111.111-11')).toBe(false);
    expect(formatCpf('123')).toBe('123');
  });
  it('normalizes through Zod', () => {
    expect(zCpf().parse('529.982.247-25')).toBe('52998224725');
    expect(zCpf().safeParse('000.000.000-00').success).toBe(false);
  });
});

describe('CNPJ', () => {
  it('validates numeric CNPJs', () => {
    expect(isValidCnpj('11.222.333/0001-81')).toBe(true);
    expect(isValidCnpj('11.222.333/0001-80')).toBe(false);
    expect(isValidCnpj('00.000.000/0000-00')).toBe(false);
    expect(formatCnpj('11222333000181')).toBe('11.222.333/0001-81');
  });
  it('validates the alphanumeric format (Receita Federal example 12.ABC.345/01DE-35)', () => {
    expect(isValidCnpj('12.ABC.345/01DE-35')).toBe(true);
    expect(isValidCnpj('12ABC34501DE35')).toBe(true);
    expect(isValidCnpj('12.abc.345/01de-35')).toBe(true);
    expect(isValidCnpj('12.ABC.345/01DE-36')).toBe(false);
    expect(normalizeCnpj('12.abc.345/01de-35')).toBe('12ABC34501DE35');
    expect(isValidCnpj('12.ABC.345/01DE-3X')).toBe(false);
    expect(formatCnpj('x')).toBe('x');
  });
});

describe('phone', () => {
  it('normalizes Brazilian mobiles and landlines to E.164', () => {
    expect(normalizePhone('(11) 91234-5678')).toBe('+5511912345678');
    expect(normalizePhone('011 91234-5678')).toBe('+5511912345678');
    expect(normalizePhone('+55 21 3456-7890')).toBe('+552134567890');
    expect(normalizePhone('0055 21 3456 7890')).toBe('+552134567890');
    expect(formatPhone('+5511912345678')).toBe('(11) 91234-5678');
    expect(formatPhone('+351912345678')).toBe('+351912345678');
  });
  it('rejects invalid area codes and shapes', () => {
    expect(isValidPhone('(20) 91234-5678')).toBe(false); // DDD 20 does not exist
    expect(isValidPhone('(11) 81234-5678')).toBe(false); // 9 digits must start with 9
    expect(isValidPhone('(11) 7123-4567')).toBe(false); // landlines start with 2–5
    expect(isValidPhone('abc')).toBe(false);
  });
  it('accepts other countries in E.164', () => {
    expect(normalizePhone('+351 912 345 678')).toBe('+351912345678');
    expect(zPhone().parse('+1 415 555 0100')).toBe('+14155550100');
    expect(zPhone().safeParse('+0 12').success).toBe(false);
  });
});

describe('CEP and e-mail', () => {
  it('handles CEP', () => {
    expect(isValidCep('01310-100')).toBe(true);
    expect(isValidCep('00000-000')).toBe(false);
    expect(isValidCep('1310-100')).toBe(false);
    expect(formatCep('01310100')).toBe('01310-100');
    expect(formatCep('1')).toBe('1');
  });
  it('normalizes e-mails', () => {
    expect(normalizeEmail('  Dra.Marina@Clinica.COM.br ')).toBe('dra.marina@clinica.com.br');
    expect(normalizeEmail('no-at-sign')).toBeNull();
    expect(normalizeEmail('a@b')).toBeNull();
    expect(zEmail().safeParse('x@y.io').success).toBe(true);
  });
  it('slugifies names', () => {
    expect(slugify('Clínica Aurora — Centro')).toBe('clinica-aurora-centro');
    expect(slugify('  ---  ')).toBe('');
  });
});
