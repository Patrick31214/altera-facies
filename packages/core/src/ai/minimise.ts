import { createHmac } from 'node:crypto';

/**
 * Health data minimisation for prompts (law 17). Tool outputs are reduced before they reach
 * the model: direct identifiers and contact data are removed, identifier patterns in free text
 * are masked, and patient names are replaced by stable pseudonyms ("Paciente·7F3A") that are
 * put back only in what the signed-in person sees. Clinical content needed to answer stays.
 */
const DROP_KEYS = new Set([
  'cpf', 'cpfLast4', 'rg', 'taxId', 'documentNumber', 'document', 'documents', 'passport', 'nationalId',
  'email', 'emails', 'phone', 'phones', 'phoneE164', 'mobile', 'whatsapp', 'address', 'addresses', 'addressLine',
  'street', 'number', 'complement', 'postalCode', 'cep', 'zip', 'motherName', 'fatherName', 'emergencyContact',
  'ip', 'userAgent', 'deviceUuid', 'url', 'urlExpiresAt', 'signedUrl', 'downloadUrl', 'avatarUrl', 'token',
  'birthDate', 'dateOfBirth',
]);
const NAME_KEYS = /^(patientName|patientDisplayName|fullName|socialName|legalName)$/;

const PATTERNS: [RegExp, string][] = [
  [/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, '[CPF]'],
  [/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[e-mail]'],
  [/(?:\+?\d{1,3}[\s-]?)?\(?\b\d{2}\)?[\s-]?9?\d{4}[-\s]?\d{4}\b/g, '[telefone]'],
  [/\b\d{5}-?\d{3}\b/g, '[CEP]'],
];

export class Pseudonymiser {
  readonly map = new Map<string, string>();
  constructor(private readonly key: Buffer, private readonly scope: string, known: Record<string, string> = {}) {
    for (const [token, name] of Object.entries(known)) this.map.set(token, name);
  }
  token(name: string): string {
    const tag = createHmac('sha256', this.key).update(`${this.scope}\n${name.trim().toLowerCase()}`).digest('hex').slice(0, 4).toUpperCase();
    const token = `Paciente·${tag}`;
    this.map.set(token, name);
    return token;
  }
  /** Puts real names back in text shown to the person. */
  reidentify(text: string): string {
    let out = text;
    for (const [token, name] of this.map) out = out.split(token).join(name);
    return out;
  }
  toJSON(): Record<string, string> {
    return Object.fromEntries(this.map);
  }
}

export function maskText(text: string): string {
  let out = text;
  for (const [re, label] of PATTERNS) out = out.replace(re, label);
  return out;
}

/** `patientContext`: the value comes from a patient-centred action (names at any level are patients'). */
export function minimise(value: unknown, p: Pseudonymiser, parentKey = '', patientContext = false): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return maskText(value);
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => minimise(v, p, parentKey, patientContext));
  const out: Record<string, unknown> = {};
  const obj = value as Record<string, unknown>;
  const isPatient = patientContext || parentKey === 'patient' || 'patientId' in obj || parentKey === 'patients';
  for (const [k, v] of Object.entries(obj)) {
    if (DROP_KEYS.has(k)) continue;
    if (typeof v === 'string' && (NAME_KEYS.test(k) || (isPatient && (k === 'displayName' || k === 'name')))) {
      out[k] = p.token(v);
      continue;
    }
    out[k] = minimise(v, p, k, patientContext && !(k === 'professional' || k === 'createdBy' || k === 'author'));
  }
  return out;
}
