import { stdnum } from 'stdnum';
import { z } from 'zod';
import { formatCnpj, formatCpf, normalizeCnpj, normalizeCpf } from '../validators/index';
import { getCountry } from './catalog';

/**
 * Tax identifiers per country (law 17: they are identifiers, stored encrypted with a blind index).
 *
 * Brazil keeps the foundation's validators (CPF and the numeric and alphanumeric CNPJ). Every
 * other checksum comes from python-stdnum's JavaScript port (`stdnum`, MIT). Countries without a
 * published checksum accept the generic `tax_id` (format only), and say so (`checksum: false`).
 */
export type TaxIdEntity = 'company' | 'individual' | 'any';

export interface TaxIdType {
  /** Stable id stored with the value: "<country lower>.<key>", e.g. "br.cnpj", "pt.nif", "xx.tax_id". */
  readonly id: string;
  readonly country: string;
  /** Short local name ("CNPJ", "NIF", "RFC"). */
  readonly abbreviation: string;
  /** English name (UI catalogs carry the translations of the common ones). */
  readonly name: string;
  readonly entity: TaxIdEntity;
  readonly checksum: boolean;
}

type Spec = readonly [key: string, entity: TaxIdEntity, abbreviation: string];

/** Tax identifiers only: passports, bank codes, health and social-security numbers are excluded on purpose. */
const SPECS: Record<string, readonly Spec[]> = {
  AD: [['nrt', 'any', 'NRT']],
  AF: [['tin', 'any', 'TIN']],
  AI: [['tin', 'any', 'TIN']],
  AL: [['nipt', 'any', 'NIPT']],
  AM: [['tin', 'any', 'TIN']],
  AO: [['nif', 'any', 'NIF']],
  AR: [['cuit', 'any', 'CUIT']],
  AT: [['uid', 'company', 'UID'], ['tin', 'individual', 'TIN']],
  AU: [['abn', 'company', 'ABN'], ['acn', 'company', 'ACN'], ['tfn', 'individual', 'TFN']],
  AW: [['tin', 'any', 'TIN']],
  AZ: [['tin', 'any', 'VÖEN']],
  BA: [['jib', 'company', 'JIB'], ['vat', 'company', 'PDV']],
  BB: [['tin', 'any', 'TIN']],
  BE: [['vat', 'company', 'BTW'], ['nn', 'individual', 'NN']],
  BG: [['vat', 'company', 'ДДС'], ['egn', 'individual', 'ЕГН']],
  BH: [['vat', 'company', 'VAT']],
  BY: [['unp', 'any', 'УНП']],
  BZ: [['tin', 'any', 'TIN']],
  CA: [['bn', 'company', 'BN'], ['gst', 'company', 'GST/HST'], ['sin', 'individual', 'SIN']],
  CH: [['uid', 'company', 'UID'], ['vat', 'company', 'MWST']],
  CK: [['tin', 'any', 'TIN']],
  CL: [['rut', 'any', 'RUT']],
  CN: [['uscc', 'company', 'USCC'], ['ric', 'individual', '居民身份证']],
  CO: [['nit', 'any', 'NIT']],
  CR: [['cpj', 'company', 'CPJ'], ['cpf', 'individual', 'CPF']],
  CW: [['tin', 'any', 'CRIB']],
  CY: [['vat', 'company', 'ΦΠΑ']],
  CZ: [['dic', 'any', 'DIČ'], ['ico', 'company', 'IČO']],
  DE: [['vat', 'company', 'USt-IdNr.'], ['stnr', 'any', 'St.-Nr.'], ['idnr', 'individual', 'IdNr']],
  DK: [['cvr', 'company', 'CVR'], ['cpr', 'individual', 'CPR']],
  DO: [['rnc', 'company', 'RNC'], ['cedula', 'individual', 'Cédula']],
  DZ: [['nif', 'any', 'NIF']],
  EC: [['ruc', 'company', 'RUC'], ['ci', 'individual', 'CI']],
  EE: [['kmkr', 'company', 'KMKR'], ['registrikood', 'company', 'Registrikood'], ['ik', 'individual', 'Isikukood']],
  EG: [['tn', 'any', 'TN']],
  ES: [['nif', 'any', 'NIF'], ['cif', 'company', 'CIF'], ['dni', 'individual', 'DNI'], ['nie', 'individual', 'NIE']],
  FI: [['ytunnus', 'company', 'Y-tunnus'], ['alv', 'company', 'ALV'], ['hetu', 'individual', 'HETU']],
  FJ: [['tin', 'any', 'TIN']],
  FO: [['vn', 'any', 'V-tal']],
  FR: [['siren', 'company', 'SIREN'], ['siret', 'company', 'SIRET'], ['tva', 'company', 'TVA'], ['nif', 'individual', 'NIF']],
  GB: [['vat', 'company', 'VAT'], ['utr', 'any', 'UTR'], ['nino', 'individual', 'NINO']],
  GD: [['tin', 'any', 'TIN']],
  GE: [['tin', 'any', 'TIN']],
  GH: [['tin', 'any', 'TIN']],
  GN: [['nifp', 'any', 'NIFp']],
  GR: [['vat', 'any', 'ΑΦΜ']],
  GT: [['nit', 'any', 'NIT']],
  HR: [['oib', 'any', 'OIB']],
  HU: [['anum', 'company', 'ANUM']],
  ID: [['npwp', 'any', 'NPWP']],
  IE: [['vat', 'company', 'VAT'], ['pps', 'individual', 'PPS']],
  IL: [['hp', 'company', 'H.P.'], ['idnr', 'individual', 'Teudat Zehut']],
  IN: [['gstin', 'company', 'GSTIN'], ['pan', 'any', 'PAN']],
  IS: [['vsk', 'company', 'VSK'], ['kennitala', 'any', 'Kennitala']],
  IT: [['iva', 'company', 'P.IVA'], ['codicefiscale', 'individual', 'Codice fiscale']],
  JM: [['tin', 'any', 'TRN']],
  JP: [['cn', 'company', '法人番号']],
  KE: [['pin', 'any', 'KRA PIN']],
  KR: [['brn', 'company', '사업자등록번호']],
  LI: [['peid', 'any', 'PEID']],
  LT: [['pvm', 'company', 'PVM'], ['asmens', 'individual', 'Asmens kodas']],
  LU: [['tva', 'company', 'TVA']],
  LV: [['pvn', 'any', 'PVN']],
  MA: [['ice', 'company', 'ICE']],
  MC: [['tva', 'company', 'TVA']],
  MD: [['idno', 'company', 'IDNO']],
  ME: [['pib', 'any', 'PIB']],
  MK: [['edb', 'any', 'ЕДБ']],
  MT: [['vat', 'company', 'VAT']],
  MX: [['rfc', 'any', 'RFC']],
  MZ: [['nuit', 'any', 'NUIT']],
  NG: [['tin', 'any', 'TIN']],
  NL: [['btw', 'company', 'BTW'], ['bsn', 'individual', 'BSN']],
  NO: [['orgnr', 'company', 'Org.nr.'], ['mva', 'company', 'MVA'], ['fodselsnummer', 'individual', 'Fødselsnummer']],
  NZ: [['ird', 'any', 'IRD']],
  PE: [['ruc', 'any', 'RUC']],
  PH: [['tin', 'any', 'TIN']],
  PK: [['ntn', 'any', 'NTN']],
  PL: [['nip', 'any', 'NIP'], ['regon', 'company', 'REGON'], ['pesel', 'individual', 'PESEL']],
  PT: [['nif', 'any', 'NIF'], ['nipc', 'company', 'NIPC']],
  PY: [['ruc', 'any', 'RUC']],
  RO: [['cif', 'company', 'CIF'], ['cui', 'company', 'CUI'], ['cnp', 'individual', 'CNP']],
  RS: [['pib', 'any', 'PIB']],
  RU: [['inn', 'any', 'ИНН']],
  SC: [['tin', 'any', 'TIN']],
  SE: [['orgnr', 'company', 'Org.nr'], ['vat', 'company', 'Momsnr'], ['personnummer', 'individual', 'Personnummer']],
  SG: [['uen', 'company', 'UEN']],
  SI: [['ddv', 'any', 'DDV'], ['emso', 'individual', 'EMŠO']],
  SK: [['dph', 'company', 'IČ DPH'], ['rc', 'individual', 'RČ']],
  SM: [['coe', 'any', 'COE']],
  SV: [['nit', 'any', 'NIT']],
  TH: [['tin', 'any', 'TIN'], ['moa', 'company', 'MOA']],
  TN: [['mf', 'any', 'MF']],
  TR: [['vkn', 'company', 'VKN'], ['tckimlik', 'individual', 'T.C. Kimlik No']],
  TT: [['nid', 'any', 'BIR']],
  TW: [['ubn', 'company', '統一編號']],
  UA: [['edrpou', 'company', 'ЄДРПОУ'], ['rntrc', 'individual', 'РНОКПП']],
  US: [['ein', 'company', 'EIN'], ['ssn', 'individual', 'SSN/ITIN']],
  UY: [['rut', 'any', 'RUT']],
  VE: [['rif', 'any', 'RIF']],
  VN: [['mst', 'any', 'MST']],
  ZA: [['tin', 'any', 'TIN'], ['vat', 'company', 'VAT']],
};

