import { randomInt } from 'node:crypto';
import { hmacSha256, safeEqual } from '../../crypto/primitives';

/**
 * The patient portal's security policy (law 7: a simple, secure sign-in). Pure functions and
 * constants, unit-tested; the actions read the counters from the database and apply them.
 */
export const PORTAL_POLICY = {
  code: {
    digits: 6,
    ttlMs: 10 * 60_000,
    /** Wrong answers before a challenge is burned (deleted). */
    maxAttempts: 5,
    /** A new code for the same contact only after this pause. */
    resendCooldownMs: 30_000,
  },
  rate: {
    /** Codes sent to one contact. */
    perContact: [
      { windowMs: 15 * 60_000, max: 5 },
      { windowMs: 24 * 3_600_000, max: 15 },
    ],
    /** Codes requested from one IP address (any contact). */
    perIp: [
      { windowMs: 15 * 60_000, max: 30 },
      { windowMs: 24 * 3_600_000, max: 200 },
    ],
    /** Wrong codes or passkeys from one IP address. */
    failuresPerIp: [{ windowMs: 15 * 60_000, max: 50 }],
  },
  lockout: {
    /** Consecutive wrong codes on one account (across challenges) before it locks. */
    maxFailures: 10,
    lockMs: 30 * 60_000,
  },
  session: {
    idleMs: 30 * 86_400_000,
    absoluteMs: 180 * 86_400_000,
    /** The session token is replaced when older than this (on the next session check). */
    rotateAfterMs: 60 * 60_000,
    /** The replaced token keeps working this long (requests already in flight). */
    graceMs: 60_000,
    /** last_seen_at is written at most this often (no write on every request). */
    touchEveryMs: 5 * 60_000,
  },
  invite: { ttlMs: 7 * 86_400_000 },
} as const;

/** A uniformly random numeric code (no modulo bias), e.g. "042917". */
export function generateCode(digits: number = PORTAL_POLICY.code.digits): string {
  let out = '';
  for (let i = 0; i < digits; i++) out += String(randomInt(0, 10));
  return out;
}

/** Digits only ("042 917" and "042-917" are the same code). */
export function normalizeCode(input: string): string {
  return input.replace(/\D/g, '');
}

/** HMAC of the code bound to its challenge: a stolen table never reveals or replays codes. */
export function hashCode(secretKey: Buffer, challengeId: string, code: string): Buffer {
  return hmacSha256(secretKey, `portal-code:${challengeId}:${normalizeCode(code)}`);
}

export function codeMatches(secretKey: Buffer, challengeId: string, code: string, stored: Buffer): boolean {
  const given = normalizeCode(code);
  if (given.length !== PORTAL_POLICY.code.digits) return false;
  return safeEqual(hashCode(secretKey, challengeId, given), stored);
}

export interface WindowCount {
  readonly windowMs: number;
  readonly max: number;
  /** Events counted inside the window. */
  readonly count: number;
  /** The oldest counted event inside the window (when count > 0). */
  readonly oldest: Date | null;
}

/** Whether a new event is allowed under every window; when not, how long until it is. */
export function rateDecision(windows: readonly WindowCount[], now: Date): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
  let wait = 0;
  for (const w of windows) {
    if (w.count < w.max) continue;
    const until = (w.oldest?.getTime() ?? now.getTime()) + w.windowMs - now.getTime();
    wait = Math.max(wait, until, 1000);
  }
  return wait > 0 ? { allowed: false, retryAfterSeconds: Math.ceil(wait / 1000) } : { allowed: true };
}

/** Seconds until another code may be sent to the same contact (0 = now). */
export function cooldownSeconds(lastSentAt: Date | null, now: Date): number {
  if (!lastSentAt) return 0;
  const left = lastSentAt.getTime() + PORTAL_POLICY.code.resendCooldownMs - now.getTime();
  return left > 0 ? Math.ceil(left / 1000) : 0;
}

export interface SessionTimes {
  readonly tokenIssuedAt: Date;
  readonly idleExpiresAt: Date;
  readonly absoluteExpiresAt: Date;
  readonly revokedAt: Date | null;
}

/** What a session token is worth right now. */
export function sessionStatus(s: SessionTimes, now: Date): 'revoked' | 'expired' | 'rotate' | 'valid' {
  if (s.revokedAt) return 'revoked';
  if (s.idleExpiresAt <= now || s.absoluteExpiresAt <= now) return 'expired';
  if (now.getTime() - s.tokenIssuedAt.getTime() >= PORTAL_POLICY.session.rotateAfterMs) return 'rotate';
  return 'valid';
}

/** The next idle expiry (never past the absolute one). */
export function nextIdleExpiry(absoluteExpiresAt: Date, now: Date): Date {
  return new Date(Math.min(now.getTime() + PORTAL_POLICY.session.idleMs, absoluteExpiresAt.getTime()));
}

/** A readable device label from the user agent ("iPhone · Safari"), never the raw string. */
export function deviceLabel(userAgent: string | null): string {
  const ua = userAgent ?? '';
  const device = /iPad/.test(ua)
    ? 'iPad'
    : /iPhone/.test(ua)
      ? 'iPhone'
      : /Android/.test(ua)
        ? 'Android'
        : /Macintosh|Mac OS X/.test(ua)
          ? 'Mac'
          : /Windows/.test(ua)
            ? 'Windows'
            : /Linux/.test(ua)
              ? 'Linux'
              : null;
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /SamsungBrowser/.test(ua)
      ? 'Samsung Internet'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Chrome\//.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : null;
  return [device, browser].filter(Boolean).join(' · ') || '—';
}

/** "+55 11 9••••-4821" style hint for a phone, "h•••@example.com" for an e-mail. */
export function contactHint(kind: 'phone' | 'email', value: string): string {
  if (kind === 'email') {
    const [user = '', domain = ''] = value.split('@');
    return `${user.slice(0, 1)}•••@${domain}`;
  }
  const digits = value.replace(/\D/g, '');
  return `•••• ${digits.slice(-4)}`;
}
