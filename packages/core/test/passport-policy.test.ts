import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  PASSPORT_POLICY,
  accessCodeProblem,
  afterWrongCode,
  codeDecision,
  expiryAfter,
  hashAccessCode,
  isLinkToken,
  linkStatus,
  linkTokenHash,
  linkUrl,
  newLinkToken,
  normalizeAccessCode,
  normalizeSections,
  validityProblem,
} from '../src/domain/passport/policy';

const KEY = Buffer.alloc(32, 5);
const LINK = '01900000-0000-7000-8000-0000000000a1';
const NOW = new Date('2026-12-03T12:00:00Z');
const at = (ms: number) => new Date(NOW.getTime() + ms);

describe('passport link policy (pure)', () => {
  it('makes unguessable URL-safe tokens and stores only their SHA-256', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const { token, hash } = newLinkToken();
      expect(isLinkToken(token)).toBe(true);
      expect(hash.equals(createHash('sha256').update(token).digest())).toBe(true);
      expect(linkTokenHash(token).equals(hash)).toBe(true);
      seen.add(token);
    }
    expect(seen.size).toBe(50);
    expect(isLinkToken('short')).toBe(false);
    expect(isLinkToken(`${'A'.repeat(42)}=`)).toBe(false);
    expect(isLinkToken('A'.repeat(44))).toBe(false);
  });

  it('keeps chosen sections once, in the canonical order', () => {
    expect(normalizeSections(['photos', 'procedures', 'photos', 'nonsense'])).toEqual(['procedures', 'photos']);
    expect(normalizeSections([])).toEqual([]);
  });

  it('checks the validity against the minimum, the organization maximum and the absolute maximum', () => {
    expect(validityProblem(0, 720)).toBe('too_short');
    expect(validityProblem(1.5, 720)).toBe('too_short');
    expect(validityProblem(1, 720)).toBeNull();
    expect(validityProblem(720, 720)).toBeNull();
    expect(validityProblem(721, 720)).toBe('too_long');
    expect(validityProblem(PASSPORT_POLICY.absoluteMaxHours + 1, 100_000)).toBe('too_long');
    expect(expiryAfter(NOW, 2).toISOString()).toBe('2026-12-03T14:00:00.000Z');
  });

  it('reads a link as active, expired or revoked (deleted reads as revoked)', () => {
    expect(linkStatus({ revokedAt: null, deletedAt: null, expiresAt: at(1) }, NOW)).toBe('active');
    expect(linkStatus({ revokedAt: null, deletedAt: null, expiresAt: NOW }, NOW)).toBe('expired');
    expect(linkStatus({ revokedAt: at(-1), deletedAt: null, expiresAt: at(-5) }, NOW)).toBe('revoked');
    expect(linkStatus({ revokedAt: null, deletedAt: at(-1), expiresAt: at(5) }, NOW)).toBe('revoked');
  });

  it('normalizes and validates access codes', () => {
    expect(normalizeAccessCode(' ab-12 cd ')).toBe('AB12CD');
    expect(accessCodeProblem('a1b')).toBe('too_short');
    expect(accessCodeProblem('A'.repeat(13))).toBe('too_long');
    expect(accessCodeProblem('AB_12')).toBe('invalid');
    expect(accessCodeProblem('ab 12')).toBeNull();
    expect(hashAccessCode(KEY, LINK, 'ab-12').equals(hashAccessCode(KEY, LINK, 'AB12'))).toBe(true);
    // Bound to the link: the same code on another link has another hash.
    expect(hashAccessCode(KEY, LINK, 'AB12').equals(hashAccessCode(KEY, '01900000-0000-7000-8000-0000000000a2', 'AB12'))).toBe(false);
  });

  it('decides the code gate: not required, required, locked, ok, wrong', () => {
    const hash = hashAccessCode(KEY, LINK, 'AB12');
    expect(codeDecision(KEY, { id: LINK, accessCodeHash: null, codeLockedUntil: null }, 'x', NOW)).toBe('not_required');
    expect(codeDecision(KEY, { id: LINK, accessCodeHash: hash, codeLockedUntil: null }, null, NOW)).toBe('required');
    expect(codeDecision(KEY, { id: LINK, accessCodeHash: hash, codeLockedUntil: null }, '', NOW)).toBe('required');
    expect(codeDecision(KEY, { id: LINK, accessCodeHash: hash, codeLockedUntil: at(1000) }, 'AB12', NOW)).toBe('locked');
    expect(codeDecision(KEY, { id: LINK, accessCodeHash: hash, codeLockedUntil: at(-1) }, 'ab-12', NOW)).toBe('ok');
    expect(codeDecision(KEY, { id: LINK, accessCodeHash: hash, codeLockedUntil: null }, 'AB13', NOW)).toBe('wrong');
  });

  it('locks the code entry once the wrong codes reach the maximum', () => {
    expect(afterWrongCode(0, NOW)).toEqual({ codeFailures: 1, codeLockedUntil: null });
    const locked = afterWrongCode(PASSPORT_POLICY.code.maxFailures - 1, NOW);
    expect(locked.codeFailures).toBe(0);
    expect(locked.codeLockedUntil!.getTime()).toBe(NOW.getTime() + PASSPORT_POLICY.code.lockMs);
  });

  it('builds the public address on the portal origin', () => {
    expect(linkUrl('https://portal.example.com/', 'tok')).toBe('https://portal.example.com/p/tok');
    expect(linkUrl('https://portal.example.com/sub/path', 'tok')).toBe('https://portal.example.com/p/tok');
  });
});
