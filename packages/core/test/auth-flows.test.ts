import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mfaTotpFactors, recoveryCodes, users, withContext } from '@af/db';
import { actorFromToken, currentTotp } from '../src/index';
import { SoftwareAuthenticator } from './authenticator';
import { STRONG_PASSWORD, auditCount, call, createHarness, expectCode, makeFounder, makeUser, signIn, stepUp, type Harness, type Session } from './harness';

let h: Harness;
let founder: Session;
let owner: Session;
let orgId: string;
let unitA: string;

const tokenOf = (link: string) => /convite\/([\w-]+)/.exec(link)![1]!;

beforeAll(async () => {
  h = await createHarness('authflows');
  founder = await makeFounder(h);
  const o = await call<{ organizationId: string; clinicIds: string[]; ownerInvitationLink: string }>(h, 'platform.organization.create', { name: 'Clínica Flows', clinics: [{ name: 'Unidade A' }], owner: { email: 'owner@flows.com', displayName: 'Owner Flows' } }, { session: founder });
  orgId = o.organizationId;
  unitA = o.clinicIds[0]!;
  await call(h, 'auth.invitation.accept', { token: tokenOf(o.ownerInvitationLink), displayName: 'Owner Flows', password: STRONG_PASSWORD });
  owner = await signIn(h, 'owner@flows.com');
  await stepUp(h, owner);
});
afterAll(() => h.close());

describe('invitations', () => {
  it('existing accounts accept while signed in as themselves; new accounts need a strong password', async () => {
    await makeUser(h, 'existing@flows.com', 'Existing Person');
    const inv = await call<{ link: string }>(h, 'team.invitation.create', { email: 'existing@flows.com', clinicIds: [unitA], grants: [{ permissionKey: 'org.clinic.read', scopeType: 'clinic', clinicId: unitA }] }, { session: owner, tenant: { orgId } });
    const info = await call<{ existingAccount: boolean }>(h, 'auth.invitation.get', { token: tokenOf(inv.link) });
    expect(info.existingAccount).toBe(true);
    const err = await expectCode(call(h, 'auth.invitation.accept', { token: tokenOf(inv.link) }), 'unauthenticated');
    expect(err.details).toEqual({ existingAccount: true });
    const other = await signIn(h, 'owner@flows.com', STRONG_PASSWORD, { totpSecret: owner.totpSecret });
    await expectCode(call(h, 'auth.invitation.accept', { token: tokenOf(inv.link) }, { session: other }), 'unauthenticated');
    const me = await signIn(h, 'existing@flows.com');
    const r = await call<{ state: string; organizationId: string }>(h, 'auth.invitation.accept', { token: tokenOf(inv.link) }, { session: me });
    expect(r).toMatchObject({ state: 'active', organizationId: orgId });
    const s = await call<{ memberships: { organizationId: string }[]; grants: { key: string }[] }>(h, 'auth.session.get', {}, { session: me });
    expect(s.memberships.map((m) => m.organizationId)).toEqual([orgId]);
    expect(s.grants.map((g) => g.key)).toEqual(['org.clinic.read']);

    const inv2 = await call<{ link: string }>(h, 'team.invitation.create', { email: 'new@flows.com', clinicIds: [] }, { session: owner, tenant: { orgId } });
    await expectCode(call(h, 'auth.invitation.accept', { token: tokenOf(inv2.link) }), 'validation_failed');
    await expectCode(call(h, 'auth.invitation.accept', { token: tokenOf(inv2.link), displayName: 'New Person', password: 'short' }), 'password_weak');
    await expectCode(call(h, 'auth.invitation.get', { token: 'x'.repeat(43) }), 'invitation_invalid');
  });

  it('skips invitation grants the inviter no longer holds when the invitation is accepted', async () => {
    const roles = await call<{ items: { id: string; systemKey: string | null }[] }>(h, 'team.role.list', {}, { session: owner, tenant: { orgId } });
    const mgr = await call<{ link: string }>(h, 'team.invitation.create', { email: 'mgr@flows.com', clinicIds: [unitA], roleId: roles.items.find((r) => r.systemKey === 'unit_manager')!.id }, { session: owner, tenant: { orgId } });
    await call(h, 'auth.invitation.accept', { token: tokenOf(mgr.link), displayName: 'Manager Flows', password: STRONG_PASSWORD });
    const manager = await signIn(h, 'mgr@flows.com');
    await stepUp(h, manager);
    const inv = await call<{ link: string }>(h, 'team.invitation.create', { email: 'late@flows.com', clinicIds: [unitA], grants: [{ permissionKey: 'org.audit.read', scopeType: 'clinic', clinicId: unitA }] }, { session: manager, tenant: { orgId, clinicId: unitA } });
    const member = await call<{ grants: { id: string; key: string }[] }>(h, 'team.member.get', { userId: manager.userId }, { session: owner, tenant: { orgId } });
    await call(h, 'team.grant.revoke', { grantId: member.grants.find((g) => g.key === 'org.audit.read')!.id, reason: 'no longer needed' }, { session: owner, tenant: { orgId } });
    await call(h, 'auth.invitation.accept', { token: tokenOf(inv.link), displayName: 'Late Person', password: STRONG_PASSWORD });
    expect(await auditCount(h, { action: 'team.invitation.grants_skipped', outcome: 'denied' })).toBe(1);
  });

  it('validates grant shapes per space', async () => {
    await makeUser(h, 'shape@flows.com', 'Shape Person');
    await expectCode(call(h, 'team.invitation.create', { email: 'p1@flows.com', grants: [{ permissionKey: 'org.clinic.read', scopeType: 'platform' }] }, { session: owner, tenant: { orgId } }), 'cannot_grant');
    await expectCode(call(h, 'team.invitation.create', { email: 'p2@flows.com', grants: [{ permissionKey: 'org.clinic.read', scopeType: 'clinic' }] }, { session: owner, tenant: { orgId } }), 'validation_failed');
    await expectCode(call(h, 'team.invitation.create', { email: 'p3@flows.com', clinicIds: ['01900000-0000-7000-8000-000000000999'] }, { session: owner, tenant: { orgId } }), 'validation_failed');
    await expectCode(call(h, 'team.invitation.create', { email: 'p4@flows.com', grants: [{ permissionKey: 'platform.plan.read', scopeType: 'organization' }] }, { session: founder }), 'validation_failed');
    await expectCode(call(h, 'team.invitation.create', { email: 'not-an-email' }, { session: owner, tenant: { orgId } }), 'validation_failed');
  });
});

