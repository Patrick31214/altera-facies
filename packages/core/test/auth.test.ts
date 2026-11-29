import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sessions, users, withContext } from '@af/db';
import { actorFromToken, csrfTokenFor, currentTotp, verifyCsrfToken } from '../src/index';
import { SoftwareAuthenticator } from './authenticator';
import { STRONG_PASSWORD, auditCount, call, createHarness, expectCode, makeFounder, makeUser, signIn, stepUp, type Harness, type Session } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await createHarness('auth');
});
afterAll(() => h.close());

describe('password sign-in', () => {
  it('forces 2FA setup for a new account, then issues an active session', async () => {
    await makeUser(h, 'ana@clinica.com.br', 'Ana Lopes');
    const s = await signIn(h, 'ana@clinica.com.br');
    expect(s.actor.sessionState).toBe('active');
    const me = await call<{ user: { email: string; isFounder: boolean }; state: string; csrfToken: string }>(h, 'auth.session.get', {}, { session: s });
    expect(me.user.email).toBe('ana@clinica.com.br');
    expect(me.user.isFounder).toBe(false);
    expect(verifyCsrfToken(h.services.config.secretKey, s.actor.sessionId, me.csrfToken)).toBe(true);
    expect(verifyCsrfToken(h.services.config.secretKey, s.actor.sessionId, 'forged')).toBe(false);
    expect(verifyCsrfToken(h.services.config.secretKey, s.actor.sessionId, null)).toBe(false);
    expect(csrfTokenFor(h.services.config.secretKey, s.actor.sessionId)).toBe(me.csrfToken);
  });

  it('a pending session cannot use the app', async () => {
    await makeUser(h, 'pending@clinica.com.br', 'Pending Person');
    const r = await call(h, 'auth.sign_in', { email: 'pending@clinica.com.br', password: STRONG_PASSWORD });
    const eff = r.__effects.session;
    if (!eff || eff === 'clear') throw new Error('no session');
    const actor = (await actorFromToken(h.services, eff.token, 'web'))!;
    const pending: Session = { token: eff.token, actor, userId: actor.userId, totpSecret: null, deviceUuid: r.__effects.deviceUuid! };
    await expectCode(call(h, 'account.profile.get', {}, { session: pending }), 'mfa_setup_required');
    await expectCode(call(h, 'auth.mfa.verify', { method: 'totp', code: '123456' }, { session: pending }), 'session_expired');
  });

  it('refuses wrong passwords and unknown e-mails with the same error, and audits both', async () => {
    await makeUser(h, 'bia@clinica.com.br', 'Bia Santos');
    await expectCode(call(h, 'auth.sign_in', { email: 'bia@clinica.com.br', password: 'wrong password here' }), 'invalid_credentials');
    await expectCode(call(h, 'auth.sign_in', { email: 'nobody@clinica.com.br', password: 'wrong password here' }), 'invalid_credentials');
    await expectCode(call(h, 'auth.sign_in', { email: 'not-an-email', password: 'x' }), 'invalid_credentials');
    expect(await auditCount(h, { action: 'auth.sign_in', outcome: 'failure' })).toBeGreaterThanOrEqual(3);
  });

  it('locks an account after repeated failures, but never the Founder', async () => {
    const id = await makeUser(h, 'lock@clinica.com.br', 'Lock Test');
    for (let i = 0; i < h.services.config.lockout.maxAttempts; i++) {
      await expectCode(call(h, 'auth.sign_in', { email: 'lock@clinica.com.br', password: 'nope nope nope' }), 'invalid_credentials');
    }
    await expectCode(call(h, 'auth.sign_in', { email: 'lock@clinica.com.br', password: STRONG_PASSWORD }), 'account_locked');
    const [u] = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.select().from(users).where(eq(users.id, id)));
    expect(u?.lockedUntil).toBeInstanceOf(Date);

    const founder = await makeFounder(h, 'patrick@founder.dev');
    for (let i = 0; i < h.services.config.lockout.maxAttempts + 2; i++) {
      await expectCode(call(h, 'auth.sign_in', { email: 'patrick@founder.dev', password: 'nope nope nope' }), 'invalid_credentials');
    }
    const again = await signIn(h, 'patrick@founder.dev', STRONG_PASSWORD, { totpSecret: founder.totpSecret });
    expect(again.actor.isFounder).toBe(true);
  });

  it('refuses disabled accounts after a correct password', async () => {
    const id = await makeUser(h, 'off@clinica.com.br', 'Off Person');
    await withContext(h.services.db, { scope: 'system' }, (tx) => tx.update(users).set({ status: 'disabled' }).where(eq(users.id, id)));
    await expectCode(call(h, 'auth.sign_in', { email: 'off@clinica.com.br', password: STRONG_PASSWORD }), 'account_disabled');
  });
});

