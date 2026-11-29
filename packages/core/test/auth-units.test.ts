import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sessions, users, withContext } from '@af/db';
import {
  L,
  PermissionEngine,
  UserPermissions,
  createUser,
  createPendingSession,
  currentTotp,
  deviceNameFromUserAgent,
  factorSummary,
  findUserIdByEmail,
  generateRecoveryCodes,
  grantCovers,
  hashIp,
  hasStrongFactor,
  loadUserProfile,
  normalizeRecoveryCode,
  resolveSessionToken,
  upsertDevice,
  validateRoleTemplates,
  verifyTotp,
} from '../src/index';
import { passkeyAuthenticationOptions, verifyPasskeyAuthentication, verifyPasskeyRegistration } from '../src/auth/webauthn';
import { SoftwareAuthenticator } from './authenticator';
import { createHarness, makeUser, type Harness } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await createHarness('authunits');
});
afterAll(() => h.close());

describe('device names', () => {
  it.each([
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit Chrome/130 Safari/537 Edg/130', 'Edge · macOS'],
    ['Mozilla/5.0 (Windows NT 10.0) Chrome/130 Safari/537', 'Chrome · Windows'],
    ['Mozilla/5.0 (X11; Linux x86_64; rv:130) Gecko Firefox/130', 'Firefox · Linux'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Safari/604', 'Safari · iPhone'],
    ['Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) Safari/604', 'Safari · iPad'],
    ['Mozilla/5.0 (Linux; Android 15) Chrome/130 Mobile Safari/537', 'Chrome · Android'],
    ['AlteraApp/1.0 CFNetwork/1568 Darwin/24', 'App'],
    ['curl/8.0', null],
    [null, null],
  ])('%s → %s', (ua, name) => {
    expect(deviceNameFromUserAgent(ua)).toBe(name);
  });
});

describe('tokens and TOTP helpers', () => {
  it('recovery codes, IP hashing and code format', () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(codes[0]).toMatch(/^[2-9A-Z]{4}-[2-9A-Z]{4}-[2-9A-Z]{4}$/);
    expect(normalizeRecoveryCode('ab-cd ef')).toBe('ABCDEF');
    expect(hashIp(Buffer.alloc(32), null)).toBeNull();
    expect(hashIp(Buffer.alloc(32), '10.0.0.1')).toHaveLength(16);
    expect(verifyTotp('JBSWY3DPEHPK3PXP', 'abcdef', new Date(), null)).toBeNull();
    const now = new Date();
    expect(verifyTotp('JBSWY3DPEHPK3PXP', currentTotp('JBSWY3DPEHPK3PXP', now), now, null)).toBeTypeOf('number');
  });
});

describe('users and factors', () => {
  it('handles lookups, creation and empty factor summaries', async () => {
    await withContext(h.services.db, { scope: 'system' }, async (tx) => {
      expect(await findUserIdByEmail(tx, h.services.crypto, 'not an email')).toBeNull();
      await expect(createUser(tx, h.services.crypto, { email: 'bad', displayName: 'x', password: null })).rejects.toThrow(/invalid/);
      const id = await createUser(tx, h.services.crypto, { email: 'nopass@x.com', displayName: 'No Pass', password: null, locale: 'es' });
      const p = await loadUserProfile(tx, h.services.crypto, id);
      expect(p).toMatchObject({ email: 'nopass@x.com', locale: 'es', passwordChangedAt: null });
      expect(await loadUserProfile(tx, h.services.crypto, '01900000-0000-7000-8000-000000000000')).toBeNull();
      const f = await factorSummary(tx, id);
      expect(f).toEqual({ totp: null, passkeys: 0, recoveryCodesRemaining: 0, recoveryCodesGeneratedAt: null });
      expect(hasStrongFactor(f)).toBe(false);
      expect(hasStrongFactor({ ...f, passkeys: 1 })).toBe(true);
    });
  });
});

