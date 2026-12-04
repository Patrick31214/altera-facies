import { describe, expect, it } from 'vitest';
import { MAX_IMPORT_ROWS, batches, detectSeparator, leadBody, parseCsvRecords, parseLeadCsv } from './leadCsv';

describe('lead CSV import', () => {
  it('reads quoted fields, escaped quotes and line breaks inside quotes', () => {
    expect(parseCsvRecords('a,"b, c","d ""e"""\r\n"f\ng",h\n\n', ',')).toEqual([
      ['a', 'b, c', 'd "e"'],
      ['f\ng', 'h'],
    ]);
  });

  it('detects the semicolon of Brazilian spreadsheets', () => {
    expect(detectSeparator('Nome;E-mail;Telefone\nAna;a@x.com;11')).toBe(';');
    expect(detectSeparator('name,email\nAna,a@x.com')).toBe(',');
  });

  it('maps pt-BR, en and es headers and fills the default country', () => {
    const csv = '\uFEFFNome;E-mail;WhatsApp;Clínica;Profissão;País;Observação\nAna Lima;ana@x.com;+55 11 98888-7777;Clínica Sol;dentista;;vip\nJuan;juan@x.es;;;;es;\n';
    const r = parseLeadCsv(csv, 'BR');
    expect(r.error).toBeNull();
    expect(r.ignoredColumns).toEqual(['Observação']);
    expect(r.rows).toEqual([
      { line: 2, name: 'Ana Lima', email: 'ana@x.com', phone: '+55 11 98888-7777', clinicName: 'Clínica Sol', profession: 'dentista', countryCode: 'BR', problems: [] },
      { line: 3, name: 'Juan', email: 'juan@x.es', phone: null, clinicName: null, profession: null, countryCode: 'ES', problems: [] },
    ]);
    expect(leadBody(r.rows[1]!)).toEqual({ name: 'Juan', countryCode: 'ES', email: 'juan@x.es' });
  });

  it('flags what the browser can know is wrong, row by row', () => {
    const r = parseLeadCsv(`name,email,country\n,a@x.com,BR\nA,b@x.com,BR\n${'x'.repeat(121)},,BR\nBia,not-an-email,BRA\n`, 'BR');
    expect(r.rows.map((x) => x.problems)).toEqual([
      [{ field: 'name', code: 'required' }],
      [{ field: 'name', code: 'too_short' }],
      [{ field: 'name', code: 'too_long' }],
      [
        { field: 'email', code: 'email' },
        { field: 'countryCode', code: 'country' },
      ],
    ]);
    expect(r.rows.map((x) => x.line)).toEqual([2, 3, 4, 5]);
  });

  it('refuses files without rows, without a name column or with too many rows', () => {
    expect(parseLeadCsv('', 'BR').error).toBe('empty');
    expect(parseLeadCsv('name\n', 'BR').error).toBe('empty');
    expect(parseLeadCsv('email\na@x.com\n', 'BR').error).toBe('no_name_column');
    expect(parseLeadCsv(`name\n${'Ana\n'.repeat(MAX_IMPORT_ROWS + 1)}`, 'BR').error).toBe('too_many_rows');
  });

  it('splits rows in batches of the API size', () => {
    expect(batches([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(batches([], 2)).toEqual([]);
  });
});