describe('password reset branches', () => {
  it('works with a recovery code and with a passkey; refuses accounts that never set up 2FA', async () => {
    await makeUser(h, 'reset@flows.com', 'Reset Person');
    const s = await signIn(h, 'reset@flows.com');
    await stepUp(h, s);
    const { codes } = await call<{ codes: string[] }>(h, 'account.security.recovery_codes_regenerate', {}, { session: s });
    const linkToken = async (email: string) => {
      await call(h, 'auth.password_reset.request', { email });
      return /redefinir-senha\/([\w-]+)/.exec(h.mailer.last('password_reset')!.text)![1]!;
    };
    let token = await linkToken('reset@flows.com');
    await call(h, 'auth.password_reset.complete', { token, password: 'Recovered with a code 1', method: 'recovery_code', code: codes[1] });

    const authr = new SoftwareAuthenticator();
    const s2 = await signIn(h, 'reset@flows.com', 'Recovered with a code 1', { totpSecret: s.totpSecret });
    await stepUp(h, s2);
    const reg = await call<{ options: { challenge: string } }>(h, 'account.security.passkey_options', {}, { session: s2 });
    await call(h, 'account.security.passkey_add', { response: authr.register(reg.options), name: 'Key' }, { session: s2 });
    token = await linkToken('reset@flows.com');
    const info = await call<{ methods: string[]; passkeyOptions: { challengeId: string; options: { challenge: string } } }>(h, 'auth.password_reset.info', { token });
    expect(info.methods).toEqual(['totp', 'webauthn', 'recovery_code']);
    await expectCode(call(h, 'auth.password_reset.complete', { token, password: 'Recovered with a key 22', method: 'webauthn' }), 'mfa_invalid_code');
    const p = await call<{ methods: string[]; passkeyOptions: { challengeId: string; options: { challenge: string } } }>(h, 'auth.password_reset.info', { token });
    await call(h, 'auth.password_reset.complete', { token, password: 'Recovered with a key 22', method: 'webauthn', challengeId: p.passkeyOptions.challengeId, response: authr.authenticate(p.passkeyOptions.options) });

    const id = await makeUser(h, 'nofactor@flows.com', 'No Factor');
    const t3 = await linkToken('nofactor@flows.com');
    const i3 = await call<{ methods: string[]; passkeyOptions: unknown }>(h, 'auth.password_reset.info', { token: t3 });
    expect(i3).toMatchObject({ methods: [], passkeyOptions: null });
    await expectCode(call(h, 'auth.password_reset.complete', { token: t3, password: 'Whatever strong pass 1', method: 'totp', code: '123456' }), 'mfa_setup_required');
    await withContext(h.services.db, { scope: 'system' }, (tx) => tx.update(users).set({ status: 'disabled' }).where(eq(users.id, id)));
    const before = h.mailer.sent.length;
    await call(h, 'auth.password_reset.request', { email: 'nofactor@flows.com' });
    await call(h, 'auth.password_reset.request', { email: 'not an email' });
    expect(h.mailer.sent.length).toBe(before);
  });
});