interface Validator {
  readonly name: string;
  validate(value: string): { isValid: boolean; compact?: string };
  format(value: string): string;
}

const lib = stdnum as unknown as Record<string, Record<string, Validator>>;

/** The generic identifier of countries without a published checksum. */
export const GENERIC_TAX_ID = 'tax_id';

function typesFor(code: string): TaxIdType[] {
  const c = code.toUpperCase();
  if (c === 'BR') {
    return [
      { id: 'br.cnpj', country: 'BR', abbreviation: 'CNPJ', name: 'Brazilian Company Identifier', entity: 'company', checksum: true },
      { id: 'br.cpf', country: 'BR', abbreviation: 'CPF', name: 'Brazilian Individual Taxpayer Identifier', entity: 'individual', checksum: true },
    ];
  }
  const specs = SPECS[c] ?? [];
  const out: TaxIdType[] = [];
  for (const [key, entity, abbreviation] of specs) {
    // Every curated key exists in stdnum (a unit test checks each one).
    const v = lib[c]![key]!;
    out.push({ id: `${c.toLowerCase()}.${key}`, country: c, abbreviation, name: v.name, entity, checksum: true });
  }
  out.push({ id: `${c.toLowerCase()}.${GENERIC_TAX_ID}`, country: c, abbreviation: 'Tax ID', name: 'Tax identification number', entity: 'any', checksum: false });
  return out;
}