describe('second factor', () => {
  let s: Session;
  beforeAll(async () => {
    await makeUser(h, 'carla@clinica.com.br', 'Carla Nunes');
    s = await signIn(h, 'carla@clinica.com.br');
  });

  it('rejects a replayed TOTP code', async () => {
    const r = await call(h, 'auth.sign_in', { email: 'carla@clinica.com.br', password: STRONG_PASSWORD });
    const eff = r.__effects.session as { token: string };
    const actor = (await actorFromToken(h.services, eff.token, 'web'))!;
    const pending: Session = { token: eff.token, actor, userId: actor.userId, totpSecret: null, deviceUuid: 'x' };
    // The enrollment step was already used: the same step must be refused.
    const code = currentTotp(s.totpSecret!, h.services.now());
    await expectCode(call(h, 'auth.mfa.verify', { method: 'totp', code }, { session: pending }), 'mfa_invalid_code');
    h.advance(31_000);
    const ok = await call<{ state: string }>(h, 'auth.mfa.verify', { method: 'totp', code: currentTotp(s.totpSecret!, h.services.now()) }, { session: pending });
    expect(ok.state).toBe('active');
  });

  it('ends the pending session after too many wrong codes', async () => {
    const r = await call(h, 'auth.sign_in', { email: 'carla@clinica.com.br', password: STRONG_PASSWORD });
    const eff = r.__effects.session as { token: string };
    const actor = (await actorFromToken(h.services, eff.token, 'web'))!;
    const pending: Session = { token: eff.token, actor, userId: actor.userId, totpSecret: null, deviceUuid: 'x' };
    for (let i = 0; i < h.services.config.lockout.maxMfaAttempts; i++) {
      await expectCode(call(h, 'auth.mfa.verify', { method: 'totp', code: '000000' }, { session: pending }), 'mfa_invalid_code');
    }
    expect(await actorFromToken(h.services, eff.token, 'web')).toBeNull();
  });

  it('accepts each recovery code once', async () => {
    await stepUp(h, s);
    const { codes } = await call<{ codes: string[] }>(h, 'account.security.recovery_codes_regenerate', {}, { session: s });
    expect(codes).toHaveLength(10);
    expect(h.mailer.last('security_notice')?.to).toBe('carla@clinica.com.br');
    const pendingFor = async () => {
      const r = await call(h, 'auth.sign_in', { email: 'carla@clinica.com.br', password: STRONG_PASSWORD });
      const eff = r.__effects.session as { token: string };
      const actor = (await actorFromToken(h.services, eff.token, 'web'))!;
      return { token: eff.token, actor, userId: actor.userId, totpSecret: null, deviceUuid: 'x' } as Session;
    };
    const p1 = await pendingFor();
    const ok = await call<{ state: string }>(h, 'auth.mfa.verify', { method: 'recovery_code', code: codes[0]!.toLowerCase() }, { session: p1 });
    expect(ok.state).toBe('active');
    const p2 = await pendingFor();
    await expectCode(call(h, 'auth.mfa.verify', { method: 'recovery_code', code: codes[0]! }, { session: p2 }), 'mfa_invalid_code');
  });

  it('step-up is required for sensitive security changes and expires', async () => {
    h.advance(h.services.config.session.stepUpMinutes * 60_000 + 1_000);
    await expectCode(call(h, 'account.security.totp_setup', {}, { session: s }), 'step_up_required');
    await expectCode(call(h, 'auth.step_up', { method: 'totp', code: '000000' }, { session: s }), 'mfa_invalid_code');
    await stepUp(h, s);
    const setup = await call<{ factorId: string; secret: string }>(h, 'account.security.totp_setup', {}, { session: s });
    await expectCode(call(h, 'account.security.totp_confirm', { factorId: setup.factorId, code: '000000' }, { session: s }), 'mfa_invalid_code');
    h.advance(31_000);
    await call(h, 'account.security.totp_confirm', { factorId: setup.factorId, code: currentTotp(setup.secret, h.services.now()) }, { session: s });
    s.totpSecret = setup.secret;
    const sec = await call<{ totp: unknown; recoveryCodes: { remaining: number } }>(h, 'account.security.get', {}, { session: s });
    expect(sec.totp).not.toBeNull();
    // The only strong factor cannot be removed: 2FA can never be turned off.
    await stepUp(h, s);
    await expectCode(call(h, 'account.security.totp_remove', {}, { session: s }), 'last_factor');
  });
});

