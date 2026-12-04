import { hmacSha256, safeEqual } from '../../crypto/primitives';
import { hashToken, newOpaqueToken } from '../../auth/tokens';

/**
 * The Beauty Passport's share-link policy: pure functions and constants (unit-tested to the
 * branch). The actions read the rows and apply these decisions; the server is the only judge.
 */
export const PASSPORT_SECTIONS = ['procedures', 'products', 'alerts', 'photos'] as const;
export type PassportSectionKey = (typeof PASSPORT_SECTIONS)[number];

export const PASSPORT_POLICY = {
  /** A link lives at least an hour and at most 90 days (the organization may lower the maximum). */
  minHours: 1,
  absoluteMaxHours: 90 * 24,
  defaults: { patientLinksEnabled: true, maxLinkHours: 30 * 24, defaultLinkHours: 7 * 24 },
  code: {
    minLength: 4,
    maxLength: 12,
    /** Wrong access codes before the code entry locks. */
    maxFailures: 5,
    lockMs: 15 * 60_000,
  },
  /** Active links one patient record may have at the same time. */
  maxActiveLinks: 30,
} as const;

/** A fresh link token (256 bits, URL-safe) and the SHA-256 that is stored. */
export function newLinkToken(): { token: string; hash: Buffer } {
  return newOpaqueToken();
}

/** Only well-formed tokens reach the database (43 base64url characters). */
export function isLinkToken(token: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(token);
}

export const linkTokenHash = (token: string): Buffer => hashToken(token);

/** The chosen sections, deduplicated, in the canonical order. */
export function normalizeSections(sections: readonly string[]): PassportSectionKey[] {
  const chosen = new Set(sections);
  return PASSPORT_SECTIONS.filter((s) => chosen.has(s));
}

/** Whether a validity (in hours) is allowed under the organization's maximum. */
export function validityProblem(hours: number, maxLinkHours: number): 'too_short' | 'too_long' | null {
  if (!Number.isInteger(hours) || hours < PASSPORT_POLICY.minHours) return 'too_short';
  if (hours > Math.min(maxLinkHours, PASSPORT_POLICY.absoluteMaxHours)) return 'too_long';
  return null;
}

export const expiryAfter = (now: Date, hours: number): Date => new Date(now.getTime() + hours * 3_600_000);

export interface LinkState {
  readonly revokedAt: Date | null;
  readonly expiresAt: Date;
  readonly deletedAt: Date | null;
}

/** What a link is worth right now. A deleted link reads as revoked (it never opens again). */
export function linkStatus(l: LinkState, now: Date): 'active' | 'expired' | 'revoked' {
  if (l.revokedAt || l.deletedAt) return 'revoked';
  if (l.expiresAt.getTime() <= now.getTime()) return 'expired';
  return 'active';
}

/** "ab 12-cd" and "AB12CD" are the same code. */
export function normalizeAccessCode(code: string): string {
  return code.normalize('NFKC').replace(/[\s-]/g, '').toUpperCase();
}

export function accessCodeProblem(code: string): 'too_short' | 'too_long' | 'invalid' | null {
  const c = normalizeAccessCode(code);
  if (c.length < PASSPORT_POLICY.code.minLength) return 'too_short';
  if (c.length > PASSPORT_POLICY.code.maxLength) return 'too_long';
  if (!/^[A-Z0-9]+$/.test(c)) return 'invalid';
  return null;
}

/** HMAC of the access code bound to its link (a stolen table never reveals or replays codes). */
export function hashAccessCode(secretKey: Buffer, linkId: string, code: string): Buffer {
  return hmacSha256(secretKey, `passport-code:${linkId}:${normalizeAccessCode(code)}`);
}

export interface CodeState {
  readonly id: string;
  readonly accessCodeHash: Buffer | null;
  readonly codeLockedUntil: Date | null;
}

/**
 * The access-code gate of a link: no code needed, a code is needed (none given), the entry is
 * locked after too many wrong codes, the given code is right, or it is wrong.
 */
export function codeDecision(secretKey: Buffer, l: CodeState, given: string | null | undefined, now: Date): 'not_required' | 'required' | 'locked' | 'ok' | 'wrong' {
  if (!l.accessCodeHash) return 'not_required';
  if (l.codeLockedUntil && l.codeLockedUntil.getTime() > now.getTime()) return 'locked';
  if (!given) return 'required';
  return safeEqual(hashAccessCode(secretKey, l.id, given), l.accessCodeHash) ? 'ok' : 'wrong';
}

/** The counters after a wrong code: the entry locks once the failures reach the maximum. */
export function afterWrongCode(failures: number, now: Date): { codeFailures: number; codeLockedUntil: Date | null } {
  const next = failures + 1;
  if (next >= PASSPORT_POLICY.code.maxFailures) return { codeFailures: 0, codeLockedUntil: new Date(now.getTime() + PASSPORT_POLICY.code.lockMs) };
  return { codeFailures: next, codeLockedUntil: null };
}

/** The public address of a link on the portal's origin. */
export function linkUrl(portalUrl: string, token: string): string {
  return new URL(`/p/${token}`, portalUrl).toString();
}