describe('sessions', () => {
  it('registers devices, refreshes them and handles every lookup outcome', async () => {
    const userId = await makeUser(h, 'sess@x.com', 'Sess User');
    const now = h.services.now();
    const { token, sessionId } = await withContext(h.services.db, { scope: 'system' }, async (tx) => {
      expect(await upsertDevice(tx, userId, 'web', { ip: null, userAgent: null, deviceUuid: null }, now)).toBeNull();
      const d = crypto.randomUUID();
      const first = await upsertDevice(tx, userId, 'mobile', { ip: '10.0.0.1', userAgent: 'Mozilla (Linux; Android 15)', deviceUuid: d }, now);
      const second = await upsertDevice(tx, userId, 'mobile', { ip: '10.0.0.2', userAgent: 'Mozilla (Linux; Android 15)', deviceUuid: d }, now);
      expect(second).toBe(first);
      await upsertDevice(tx, userId, 'mobile', { ip: null, userAgent: 'AlteraApp CFNetwork Darwin', deviceUuid: crypto.randomUUID() }, now);
      const platforms = await tx.execute<{ platform: string }>(sql`select platform from devices where user_id = ${userId} order by created_at`);
      expect(platforms.rows.map((r) => r.platform)).toEqual(['android', 'ios']);
      return createPendingSession(tx, h.services, { userId, kind: 'web', state: 'pending_mfa', client: { ip: null, userAgent: null, deviceUuid: d } });
    });
    expect(await resolveSessionToken(h.services, '', 'web')).toBeNull();
    expect(await resolveSessionToken(h.services, 'x'.repeat(300), 'web')).toBeNull();
    expect((await resolveSessionToken(h.services, token, 'web'))?.state).toBe('pending_mfa');
    // Activity refreshes last_seen at most once a minute.
    await withContext(h.services.db, { scope: 'system' }, (tx) => tx.update(sessions).set({ state: 'active', idleExpiresAt: new Date(now.getTime() + 3_600_000), absoluteExpiresAt: new Date(now.getTime() + 7_200_000), accessExpiresAt: null }).where(eq(sessions.id, sessionId)));
    h.advance(90_000);
    expect((await resolveSessionToken(h.services, token, 'web'))?.state).toBe('active');
    // Disabled users lose their sessions immediately.
    await withContext(h.services.db, { scope: 'system' }, (tx) => tx.update(users).set({ status: 'disabled' }).where(eq(users.id, userId)));
    expect(await resolveSessionToken(h.services, token, 'web')).toBeNull();
    await withContext(h.services.db, { scope: 'system' }, (tx) => tx.update(users).set({ status: 'active' }).where(eq(users.id, userId)));
    await withContext(h.services.db, { scope: 'system' }, (tx) => tx.update(sessions).set({ state: 'expired' }).where(eq(sessions.id, sessionId)));
    expect(await resolveSessionToken(h.services, token, 'web')).toBeNull();
  });
});

describe('WebAuthn verification failures', () => {
  it('rejects malformed registrations and bad assertions', async () => {
    const cfg = h.services.config;
    await expect(verifyPasskeyRegistration(cfg, { id: 'x', rawId: 'x', type: 'public-key', response: { clientDataJSON: 'e30', attestationObject: 'oA' }, clientExtensionResults: {} } as never, 'c')).rejects.toThrow();
    const a = new SoftwareAuthenticator();
    const opts = await passkeyAuthenticationOptions(cfg, null);
    const assertion = a.authenticate(opts);
    const other = new SoftwareAuthenticator();
    // A signature from another key does not verify.
    const reg = other.register({ challenge: 'Y2hhbA' });
    const { verifyRegistrationResponse } = await import('@simplewebauthn/server');
    const r = await verifyRegistrationResponse({ response: reg as never, expectedChallenge: 'Y2hhbA', expectedOrigin: cfg.webauthn.origins[0]!, expectedRPID: cfg.webauthn.rpId });
    const stored = { credentialId: a.id, publicKey: Buffer.from(r.registrationInfo!.credential.publicKey), signCount: 0, transports: [] };
    expect(await verifyPasskeyAuthentication(cfg, assertion as never, opts.challenge, stored)).toBeNull();
    // A wrong challenge does not verify either.
    expect(await verifyPasskeyAuthentication(cfg, other.authenticate({ challenge: 'b3RoZXI' }) as never, 'Y2hhbA', { ...stored, credentialId: other.id })).toBeNull();
    // The right one does, and a counter that does not move forward is refused.
    const good = other.authenticate({ challenge: 'Y2hhbA' });
    expect(await verifyPasskeyAuthentication(cfg, good as never, 'Y2hhbA', { ...stored, credentialId: other.id })).toBe(3);
    expect(await verifyPasskeyAuthentication(cfg, other.authenticate({ challenge: 'Y2hhbA' }) as never, 'Y2hhbA', { ...stored, credentialId: other.id, signCount: 99 })).toBeNull();
  });
});

