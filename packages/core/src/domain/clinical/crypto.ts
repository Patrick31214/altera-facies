import { createHash, randomBytes } from 'node:crypto';
import type { FieldEncryption } from '../../crypto/fields';
import { aadFor } from '../../crypto/fields';

/**
 * Field-level encryption helpers for clinical data (law 17). Every ciphertext is bound to its
 * table, column and row (AAD), so values cannot be moved between rows.
 */
export function sealText(crypto: FieldEncryption, table: string, column: string, id: string, value: string): string {
  return crypto.encrypt(value, aadFor(table, column, id));
}

export function openText(crypto: FieldEncryption, table: string, column: string, id: string, ciphertext: string): Promise<string> {
  return crypto.decrypt(ciphertext, aadFor(table, column, id));
}

export function sealJson(crypto: FieldEncryption, table: string, column: string, id: string, value: unknown): string {
  return crypto.encrypt(JSON.stringify(value), aadFor(table, column, id));
}

export async function openJson<T>(crypto: FieldEncryption, table: string, column: string, id: string, ciphertext: string | null): Promise<T | null> {
  if (!ciphertext) return null;
  return JSON.parse(await crypto.decrypt(ciphertext, aadFor(table, column, id))) as T;
}

export const sha256Hex = (value: string) => createHash('sha256').update(value).digest('hex');

/** Lower case, no accents, single spaces: how names and lot codes are compared. */
export function fold(value: string): string {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}

/**
 * Blind-index search terms for a name: every word's prefixes of 2..12 characters, HMAC-ed with
 * the organization id (no cross-tenant correlation). A query matches when each of its words is a
 * prefix of some word of the name.
 */
export function nameTerms(crypto: FieldEncryption, orgId: string, name: string): Buffer[] {
  const out = new Map<string, Buffer>();
  for (const word of fold(name).split(' ')) {
    for (let n = 2; n <= Math.min(12, word.length); n++) {
      const prefix = word.slice(0, n);
      if (!out.has(prefix)) out.set(prefix, crypto.blindIndex('name_term', `${orgId}:${prefix}`));
    }
  }
  return [...out.values()];
}

/** Terms of a search query (each word cut to 12 characters, words shorter than 2 ignored). */
export function queryTerms(crypto: FieldEncryption, orgId: string, query: string): Buffer[] {
  return [...new Set(fold(query).split(' ').filter((w) => w.length >= 2).map((w) => w.slice(0, 12)))].map((w) => crypto.blindIndex('name_term', `${orgId}:${w}`));
}

/** Lot codes as dictated or printed: "ab 12-34" and "AB1234" are the same lot. */
export const normalizeLotCode = (code: string) => code.normalize('NFKD').replace(/[^A-Za-z0-9]/g, '').toUpperCase();

/** An opaque reference that identifies a patient outside clinical screens (never a name). */
export const newSubjectRef = () => randomBytes(18).toString('base64url');

/** A display hint for an identifier without decrypting it ("•••• 8888"). */
export function hintOf(value: string): string {
  const digits = value.replace(/\D/g, '');
  if (value.includes('@')) {
    const [user = '', domain = ''] = value.split('@');
    return `${user.slice(0, 1)}•••@${domain}`;
  }
  return `•••• ${digits.slice(-4)}`;
}
