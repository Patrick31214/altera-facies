import { randomBytes } from 'node:crypto';
import { hmacSha256, randomToken, safeEqual, sha256 } from '../crypto/primitives';

/** Opaque tokens are stored only as SHA-256 hashes; the clear value exists once, in the response. */
export function newOpaqueToken(): { token: string; hash: Buffer } {
  const token = randomToken(32);
  return { token, hash: sha256(token) };
}

export function hashToken(token: string): Buffer {
  return sha256(token);
}

/** CSRF token bound to the session id (double-submit, verified with HMAC; no storage needed). */
export function csrfTokenFor(secretKey: Buffer, sessionId: string): string {
  return hmacSha256(secretKey, `csrf:${sessionId}`).toString('base64url');
}

export function verifyCsrfToken(secretKey: Buffer, sessionId: string, token: string | undefined | null): boolean {
  if (!token) return false;
  return safeEqual(csrfTokenFor(secretKey, sessionId), token);
}

// Recovery codes: 12 characters from an unambiguous alphabet (≈ 60 bits), shown as XXXX-XXXX-XXXX.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

export function generateRecoveryCodes(count = 10): string[] {
  const codes = new Set<string>();
  while (codes.size < count) {
    const bytes = randomBytes(12);
    let raw = '';
    for (const b of bytes) raw += ALPHABET[b % ALPHABET.length];
    codes.add(`${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`);
  }
  return [...codes];
}

export function normalizeRecoveryCode(code: string): string {
  return code.toUpperCase().replace(/[^0-9A-Z]/g, '');
}

export function hashRecoveryCode(secretKey: Buffer, code: string): Buffer {
  return hmacSha256(secretKey, `recovery:${normalizeRecoveryCode(code)}`);
}

/** Hash of an IP address for click streams (privacy: no raw IPs stored there). */
export function hashIp(secretKey: Buffer, ip: string | null): Buffer | null {
  return ip ? hmacSha256(secretKey, `ip:${ip}`).subarray(0, 16) : null;
}
