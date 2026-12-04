/**
 * Lead import from a spreadsheet export (CSV): RFC 4180 quoting, comma or semicolon separated
 * (spreadsheets in Brazil and most of Europe save with ";"), a header row naming the columns in
 * pt-BR, en or es. Rows are checked here for what the browser can know (name, e-mail shape,
 * country code); the server's dry run checks the rest exactly as the import will.
 */
export type LeadField = 'name' | 'email' | 'phone' | 'clinicName' | 'profession' | 'countryCode';

export interface CsvLead {
  /** 1-based line of the file the row came from (the header is line 1). */
  readonly line: number;
  readonly name: string;
  readonly email: string | null;
  readonly phone: string | null;
  readonly clinicName: string | null;
  readonly profession: string | null;
  readonly countryCode: string;
  /** What is wrong with the row before it reaches the server (empty when it can be sent). */
  readonly problems: readonly { field: LeadField; code: 'required' | 'too_short' | 'too_long' | 'email' | 'country' }[];
}

export interface ParsedCsv {
  readonly rows: readonly CsvLead[];
  /** Header columns that were not recognised (ignored). */
  readonly ignoredColumns: readonly string[];
  /** Set when the file cannot be read as a lead list at all. */
  readonly error: 'empty' | 'no_name_column' | 'too_many_rows' | null;
}

export const MAX_IMPORT_ROWS = 2_000;

const strip = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

const ALIASES: Record<string, LeadField> = {
  name: 'name',
  nome: 'name',
  nombre: 'name',
  fullname: 'name',
  nomecompleto: 'name',
  nombrecompleto: 'name',
  contato: 'name',
  contacto: 'name',
  email: 'email',
  mail: 'email',
  correo: 'email',
  correoelectronico: 'email',
  phone: 'phone',
  telefone: 'phone',
  telefono: 'phone',
  celular: 'phone',
  whatsapp: 'phone',
  mobile: 'phone',
  clinic: 'clinicName',
  clinica: 'clinicName',
  clinicname: 'clinicName',
  nomedaclinica: 'clinicName',
  nombredelaclinica: 'clinicName',
  empresa: 'clinicName',
  company: 'clinicName',
  profession: 'profession',
  profissao: 'profession',
  profesion: 'profession',
  especialidade: 'profession',
  especialidad: 'profession',
  country: 'countryCode',
  countrycode: 'countryCode',
  pais: 'countryCode',
  codigodopais: 'countryCode',
};

/** Splits CSV text into records, honouring quotes (with "" escapes and line breaks inside quotes). */
export function parseCsvRecords(text: string, separator: ',' | ';'): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
      continue;
    }
    if (c === '"' && field === '') quoted = true;
    else if (c === separator) {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      out.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    out.push(row);
  }
  return out.filter((r) => r.some((f) => f.trim() !== ''));
}

/** The separator the header line uses (the one that appears more often outside quotes). */
export function detectSeparator(text: string): ',' | ';' {
  const first = text.split(/\r?\n/, 1)[0] ?? '';
  const count = (ch: string) => first.split('').filter((c) => c === ch).length;
  return count(';') > count(',') ? ';' : ',';
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Reads a CSV export into leads, with the problems of each row; `defaultCountry` fills a missing country column. */
export function parseLeadCsv(text: string, defaultCountry: string): ParsedCsv {
  const clean = text.replace(/^\uFEFF/, '');
  const records = parseCsvRecords(clean, detectSeparator(clean));
  if (records.length < 2) return { rows: [], ignoredColumns: [], error: 'empty' };
  if (records.length - 1 > MAX_IMPORT_ROWS) return { rows: [], ignoredColumns: [], error: 'too_many_rows' };
  const header = records[0]!;
  const columns = header.map((h) => ALIASES[strip(h)] ?? null);
  if (!columns.includes('name')) return { rows: [], ignoredColumns: [], error: 'no_name_column' };
  const ignoredColumns = header.filter((h, i) => columns[i] === null && h.trim() !== '').map((h) => h.trim());
  const rows = records.slice(1).map((r, i): CsvLead => {
    const get = (f: LeadField) => {
      const at = columns.indexOf(f);
      const v = at >= 0 ? (r[at] ?? '').trim() : '';
      return v === '' ? null : v;
    };
    const name = get('name') ?? '';
    const email = get('email');
    const country = (get('countryCode') ?? defaultCountry).toUpperCase();
    const problems: CsvLead['problems'][number][] = [];
    if (!name) problems.push({ field: 'name', code: 'required' });
    else if (name.length < 2) problems.push({ field: 'name', code: 'too_short' });
    else if (name.length > 120) problems.push({ field: 'name', code: 'too_long' });
    if (email && (email.length > 254 || !EMAIL.test(email))) problems.push({ field: 'email', code: 'email' });
    if (!/^[A-Z]{2}$/.test(country)) problems.push({ field: 'countryCode', code: 'country' });
    const clinicName = get('clinicName');
    const profession = get('profession');
    if (clinicName && clinicName.length > 200) problems.push({ field: 'clinicName', code: 'too_long' });
    if (profession && profession.length > 80) problems.push({ field: 'profession', code: 'too_long' });
    const phone = get('phone');
    if (phone && phone.length > 40) problems.push({ field: 'phone', code: 'too_long' });
    return { line: i + 2, name, email, phone, clinicName, profession, countryCode: country, problems };
  });
  return { rows, ignoredColumns, error: null };
}

/** The request body of one row (only the fields it has). */
export function leadBody(r: CsvLead) {
  return {
    name: r.name,
    countryCode: r.countryCode,
    ...(r.email ? { email: r.email } : {}),
    ...(r.phone ? { phone: r.phone } : {}),
    ...(r.clinicName ? { clinicName: r.clinicName } : {}),
    ...(r.profession ? { profession: r.profession } : {}),
  };
}

/** Rows in batches the API accepts (500 per request). */
export function batches<T>(rows: readonly T[], size = 500): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}
