import { formatTaxId, normalizePhoneFor, normalizeTaxId, taxIdType, taxIdTypes } from '../../countries/index';
import { normalizeEmail } from '../../validators/index';

/**
 * Country-aware identity data for patients, built on the "countries" hand-off (Build 4):
 * individual tax IDs of every country (`<cc>.<key>`, e.g. "br.cpf", "pt.nif", "xx.tax_id"),
 * phones in E.164 read in the patient's country (libphonenumber), and identity documents that are
 * not tax IDs (passport and national identity numbers; RG and CNS in Brazil).
 */
interface DocumentRule {
  readonly normalize: (value: string) => string | null;
  readonly format: (normalized: string) => string;
}

const structural = (min: number, max: number): DocumentRule => ({
  normalize: (v) => {
    const n = v.normalize('NFKD').toUpperCase().replace(/[^A-Z0-9]/g, '');
    return n.length >= min && n.length <= max ? n : null;
  },
  format: (n) => n,
});

/** Identity documents that are not tax IDs (countries' tax-ID list excludes them on purpose). */
const IDENTITY_DOCUMENTS: Record<string, DocumentRule> = {
  passport: structural(5, 12),
  national_id: structural(4, 20),
  'br.rg': structural(5, 14),
  'br.cns': { normalize: (v) => (/^\d{15}$/.test(v.replace(/\D/g, '')) ? v.replace(/\D/g, '') : null), format: (n) => `${n.slice(0, 3)} ${n.slice(3, 7)} ${n.slice(7, 11)} ${n.slice(11)}` },
};

/** Legacy short names accepted on input. */
const ALIASES: Record<string, string> = { cpf: 'br.cpf', rg: 'br.rg', cns: 'br.cns' };

export const documentTypeOf = (type: string) => ALIASES[type] ?? type;

/** Document types a patient of this country can have: individual tax IDs, then identity documents. */
export function patientDocumentTypes(country: string): { id: string; abbreviation: string; taxId: boolean }[] {
  const cc = country.toLowerCase();
  return [
    ...taxIdTypes(country, 'individual').map((t) => ({ id: t.id, abbreviation: t.abbreviation, taxId: true })),
    ...Object.keys(IDENTITY_DOCUMENTS)
      .filter((k) => !k.includes('.') || k.startsWith(`${cc}.`))
      .map((k) => ({ id: k, abbreviation: k.includes('.') ? k.split('.')[1]!.toUpperCase() : k === 'passport' ? 'Passaporte' : 'ID', taxId: false })),
  ];
}

export type Check = { ok: true; normalized: string } | { ok: false };

export function normalizeDocument(country: string, type: string, value: string): Check {
  const id = documentTypeOf(type);
  const tax = taxIdType(id);
  if (tax) {
    if (tax.country !== country.toUpperCase() && !id.startsWith('xx.')) return { ok: false };
    const n = normalizeTaxId(id, value);
    return n ? { ok: true, normalized: n } : { ok: false };
  }
  const rule = IDENTITY_DOCUMENTS[id];
  if (!rule || (id.includes('.') && !id.startsWith(`${country.toLowerCase()}.`))) return { ok: false };
  const n = rule.normalize(value);
  return n ? { ok: true, normalized: n } : { ok: false };
}

export function formatDocument(type: string, normalized: string): string {
  const id = documentTypeOf(type);
  return taxIdType(id) ? formatTaxId(id, normalized) : (IDENTITY_DOCUMENTS[id]?.format(normalized) ?? normalized);
}

export function normalizeContact(country: string, kind: 'phone' | 'email', value: string): Check {
  const n = kind === 'email' ? normalizeEmail(value) : normalizePhoneFor(value, country);
  return n ? { ok: true, normalized: n } : { ok: false };
}