describe('passkeys', () => {
  const authr = new SoftwareAuthenticator();
  beforeAll(async () => {
    await makeUser(h, 'dani@clinica.com.br', 'Dani Prado');
  });

  it('enrolls a passkey as the forced second factor', async () => {
    const r = await call(h, 'auth.sign_in', { email: 'dani@clinica.com.br', password: STRONG_PASSWORD });
    const eff = r.__effects.session as { token: string };
    const actor = (await actorFromToken(h.services, eff.token, 'web'))!;
    const pending: Session = { token: eff.token, actor, userId: actor.userId, totpSecret: null, deviceUuid: r.__effects.deviceUuid! };
    const { options } = await call<{ options: { challenge: string } }>(h, 'auth.enroll.passkey_options', {}, { session: pending });
    const done = await call<{ state: string; recoveryCodes: string[] }>(h, 'auth.enroll.passkey_verify', { response: authr.register(options), name: 'MacBook' }, { session: pending });
    expect(done.state).toBe('active');
    expect(done.recoveryCodes).toHaveLength(10);
    const eff2 = done.__effects.session as { token: string };
    expect(await actorFromToken(h.services, eff2.token, 'web')).not.toBeNull();
  });

  it('signs in passwordless with the passkey and refuses a cloned authenticator', async () => {
    const { challengeId, options } = await call<{ challengeId: string; options: { challenge: string } }>(h, 'auth.passkey.options', {});
    const res = await call<{ state: string }>(h, 'auth.passkey.sign_in', { challengeId, response: authr.authenticate(options), client: 'web' });
    expect(res.state).toBe('active');
    // The same challenge cannot be used twice.
    await expectCode(call(h, 'auth.passkey.sign_in', { challengeId, response: authr.authenticate(options), client: 'web' }), 'invalid_credentials');
    authr.rollback();
    const again = await call<{ challengeId: string; options: { challenge: string } }>(h, 'auth.passkey.options', {});
    await expectCode(call(h, 'auth.passkey.sign_in', { challengeId: again.challengeId, response: authr.authenticate(again.options), client: 'web' }), 'invalid_credentials');
  });

  it('uses the passkey as the second factor after a password and for step-up', async () => {
    const fresh = new SoftwareAuthenticator();
    await makeUser(h, 'eli@clinica.com.br', 'Eli Costa');
    const r = await call(h, 'auth.sign_in', { email: 'eli@clinica.com.br', password: STRONG_PASSWORD });
    const eff = r.__effects.session as { token: string };
    const actor = (await actorFromToken(h.services, eff.token, 'web'))!;
    const pending: Session = { token: eff.token, actor, userId: actor.userId, totpSecret: null, deviceUuid: 'x' };
    const reg = await call<{ options: { challenge: string } }>(h, 'auth.enroll.passkey_options', {}, { session: pending });
    const enrolled = await call(h, 'auth.enroll.passkey_verify', { response: fresh.register(reg.options), name: 'iPhone' }, { session: pending });
    const active = enrolled.__effects.session as { token: string };
    const sess: Session = { token: active.token, actor: (await actorFromToken(h.services, active.token, 'web'))!, userId: actor.userId, totpSecret: null, deviceUuid: 'x' };

    const r2 = await call<{ methods: string[] }>(h, 'auth.sign_in', { email: 'eli@clinica.com.br', password: STRONG_PASSWORD });
    expect(r2.methods).toEqual(['webauthn', 'recovery_code']);
    const eff2 = r2.__effects.session as { token: string };
    const p2: Session = { token: eff2.token, actor: (await actorFromToken(h.services, eff2.token, 'web'))!, userId: actor.userId, totpSecret: null, deviceUuid: 'x' };
    const opt = await call<{ challengeId: string; options: { challenge: string } }>(h, 'auth.mfa.passkey_options', {}, { session: p2 });
    const ok = await call<{ state: string }>(h, 'auth.mfa.passkey_verify', { challengeId: opt.challengeId, response: fresh.authenticate(opt.options) }, { session: p2 });
    expect(ok.state).toBe('active');

    h.advance(h.services.config.session.stepUpMinutes * 60_000 + 1_000);
    const su = await call<{ challengeId: string; options: { challenge: string } }>(h, 'auth.step_up.passkey_options', {}, { session: sess });
    await call(h, 'auth.step_up', { method: 'webauthn', challengeId: su.challengeId, response: fresh.authenticate(su.options) }, { session: sess });
    const sec = await call<{ passkeys: { id: string }[] }>(h, 'account.security.get', {}, { session: sess });
    expect(sec.passkeys).toHaveLength(1);
    await call(h, 'account.security.passkey_rename', { passkeyId: sec.passkeys[0]!.id, name: 'iPhone de Eli' }, { session: sess });
    await expectCode(call(h, 'account.security.passkey_remove', { passkeyId: sec.passkeys[0]!.id }, { session: sess }), 'last_factor');
    // A second passkey makes removal possible.
    const other = new SoftwareAuthenticator();
    const ro = await call<{ options: { challenge: string } }>(h, 'account.security.passkey_options', {}, { session: sess });
    await call(h, 'account.security.passkey_add', { response: other.register(ro.options), name: 'YubiKey' }, { session: sess });
    await call(h, 'account.security.passkey_remove', { passkeyId: sec.passkeys[0]!.id }, { session: sess });
  });
});