describe('permission engine edges', () => {
  it('caches "no founder yet" briefly and drops it on invalidation', async () => {
    const engine = new PermissionEngine(h.services.db, { ttlMs: 1000 });
    expect(await engine.founderId()).toBeNull();
    expect(await engine.founderId()).toBeNull();
    engine.invalidate('*');
    expect(await engine.isFounder('01900000-0000-7000-8000-000000000000')).toBe(false);
    const p = await engine.forUser('01900000-0000-7000-8000-000000000000');
    expect(p.grants).toEqual([]);
    expect(engine.size).toBe(1);
    engine.invalidate('01900000-0000-7000-8000-000000000000');
    expect(engine.size).toBe(0);
  });

  it('own grants restricted to a unit need the target unit', () => {
    expect(grantCovers({ scopeType: 'own', orgId: 'o', clinicId: 'c' }, { kind: 'own', orgId: 'o', ownerUserId: 'u' }, 'u')).toBe(false);
    expect(new UserPermissions('u', false, []).can('team.member.read', { kind: 'platform' })).toBe(false);
  });

  it('validates role templates', () => {
    expect(() => validateRoleTemplates([{ systemKey: 'x', space: 'organization', name: L('a', 'a', 'a'), description: L('a', 'a', 'a'), permissions: [{ key: 'nope.nope.nope', scope: 'organization' }] }])).toThrow(/unknown permission/);
    expect(() => validateRoleTemplates([{ systemKey: 'x', space: 'organization', name: L('a', 'a', 'a'), description: L('a', 'a', 'a'), permissions: [{ key: 'platform.plan.read', scope: 'organization' }] }])).toThrow(/does not allow/);
  });
});

describe('mobile refresh edge cases', () => {
  it('refuses refresh for ended sessions and expired refresh tokens', async () => {
    const { call, signIn, expectCode } = await import('./harness');
    const { actorFromToken } = await import('../src/index');
    await makeUser(h, 'edge@x.com', 'Edge User');
    const web = await signIn(h, 'edge@x.com');
    const mobile = async () => {
      const device = crypto.randomUUID();
      const r = await call<{ accessToken: string }>(h, 'auth.sign_in', { email: 'edge@x.com', password: 'correct horse battery staple 42', client: 'mobile' }, { deviceUuid: device });
      const actor = (await actorFromToken(h.services, r.accessToken, 'mobile'))!;
      h.advance(31_000);
      const done = await call<{ refreshToken: string }>(h, 'auth.mfa.verify', { method: 'totp', code: currentTotp(web.totpSecret!, h.services.now()) }, { session: { token: r.accessToken, actor, userId: actor.userId, totpSecret: null, deviceUuid: device } });
      return { device, refresh: done.refreshToken, sessionId: actor.sessionId };
    };
    const a = await mobile();
    await withContext(h.services.db, { scope: 'system' }, (tx) => tx.update(sessions).set({ state: 'expired' }).where(eq(sessions.id, a.sessionId)));
    await expectCode(call(h, 'auth.token.refresh', { refreshToken: a.refresh }, { deviceUuid: a.device }), 'session_expired');
    const b = await mobile();
    h.advance(h.services.config.session.refreshTokenDays * 86_400_000 + 1_000);
    await expectCode(call(h, 'auth.token.refresh', { refreshToken: b.refresh }, { deviceUuid: b.device }), 'session_expired');
    await expectCode(call(h, 'auth.token.refresh', { refreshToken: 'x'.repeat(43) }, { deviceUuid: b.device }), 'session_expired');
    await expectCode(call(h, 'auth.token.refresh', { refreshToken: b.refresh }), 'device_mismatch');
  });

  it('does not cache permissions computed across an invalidation', async () => {
    const engine = new PermissionEngine(h.services.db);
    const pending = engine.forUser('01900000-0000-7000-8000-000000000001');
    engine.invalidate('*');
    await pending;
    expect(engine.size).toBe(0);
  });
});
