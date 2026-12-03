import { describe, expect, it } from 'vitest';
import {
  PORTAL_POLICY,
  codeMatches,
  contactHint,
  cooldownSeconds,
  deviceLabel,
  generateCode,
  hashCode,
  nextIdleExpiry,
  normalizeCode,
  rateDecision,
  sessionStatus,
} from '../src/domain/portal/policy';

const KEY = Buffer.alloc(32, 7);
const CH = '01900000-0000-7000-8000-0000000000c1';
const NOW = new Date('2026-12-03T12:00:00Z');
const at = (ms: number) => new Date(NOW.getTime() + ms);

describe('portal sign-in policy (pure)', () => {
  it('generates uniformly random numeric codes of the configured length', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const c = generateCode();
      expect(c).toMatch(/^\d{6}$/);
      seen.add(c);
    }
    expect(seen.size).toBeGreaterThan(190);
    expect(generateCode(4)).toMatch(/^\d{4}$/);
  });

  it('normalizes typed codes to digits only', () => {
    expect(normalizeCode(' 042-917 ')).toBe('042917');
    expect(normalizeCode('04 29 17')).toBe('042917');
    expect(normalizeCode('abc')).toBe('');
  });

  it('hashes codes bound to their challenge and compares in constant time', () => {
    const stored = hashCode(KEY, CH, '042917');
    expect(stored).toEqual(hashCode(KEY, CH, '042 917'));
    expect(stored).not.toEqual(hashCode(KEY, '01900000-0000-7000-8000-0000000000c2', '042917'));
    expect(stored).not.toEqual(hashCode(Buffer.alloc(32, 8), CH, '042917'));
    expect(codeMatches(KEY, CH, '042-917', stored)).toBe(true);
    expect(codeMatches(KEY, CH, '042918', stored)).toBe(false);
    expect(codeMatches(KEY, CH, '04291', stored)).toBe(false);
    expect(codeMatches(KEY, CH, '0429170', stored)).toBe(false);
  });

  it('allows an event only when every window has room, else says how long to wait', () => {
    expect(rateDecision([], NOW)).toEqual({ allowed: true });
    expect(rateDecision([{ windowMs: 60_000, max: 3, count: 2, oldest: at(-10_000) }], NOW)).toEqual({ allowed: true });
    expect(rateDecision([{ windowMs: 60_000, max: 3, count: 3, oldest: at(-10_000) }], NOW)).toEqual({ allowed: false, retryAfterSeconds: 50 });
    // The longest wait among the full windows wins.
    expect(
      rateDecision(
        [
          { windowMs: 60_000, max: 1, count: 1, oldest: at(-30_000) },
          { windowMs: 3_600_000, max: 2, count: 2, oldest: at(-600_000) },
          { windowMs: 60_000, max: 9, count: 0, oldest: null },
        ],
        NOW,
      ),
    ).toEqual({ allowed: false, retryAfterSeconds: 3000 });
    // A full window without a known oldest event waits the whole window; a window that just ended waits at least one second.
    expect(rateDecision([{ windowMs: 60_000, max: 1, count: 1, oldest: null }], NOW)).toEqual({ allowed: false, retryAfterSeconds: 60 });
    expect(rateDecision([{ windowMs: 60_000, max: 1, count: 1, oldest: at(-60_000) }], NOW)).toEqual({ allowed: false, retryAfterSeconds: 1 });
  });

  it('enforces the resend cooldown', () => {
    expect(cooldownSeconds(null, NOW)).toBe(0);
    expect(cooldownSeconds(at(-1_000), NOW)).toBe(29);
    expect(cooldownSeconds(at(-29_500), NOW)).toBe(1);
    expect(cooldownSeconds(at(-PORTAL_POLICY.code.resendCooldownMs), NOW)).toBe(0);
    expect(cooldownSeconds(at(-60_000), NOW)).toBe(0);
  });

  it('classifies sessions: revoked, expired (idle or absolute), due for rotation, valid', () => {
    const s = { tokenIssuedAt: at(-1_000), idleExpiresAt: at(86_400_000), absoluteExpiresAt: at(10 * 86_400_000), revokedAt: null };
    expect(sessionStatus(s, NOW)).toBe('valid');
    expect(sessionStatus({ ...s, revokedAt: at(-1) }, NOW)).toBe('revoked');
    expect(sessionStatus({ ...s, idleExpiresAt: NOW }, NOW)).toBe('expired');
    expect(sessionStatus({ ...s, absoluteExpiresAt: at(-1) }, NOW)).toBe('expired');
    expect(sessionStatus({ ...s, tokenIssuedAt: at(-PORTAL_POLICY.session.rotateAfterMs) }, NOW)).toBe('rotate');
  });

  it('extends the idle expiry, never past the absolute expiry', () => {
    expect(nextIdleExpiry(at(365 * 86_400_000), NOW)).toEqual(at(PORTAL_POLICY.session.idleMs));
    expect(nextIdleExpiry(at(86_400_000), NOW)).toEqual(at(86_400_000));
  });

  it('labels devices without storing the raw user agent in the interface', () => {
    const safari = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
    expect(deviceLabel(safari)).toBe('iPhone · Safari');
    expect(deviceLabel('Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) Safari/604.1')).toBe('iPad · Safari');
    expect(deviceLabel('Mozilla/5.0 (Linux; Android 14) Chrome/130.0 Mobile Safari/537.36')).toBe('Android · Chrome');
    expect(deviceLabel('Mozilla/5.0 (Linux; Android 14) SamsungBrowser/25.0 Chrome/121.0 Safari/537.36')).toBe('Android · Samsung Internet');
    expect(deviceLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Firefox/131.0')).toBe('Mac · Firefox');
    expect(deviceLabel('Mozilla/5.0 (Windows NT 10.0) Chrome/130.0 Safari/537.36 Edg/130.0')).toBe('Windows · Edge');
    expect(deviceLabel('Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0 Safari/537.36')).toBe('Linux · Chrome');
    expect(deviceLabel('curl/8.0')).toBe('—');
    expect(deviceLabel(null)).toBe('—');
  });

  it('shows only a hint of a contact', () => {
    expect(contactHint('email', 'helena@example.com')).toBe('h•••@example.com');
    expect(contactHint('email', 'broken')).toBe('b•••@');
    expect(contactHint('phone', '+55 11 98765-4821')).toBe('•••• 4821');
  });
});