describe('sessions, devices and mobile tokens', () => {
  it('lists sessions and revokes them remotely', async () => {
    await makeUser(h, 'fabi@clinica.com.br', 'Fabi Rocha');
    const a = await signIn(h, 'fabi@clinica.com.br');
    const b = await signIn(h, 'fabi@clinica.com.br', STRONG_PASSWORD, { totpSecret: a.totpSecret });
    const list = await call<{ sessions: { id: string; current: boolean }[]; devices: { id: string }[] }>(h, 'account.session.list', {}, { session: a });
    expect(list.sessions.length).toBe(2);
    expect(list.sessions.filter((x) => x.current)).toHaveLength(1);
    expect(list.devices.length).toBe(2);
    await call(h, 'account.session.revoke', { sessionId: b.actor.sessionId }, { session: a });
    expect(await actorFromToken(h.services, b.token, 'web')).toBeNull();
    const c = await signIn(h, 'fabi@clinica.com.br', STRONG_PASSWORD, { totpSecret: a.totpSecret });
    const r = await call<{ revoked: number }>(h, 'account.session.revoke_others', {}, { session: a });
    expect(r.revoked).toBe(1);
    expect(await actorFromToken(h.services, c.token, 'web')).toBeNull();
    const dev = await call<{ devices: { id: string; current: boolean }[] }>(h, 'account.session.list', {}, { session: a });
    const mine = dev.devices.find((d) => d.current)!;
    const out = await call(h, 'account.device.forget', { deviceId: mine.id }, { session: a });
    expect(out.__effects.session).toBe('clear');
    expect(await actorFromToken(h.services, a.token, 'web')).toBeNull();
  });

  it('expires idle web sessions', async () => {
    await makeUser(h, 'idle@clinica.com.br', 'Idle Person');
    const s = await signIn(h, 'idle@clinica.com.br');
    h.advance(h.services.config.session.webIdleMinutes * 60_000 + 60_000);
    expect(await actorFromToken(h.services, s.token, 'web')).toBeNull();
  });

  it('rotates device-bound refresh tokens and revokes the session on reuse', async () => {
    await makeUser(h, 'mob@clinica.com.br', 'Mob User');
    const web = await signIn(h, 'mob@clinica.com.br');
    const device = crypto.randomUUID();
    const r = await call<{ accessToken: string }>(h, 'auth.sign_in', { email: 'mob@clinica.com.br', password: STRONG_PASSWORD, client: 'mobile' }, { deviceUuid: device });
    await expectCode(call(h, 'auth.sign_in', { email: 'mob@clinica.com.br', password: STRONG_PASSWORD, client: 'mobile' }), 'bad_request');
    const pActor = (await actorFromToken(h.services, r.accessToken, 'mobile'))!;
    h.advance(31_000);
    const active = await call<{ accessToken: string; refreshToken: string }>(
      h,
      'auth.mfa.verify',
      { method: 'totp', code: currentTotp(web.totpSecret!, h.services.now()) },
      { session: { token: r.accessToken, actor: pActor, userId: pActor.userId, totpSecret: null, deviceUuid: device } },
    );
    expect(active.refreshToken).toBeTruthy();
    expect(await actorFromToken(h.services, active.accessToken, 'mobile')).not.toBeNull();
    // A web lookup of a mobile token finds nothing.
    expect(await actorFromToken(h.services, active.accessToken, 'web')).toBeNull();
    await expectCode(call(h, 'auth.token.refresh', { refreshToken: active.refreshToken }, { deviceUuid: crypto.randomUUID() }), 'device_mismatch');
    const next = await call<{ accessToken: string; refreshToken: string }>(h, 'auth.token.refresh', { refreshToken: active.refreshToken }, { deviceUuid: device });
    expect(next.refreshToken).not.toBe(active.refreshToken);
    // Access tokens expire after 15 minutes; refresh keeps the session alive.
    h.advance(16 * 60_000);
    expect(await actorFromToken(h.services, next.accessToken, 'mobile')).toBeNull();
    // Re-using the consumed refresh token revokes the whole session.
    await expectCode(call(h, 'auth.token.refresh', { refreshToken: active.refreshToken }, { deviceUuid: device }), 'session_expired');
    await expectCode(call(h, 'auth.token.refresh', { refreshToken: next.refreshToken }, { deviceUuid: device }), 'session_expired');
  });

  it('signs out', async () => {
    await makeUser(h, 'bye@clinica.com.br', 'Bye Person');
    const s = await signIn(h, 'bye@clinica.com.br');
    const r = await call(h, 'auth.sign_out', {}, { session: s });
    expect(r.__effects.session).toBe('clear');
    expect(await actorFromToken(h.services, s.token, 'web')).toBeNull();
  });
});

