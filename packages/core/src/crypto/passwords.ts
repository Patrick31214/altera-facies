import { hash, verify } from '@node-rs/argon2';

/** @node-rs/argon2 `Algorithm.Argon2id` (a const enum, inlined for verbatimModuleSyntax). */
const ARGON2ID = 2;

/**
 * Password hashing with argon2id. Defaults follow OWASP (≥ 19 MiB, t ≥ 2); production uses
 * 64 MiB / t=3. Tests may lower the cost through `configurePasswordHashing`.
 */
export interface Argon2Params {
  memoryCost: number;
  timeCost: number;
  parallelism: number;
}

let params: Argon2Params = { memoryCost: 65_536, timeCost: 3, parallelism: 1 };

export function configurePasswordHashing(next: Partial<Argon2Params>): void {
  params = { ...params, ...next };
}

export async function hashPassword(password: string): Promise<string> {
  return hash(password, { algorithm: ARGON2ID, ...params });
}

export async function verifyPassword(stored: string, password: string): Promise<boolean> {
  try {
    return await verify(stored, password);
  } catch {
    return false;
  }
}

/** True when the stored hash used weaker parameters than the current ones. */
export function passwordNeedsRehash(stored: string): boolean {
  const m = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$/.exec(stored);
  if (!m) return true;
  return Number(m[1]) < params.memoryCost || Number(m[2]) < params.timeCost;
}

// A dummy hash used to keep the timing of "unknown e-mail" equal to "wrong password".
let dummy: Promise<string> | null = null;
export async function burnPasswordCheck(password: string): Promise<void> {
  dummy ??= hashPassword('timing-equaliser-not-a-real-password');
  await verifyPassword(await dummy, password);
}

const COMMON = new Set([
  'senha123456', '123456789012', 'password1234', 'qwertyuiop12', 'abcdefghijkl', 'senhasenha12', 'brasil123456',
  'admin1234567', 'iloveyou1234', '111111111111', '000000000000', '123123123123', 'clinica12345', 'mudar123456',
  'trocar123456', 'estetica1234', 'harmonizacao', 'password123!', 'senha@123456',
]);

/**
 * Password policy (OWASP ASVS 2.1): 12–128 characters, not a known common password,
 * not containing the e-mail local part or the person's name, not a single repeated char.
 */
export function checkPasswordPolicy(password: string, context: { email?: string; name?: string } = {}): boolean {
  if (password.length < 12 || password.length > 128) return false;
  const lower = password.toLowerCase();
  if (COMMON.has(lower)) return false;
  if (/^(.)\1+$/.test(password)) return false;
  if (context.email && lower.includes(context.email.toLowerCase())) return false;
  const local = context.email?.split('@')[0]?.toLowerCase();
  if (local && local.length >= 4 && lower.includes(local)) return false;
  for (const part of (context.name ?? '').toLowerCase().split(/\s+/)) {
    if (part.length >= 4 && lower.includes(part)) return false;
  }
  return true;
}