describe('mobile enrollment and pending sessions', () => {
  it('enrolls TOTP from the app and receives device-bound tokens; pending sessions see no memberships', async () => {
    await makeUser(h, 'mobile@flows.com', 'Mobile Person');
    const device = crypto.randomUUID();
    const r = await call<{ accessToken: string; state: string }>(h, 'auth.sign_in', { email: 'mobile@flows.com', password: STRONG_PASSWORD, client: 'mobile' }, { deviceUuid: device });
    expect(r.state).toBe('mfa_setup_required');
    const actor = (await actorFromToken(h.services, r.accessToken, 'mobile'))!;
    const pending: Session = { token: r.accessToken, actor, userId: actor.userId, totpSecret: null, deviceUuid: device };
    const me = await call<{ state: string; memberships: unknown[]; grants: unknown[]; stepUpValidUntil: string | null }>(h, 'auth.session.get', {}, { session: pending });
    expect(me).toMatchObject({ state: 'pending_mfa_setup', memberships: [], grants: [], stepUpValidUntil: null });
    await expectCode(call(h, 'auth.enroll.totp_confirm', { factorId: '01900000-0000-7000-8000-000000000123', code: '123456' }, { session: pending }), 'not_found');
    const setup = await call<{ factorId: string; secret: string }>(h, 'auth.enroll.totp_start', {}, { session: pending });
    await expectCode(call(h, 'auth.enroll.totp_confirm', { factorId: setup.factorId, code: '000000' }, { session: pending }), 'mfa_invalid_code');
    h.advance(31_000);
    const done = await call<{ accessToken: string; refreshToken: string; recoveryCodes: string[] }>(h, 'auth.enroll.totp_confirm', { factorId: setup.factorId, code: currentTotp(setup.secret, h.services.now()) }, { session: pending });
    expect(done.refreshToken).toBeTruthy();
    expect(done.recoveryCodes).toHaveLength(10);
    // The enrollment step cannot be replayed on an active session.
    await expectCode(call(h, 'auth.enroll.totp_start', {}, { session: pending }), 'unauthenticated');
  });

  it('an account whose factors were reset must enroll again', async () => {
    const id = await makeUser(h, 'reset2@flows.com', 'Reset Two');
    await signIn(h, 'reset2@flows.com');
    await withContext(h.services.db, { scope: 'system', userId: id }, async (tx) => {
      await tx.delete(mfaTotpFactors).where(eq(mfaTotpFactors.userId, id));
      await tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, id));
    });
    const r = await call<{ state: string }>(h, 'auth.sign_in', { email: 'reset2@flows.com', password: STRONG_PASSWORD });
    expect(r.state).toBe('mfa_setup_required');
  });
});

describe('account edge cases', () => {
  it('refuses acting on someone else’s sessions, devices and passkeys', async () => {
    await makeUser(h, 'edge@flows.com', 'Edge Person');
    const s = await signIn(h, 'edge@flows.com');
    await stepUp(h, s);
    const ghost = '01900000-0000-7000-8000-000000000777';
    await expectCode(call(h, 'account.session.revoke', { sessionId: owner.actor.sessionId }, { session: s }), 'not_found');
    await expectCode(call(h, 'account.device.forget', { deviceId: ghost }, { session: s }), 'not_found');
    await expectCode(call(h, 'account.security.passkey_rename', { passkeyId: ghost, name: 'x' }, { session: s }), 'not_found');
    const authr = new SoftwareAuthenticator();
    const reg = await call<{ options: { challenge: string } }>(h, 'account.security.passkey_options', {}, { session: s });
    await call(h, 'account.security.passkey_add', { response: authr.register(reg.options), name: 'Key' }, { session: s });
    await expectCode(call(h, 'account.security.passkey_remove', { passkeyId: ghost }, { session: s }), 'not_found');
    // With a passkey in place, the authenticator app can be removed.
    await call(h, 'account.security.totp_remove', {}, { session: s });
    const sec = await call<{ totp: unknown; passkeys: unknown[] }>(h, 'account.security.get', {}, { session: s });
    expect(sec).toMatchObject({ totp: null });
    const r = await call<{ signedOutSessions: number }>(h, 'account.security.password_change', { currentPassword: STRONG_PASSWORD, newPassword: 'Another strong passphrase 7', signOutOtherSessions: false }, { session: s });
    expect(r.signedOutSessions).toBe(0);
    const out = await call(h, 'account.session.revoke', { sessionId: s.actor.sessionId }, { session: s });
    expect(out.__effects.session).toBe('clear');
    const rows = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute(sql`select 1`));
    expect(rows.rows).toHaveLength(1);
  });
});