const CACHE = new Map<string, TaxIdType[]>();

/** Tax-ID types of a country (always at least the generic one), optionally for one kind of entity. */
export function taxIdTypes(countryCode: string, entity?: 'company' | 'individual'): TaxIdType[] {
  const c = countryCode.toUpperCase();
  let list = CACHE.get(c);
  if (!list) {
    list = getCountry(c) ? typesFor(c) : [];
    CACHE.set(c, list);
  }
  return entity ? list.filter((t) => t.entity === 'any' || t.entity === entity) : list;
}

export function taxIdType(id: string): TaxIdType | undefined {
  const [cc] = id.split('.');
  return cc ? taxIdTypes(cc).find((t) => t.id === id) : undefined;
}

/** The default tax-ID type for organizations (clinics are companies) of a country. */
export function defaultCompanyTaxIdType(countryCode: string): TaxIdType {
  return taxIdTypes(countryCode, 'company')[0] as TaxIdType;
}

const GENERIC_RE = /^[0-9A-Z][0-9A-Z./ -]{2,38}[0-9A-Z]$/;

/** Validates and normalizes (compact form) a tax ID of the given type; null when invalid. */
export function normalizeTaxId(typeId: string, value: string): string | null {
  const type = taxIdType(typeId);
  if (!type) return null;
  const input = value.trim().toUpperCase();
  if (!input) return null;
  if (type.id === 'br.cnpj') return normalizeCnpj(input);
  if (type.id === 'br.cpf') return normalizeCpf(input);
  if (!type.checksum) {
    if (!GENERIC_RE.test(input)) return null;
    return input.replace(/[\s./-]/g, '');
  }
  // Checksum types exist only for validators stdnum has (see typesFor).
  const v = lib[type.country]![type.id.slice(3)]!;
  try {
    const r = v.validate(input);
    return r.isValid ? (r.compact ?? input).toUpperCase() : null;
  } catch {
    return null;
  }
}

/** Human formatting of a normalized tax ID ("11.222.333/0001-81", "12-3456789"). */
export function formatTaxId(typeId: string, normalized: string): string {
  if (typeId === 'br.cnpj') return formatCnpj(normalized);
  if (typeId === 'br.cpf') return formatCpf(normalized);
  const type = taxIdType(typeId);
  if (!type?.checksum) return normalized;
  try {
    return lib[type.country]![type.id.slice(3)]!.format(normalized);
  } catch {
    return normalized;
  }
}

/** Input shape for a tax ID: `{ type, value }` (validated together with `assertTaxId`). */
export const zTaxIdInput = () => z.object({ type: z.string().regex(/^[a-z]{2}\.[a-z_0-9]+$/), value: z.string().trim().min(1).max(40) });

/**
 * Validates a `{type, value}` pair for a country and entity. Returns the normalized value or the
 * message key of the problem (validation.tax_id_type / validation.tax_id).
 */
export function checkTaxId(
  countryCode: string,
  input: { type: string; value: string },
  entity?: 'company' | 'individual',
): { ok: true; type: TaxIdType; value: string } | { ok: false; field: 'type' | 'value'; message: string } {
  const type = taxIdTypes(countryCode, entity).find((t) => t.id === input.type);
  if (!type) return { ok: false, field: 'type', message: 'validation.tax_id_type' };
  const value = normalizeTaxId(type.id, input.value);
  if (!value) return { ok: false, field: 'value', message: type.id === 'br.cnpj' ? 'validation.cnpj' : type.id === 'br.cpf' ? 'validation.cpf' : 'validation.tax_id' };
  return { ok: true, type, value };
}
