import { z } from 'zod';

/** Brazilian document and contact validators. All functions are pure and allocation-light. */

const onlyDigits = (v: string) => v.replace(/\D/g, '');

// ── CPF ──────────────────────────────────────────────────────────────────────────
export function normalizeCpf(input: string): string | null {
  const d = onlyDigits(input);
  return isValidCpf(d) ? d : null;
}

export function isValidCpf(input: string): boolean {
  const d = onlyDigits(input);
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  const digit = (len: number) => {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += Number(d[i]) * (len + 1 - i);
    const r = (sum * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return digit(9) === Number(d[9]) && digit(10) === Number(d[10]);
}

export function formatCpf(cpf: string): string {
  const d = onlyDigits(cpf);
  return d.length === 11 ? `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}` : cpf;
}

// ── CNPJ (numeric and the alphanumeric format in force from July 2026) ─────────────
const CNPJ_W1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
const CNPJ_W2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];

function cnpjValue(ch: string): number {
  // Receita Federal: the value of each character is its ASCII code minus 48.
  return ch.charCodeAt(0) - 48;
}

function cnpjCheckDigit(base: string, weights: number[]): number {
  let sum = 0;
  for (let i = 0; i < weights.length; i++) sum += cnpjValue(base[i] as string) * (weights[i] as number);
  const r = sum % 11;
  return r < 2 ? 0 : 11 - r;
}

export function normalizeCnpj(input: string): string | null {
  const v = input.toUpperCase().replace(/[^0-9A-Z]/g, '');
  return isValidCnpj(v) ? v : null;
}

export function isValidCnpj(input: string): boolean {
  const v = input.toUpperCase().replace(/[.\-/\s]/g, '');
  if (!/^[0-9A-Z]{12}[0-9]{2}$/.test(v)) return false;
  if (/^(.)\1{13}$/.test(v)) return false;
  const d1 = cnpjCheckDigit(v, CNPJ_W1);
  const d2 = cnpjCheckDigit(v.slice(0, 12) + String(d1), CNPJ_W2);
  return d1 === Number(v[12]) && d2 === Number(v[13]);
}

export function formatCnpj(cnpj: string): string {
  const v = cnpj.toUpperCase().replace(/[^0-9A-Z]/g, '');
  return v.length === 14 ? `${v.slice(0, 2)}.${v.slice(2, 5)}.${v.slice(5, 8)}/${v.slice(8, 12)}-${v.slice(12)}` : cnpj;
}

// ── Phone (E.164; Brazilian numbers fully validated) ──────────────────────────────
const BR_DDDS = new Set([
  11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 24, 27, 28, 31, 32, 33, 34, 35, 37, 38, 41, 42, 43, 44, 45, 46, 47, 48,
  49, 51, 53, 54, 55, 61, 62, 63, 64, 65, 66, 67, 68, 69, 71, 73, 74, 75, 77, 79, 81, 82, 83, 84, 85, 86, 87, 88, 89,
  91, 92, 93, 94, 95, 96, 97, 98, 99,
]);

/** Normalizes to E.164 ("+5511912345678"). Numbers without "+" are read as Brazilian. */
export function normalizePhone(input: string): string | null {
  const trimmed = input.trim();
  const international = trimmed.startsWith('+') || trimmed.startsWith('00');
  let d = onlyDigits(trimmed);
  if (trimmed.startsWith('00')) d = d.slice(2);
  if (!international) {
    if (d.startsWith('0')) d = d.slice(1); // trunk prefix "0"
    if (d.length === 10 || d.length === 11) d = `55${d}`;
  }
  if (d.startsWith('55')) {
    const national = d.slice(2);
    const ddd = Number(national.slice(0, 2));
    const number = national.slice(2);
    if (!BR_DDDS.has(ddd)) return null;
    const mobile = number.length === 9 && number.startsWith('9');
    const landline = number.length === 8 && /^[2-5]/.test(number);
    return mobile || landline ? `+${d}` : null;
  }
  return /^[1-9]\d{7,14}$/.test(d) ? `+${d}` : null;
}

export function isValidPhone(input: string): boolean {
  return normalizePhone(input) !== null;
}

export function formatPhone(e164: string): string {
  const m = /^\+55(\d{2})(\d{4,5})(\d{4})$/.exec(e164);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : e164;
}

// ── CEP ──────────────────────────────────────────────────────────────────────────
export function normalizeCep(input: string): string | null {
  const d = onlyDigits(input);
  return /^\d{8}$/.test(d) && d !== '00000000' ? d : null;
}

export function isValidCep(input: string): boolean {
  return normalizeCep(input) !== null;
}

export function formatCep(cep: string): string {
  const d = onlyDigits(cep);
  return d.length === 8 ? `${d.slice(0, 5)}-${d.slice(5)}` : cep;
}

// ── E-mail ───────────────────────────────────────────────────────────────────────
const EMAIL_RE = /^[^\s@"(),:;<>[\\\]]{1,64}@(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

export function normalizeEmail(input: string): string | null {
  const v = input.trim().toLowerCase().normalize('NFC');
  return v.length <= 254 && EMAIL_RE.test(v) ? v : null;
}

// ── Zod schemas (normalize on parse) ──────────────────────────────────────────────
const normalized = (fn: (v: string) => string | null, message: string) =>
  z.string().transform((v, ctx) => {
    const n = fn(v);
    if (n === null) {
      ctx.addIssue({ code: 'custom', message });
      return z.NEVER;
    }
    return n;
  });

export const zCpf = () => normalized(normalizeCpf, 'validation.cpf');
export const zCnpj = () => normalized(normalizeCnpj, 'validation.cnpj');
export const zPhone = () => normalized(normalizePhone, 'validation.phone');
export const zCep = () => normalized(normalizeCep, 'validation.cep');
export const zEmail = () => normalized(normalizeEmail, 'validation.email').pipe(z.string().max(254));

export const BR_STATES = [
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN',
  'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO',
] as const;
export const zBrState = () => z.enum(BR_STATES);

/** Lowercase URL slug from a free-form name ("Clínica Aurora — Centro" → "clinica-aurora-centro"). */
export function slugify(input: string, maxLength = 60): string {
  return input
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/g, '');
}