describe('password reset (still requires the second factor)', () => {
  it('resets with the link and a TOTP code, then ends every session', async () => {
    await makeUser(h, 'gil@clinica.com.br', 'Gil Alves');
    const s = await signIn(h, 'gil@clinica.com.br');
    await call(h, 'auth.password_reset.request', { email: 'gil@clinica.com.br' });
    await call(h, 'auth.password_reset.request', { email: 'ghost@clinica.com.br' });
    const mail = h.mailer.last('password_reset')!;
    expect(mail.to).toBe('gil@clinica.com.br');
    const token = /redefinir-senha\/([\w-]+)/.exec(mail.text)![1]!;
    const info = await call<{ methods: string[] }>(h, 'auth.password_reset.info', { token });
    expect(info.methods).toContain('totp');
    await expectCode(call(h, 'auth.password_reset.complete', { token, password: 'Another strong pass 99', method: 'totp', code: '000000' }), 'mfa_invalid_code');
    h.advance(31_000);
    await expectCode(
      call(h, 'auth.password_reset.complete', { token, password: 'short', method: 'totp', code: currentTotp(s.totpSecret!, h.services.now()) }),
      'password_weak',
    );
    h.advance(31_000);
    await call(h, 'auth.password_reset.complete', { token, password: 'Another strong pass 99', method: 'totp', code: currentTotp(s.totpSecret!, h.services.now()) });
    expect(await actorFromToken(h.services, s.token, 'web')).toBeNull();
    await expectCode(call(h, 'auth.password_reset.info', { token }), 'token_invalid');
    const again = await signIn(h, 'gil@clinica.com.br', 'Another strong pass 99', { totpSecret: s.totpSecret });
    expect(again.actor.sessionState).toBe('active');
    // Change password (requires current password and step-up).
    await stepUp(h, again);
    await expectCode(call(h, 'account.security.password_change', { currentPassword: 'wrong', newPassword: 'A brand new passphrase 1' }, { session: again }), 'invalid_credentials');
    await expectCode(call(h, 'account.security.password_change', { currentPassword: 'Another strong pass 99', newPassword: 'gil@clinica.com.br123' }, { session: again }), 'password_weak');
    const r = await call<{ signedOutSessions: number }>(h, 'account.security.password_change', { currentPassword: 'Another strong pass 99', newPassword: 'A brand new passphrase 1' }, { session: again });
    expect(r.signedOutSessions).toBe(0);
  });

  it('expired links are refused', async () => {
    await makeUser(h, 'exp@clinica.com.br', 'Exp Person');
    await call(h, 'auth.password_reset.request', { email: 'exp@clinica.com.br' });
    const token = /redefinir-senha\/([\w-]+)/.exec(h.mailer.last('password_reset')!.text)![1]!;
    h.advance(h.services.config.passwordResetMinutes * 60_000 + 1);
    await expectCode(call(h, 'auth.password_reset.info', { token }), 'token_invalid');
  });
});

describe('profile', () => {
  it('reads and updates the own profile with audit', async () => {
    await makeUser(h, 'hel@clinica.com.br', 'Helena');
    const s = await signIn(h, 'hel@clinica.com.br');
    await call(h, 'account.profile.update', { displayName: 'Helena Duarte', locale: 'en', timeZone: 'America/Manaus' }, { session: s });
    const p = await call<{ displayName: string; locale: string; timeZone: string }>(h, 'account.profile.get', {}, { session: s });
    expect(p).toMatchObject({ displayName: 'Helena Duarte', locale: 'en', timeZone: 'America/Manaus' });
    await expectCode(call(h, 'account.profile.update', { timeZone: 'Mars/Olympus' }, { session: s }), 'validation_failed');
    expect(await auditCount(h, { action: 'account.profile.update' })).toBe(1);
    const rows = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute(sql`select count(*)::int as n from sessions where user_id = ${s.userId}`));
    expect(Number((rows.rows[0] as { n: number }).n)).toBeGreaterThan(0);
    void sessions;
  });
});
