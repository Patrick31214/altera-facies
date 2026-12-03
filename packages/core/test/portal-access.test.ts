import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext } from '@af/db';
import { PORTAL_POLICY, resolvePortalSession } from '../src/index';
import { requirePatient } from '../src/domain/portal/sessions';
import { SoftwareAuthenticator } from './authenticator';
import { clinicFixture, type ClinicFixture } from './clinic-fixture';
import { auditCount, call, createHarness, expectCode, makeFounder, stepUp, type Harness, type Session } from './harness';
import { asPatient, freshIp, invitedAndSignedIn, lastEmailCode, lastInviteToken, portalCall, portalPatient } from './portal-fixture';

let h: Harness;
let c: ClinicFixture;
let pro: Session;
let pro2: Session;
let rec: Session;
let fin: Session;
let mgr: Session;

type Access = { status: string; contacts: { id: string; kind: string; channel: string }[]; inviteChannel: string | null; invitedBy: string | null; revokeReason: string | null };
const db = <T>(fn: Parameters<typeof withContext<T>>[2]) => withContext(h.services.db, { scope: 'system' }, fn);

beforeAll(async () => {
  h = await createHarness('portalaccess');
  const founder = await makeFounder(h);
  c = await clinicFixture(h, { founder, name: 'Clínica Aurora' });
  pro = await c.member('professional', 'pro@portal.test', 'Dra. Paula');
  pro2 = await c.member('professional', 'pro2@portal.test', 'Dr. Otávio');
  rec = await c.member('reception', 'rec@portal.test', 'Rita');
  fin = await c.member('finance', 'fin@portal.test', 'Fábio');
  mgr = await c.member('unit_manager', 'mgr@portal.test', 'Gerente Carla');
});
afterAll(() => h.close());

describe('who may see, invite and revoke (law 4: default deny, server-enforced)', () => {
  it('reception sees and invites; finance sees nothing; revoking needs the permission and a fresh step-up', async () => {
    const p = await portalPatient(h, c, { name: 'Helena Prado', email: 'helena@portal.test', phone: '+55 11 98765-4321', by: rec });
    const view = await call<Access>(h, 'portal.access.get', { patientId: p.patientId }, { session: rec, tenant: c.tenant });
    expect(view.status).toBe('none');
    expect(view.contacts.map((x) => x.channel).sort()).toEqual(['email', 'whatsapp']);
    await expectCode(call(h, 'portal.access.get', { patientId: p.patientId }, { session: fin, tenant: c.tenant }), 'permission_denied');
    await expectCode(call(h, 'portal.access.invite', { patientId: p.patientId, contactId: p.emailContactId }, { session: fin, tenant: c.tenant }), 'permission_denied');
    expect(await auditCount(h, { action: 'portal.access.invite', outcome: 'denied' })).toBe(1);

    const invited = await call<Access>(h, 'portal.access.invite', { patientId: p.patientId, contactId: p.emailContactId }, { session: rec, tenant: c.tenant });
    expect(invited).toMatchObject({ status: 'invited', inviteChannel: 'email', invitedBy: 'Rita' });
    expect(h.mailer.last('invitation')).toMatchObject({ to: 'helena@portal.test', subject: expect.stringContaining('Centro') });
    expect(await auditCount(h, { action: 'portal.access.invite', outcome: 'success' })).toBe(1);

    await expectCode(call(h, 'portal.access.revoke', { patientId: p.patientId, reason: 'Pedido da paciente' }, { session: rec, tenant: c.tenant }), 'permission_denied');
    h.advance(11 * 60_000);
    await expectCode(call(h, 'portal.access.revoke', { patientId: p.patientId, reason: 'Pedido da paciente' }, { session: mgr, tenant: c.tenant }), 'step_up_required');
    await stepUp(h, mgr);
    const revoked = await call<Access>(h, 'portal.access.revoke', { patientId: p.patientId, reason: 'Pedido da paciente' }, { session: mgr, tenant: c.tenant });
    expect(revoked).toMatchObject({ status: 'revoked', revokeReason: 'Pedido da paciente' });
    // The revoked invitation link stops working at once.
    await expectCode(portalCall(h, 'portal.invitation.get', { token: lastInviteToken(h, 'helena@portal.test') }), 'invitation_invalid');
    await expectCode(call(h, 'portal.access.revoke', { patientId: p.patientId, reason: 'De novo' }, { session: mgr, tenant: c.tenant }), 'not_found');
    const audit = await db((tx) => tx.execute<{ before: unknown; after: unknown; reason: string }>(sql`select before, after, reason from audit_events where action = 'portal.access.revoke' and outcome = 'success'`));
    expect(audit.rows).toEqual([{ before: { status: 'invited' }, after: { status: 'revoked' }, reason: 'Pedido da paciente' }]);
  });

  it('a professional with “own” scope invites only their own patients', async () => {
    const mine = await portalPatient(h, c, { name: 'Bruna Faria', email: 'bruna@portal.test', responsibleProfessionalId: pro.userId });
    const theirs = await portalPatient(h, c, { name: 'Carla Mendes', email: 'carla@portal.test', responsibleProfessionalId: pro2.userId });
    await call(h, 'portal.access.invite', { patientId: mine.patientId, contactId: mine.emailContactId }, { session: pro, tenant: c.tenant });
    await expectCode(call(h, 'portal.access.get', { patientId: theirs.patientId }, { session: pro, tenant: c.tenant }), 'permission_denied');
    await expectCode(call(h, 'portal.access.invite', { patientId: theirs.patientId, contactId: theirs.emailContactId }, { session: pro, tenant: c.tenant }), 'permission_denied');
    await stepUp(h, pro);
    await expectCode(call(h, 'portal.access.revoke', { patientId: theirs.patientId, reason: 'Não é meu paciente' }, { session: pro, tenant: c.tenant }), 'permission_denied');
  });

  it('a new invitation replaces the previous link; an active access cannot be invited again', async () => {
    const p = await portalPatient(h, c, { name: 'Diana Reis', email: 'diana@portal.test' });
    await call(h, 'portal.access.invite', { patientId: p.patientId, contactId: p.emailContactId }, { session: rec, tenant: c.tenant });
    const oldToken = lastInviteToken(h, 'diana@portal.test');
    await call(h, 'portal.access.invite', { patientId: p.patientId, contactId: p.emailContactId }, { session: rec, tenant: c.tenant });
    const newToken = lastInviteToken(h, 'diana@portal.test');
    expect(newToken).not.toBe(oldToken);
    await expectCode(portalCall(h, 'portal.invitation.get', { token: oldToken }), 'invitation_invalid');
    expect(await portalCall(h, 'portal.invitation.get', { token: newToken })).toMatchObject({ clinicName: 'Centro' });
    const links = await db((tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from portal_links where patient_id = ${p.patientId}`));
    expect(links.rows[0]!.n).toBe(1);
    const ip = freshIp();
    const ch = await portalCall<{ challengeId: string }>(h, 'portal.invitation.request_code', { token: newToken }, { ip });
    await portalCall(h, 'portal.sign_in.verify_code', { challengeId: ch.challengeId, code: lastEmailCode(h, 'diana@portal.test') }, { ip });
    await expectCode(call(h, 'portal.access.invite', { patientId: p.patientId, contactId: p.emailContactId }, { session: rec, tenant: c.tenant }), 'already_exists');
    await expectCode(call(h, 'portal.access.invite', { patientId: p.patientId, contactId: '01900000-0000-7000-8000-000000000000' }, { session: rec, tenant: c.tenant }), 'validation_failed');
  });

  it('a WhatsApp invitation needs a connected WhatsApp (it never silently goes elsewhere)', async () => {
    const p = await portalPatient(h, c, { name: 'Eva Lima', email: 'eva@portal.test', phone: '+55 11 91234-0000' });
    for (const purpose of ['messaging']) await call(h, 'consents.record', { patientId: p.patientId, purpose, textVersion: '2026-11' }, { session: c.owner, tenant: c.tenant });
    await expectCode(call(h, 'portal.access.invite', { patientId: p.patientId, contactId: p.phoneContactId }, { session: rec, tenant: c.tenant }), 'channel_not_connected');
    expect((await call<Access>(h, 'portal.access.get', { patientId: p.patientId }, { session: rec, tenant: c.tenant })).status).toBe('none');
  });

  it('without a unit in the request the patient’s own unit is used; a patient without a unit needs one', async () => {
    const p = await portalPatient(h, c, { name: 'Joana Pires', email: 'joana@portal.test' });
    const invited = await call<Access & { clinicId: string }>(h, 'portal.access.invite', { patientId: p.patientId, contactId: p.emailContactId }, { session: c.owner, tenant: { orgId: c.orgId } });
    expect(invited.clinicId).toBe(c.clinicId);
    const loose = await call<{ id: string; primaryClinicId: string | null }>(h, 'patients.create', { fullName: 'Lia Sem Unidade', contacts: [{ kind: 'email', value: 'lia@portal.test', isPrimary: true }] }, { session: c.owner, tenant: { orgId: c.orgId } });
    expect(loose.primaryClinicId).toBeNull();
    const view = await call<Access>(h, 'portal.access.get', { patientId: loose.id }, { session: c.owner, tenant: { orgId: c.orgId } });
    await expectCode(call(h, 'portal.access.invite', { patientId: loose.id, contactId: view.contacts[0]!.id }, { session: c.owner, tenant: { orgId: c.orgId } }), 'tenant_invalid');
  });

  it('a patient record of another organization is invisible', async () => {
    const other = await clinicFixture(h, { founder: c.founder });
    const p = await portalPatient(h, c, { name: 'Fernanda Dias', email: 'fernanda@portal.test' });
    await expectCode(call(h, 'portal.access.get', { patientId: p.patientId }, { session: other.owner, tenant: other.tenant }), 'not_found');
    await expectCode(call(h, 'portal.access.invite', { patientId: p.patientId, contactId: p.emailContactId }, { session: other.owner, tenant: other.tenant }), 'not_found');
  });
});

describe('passkeys for patients', () => {
  it('registers a passkey while signed in, then signs in with it; a locked or unknown key is refused', async () => {
    const p = await portalPatient(h, c, { name: 'Gabriela Nunes', email: 'gabi@portal.test' });
    const client = await invitedAndSignedIn(h, c, p);
    const authr = new SoftwareAuthenticator();
    const reg = await asPatient<{ options: { challenge: string; user: { name: string; displayName: string } } }>(h, client, 'portal.passkeys.options');
    expect(reg.options.user).toMatchObject({ name: 'gabi@portal.test', displayName: 'Gabriela' });
    const key = await asPatient<{ id: string; name: string }>(h, client, 'portal.passkeys.register', { response: authr.register(reg.options), name: 'iPhone da Gabi' });
    expect(key.name).toBe('iPhone da Gabi');
    // A replayed registration has no challenge left.
    await expectCode(asPatient(h, client, 'portal.passkeys.register', { response: authr.register(reg.options) }), 'otp_invalid');
    expect((await asPatient<{ passkeys: number }>(h, client, 'portal.session.get')).passkeys).toBe(1);

    const opts = await portalCall<{ challengeId: string; options: { challenge: string } }>(h, 'portal.sign_in.passkey_options', {});
    const signedIn = await portalCall<{ accountId: string; clinics: number }>(h, 'portal.sign_in.passkey', { challengeId: opts.challengeId, response: authr.authenticate(opts.options) }, { ip: freshIp() });
    expect(signedIn).toMatchObject({ accountId: client.accountId, clinics: 1 });
    const s = signedIn.__effects.portalSession;
    expect(s && s !== 'clear' ? await resolvePortalSession(h.services, s.token) : null).toMatchObject({ accountId: client.accountId });
    // The challenge is single use.
    await expectCode(portalCall(h, 'portal.sign_in.passkey', { challengeId: opts.challengeId, response: authr.authenticate(opts.options) }, { ip: freshIp() }), 'invalid_credentials');
    // An unknown key.
    const stranger = new SoftwareAuthenticator();
    const o2 = await portalCall<{ challengeId: string; options: { challenge: string } }>(h, 'portal.sign_in.passkey_options', {});
    await expectCode(portalCall(h, 'portal.sign_in.passkey', { challengeId: o2.challengeId, response: stranger.authenticate(o2.options) }, { ip: freshIp() }), 'invalid_credentials');
    // A locked account cannot use its passkey either.
    await db((tx) => tx.execute(sql`update portal_accounts set locked_until = ${new Date(h.services.now().getTime() + PORTAL_POLICY.lockout.lockMs)} where id = ${client.accountId}`));
    const o3 = await portalCall<{ challengeId: string; options: { challenge: string } }>(h, 'portal.sign_in.passkey_options', {});
    await expectCode(portalCall(h, 'portal.sign_in.passkey', { challengeId: o3.challengeId, response: authr.authenticate(o3.options) }, { ip: freshIp() }), 'account_locked');
    await db((tx) => tx.execute(sql`update portal_accounts set locked_until = null where id = ${client.accountId}`));
    expect(await auditCount(h, { action: 'portal.sign_in', outcome: 'failure' })).toBeGreaterThanOrEqual(2);

    await asPatient(h, client, 'portal.passkeys.remove', { passkeyId: key.id });
    await expectCode(asPatient(h, client, 'portal.passkeys.remove', { passkeyId: key.id }), 'not_found');
    const o4 = await portalCall<{ challengeId: string; options: { challenge: string } }>(h, 'portal.sign_in.passkey_options', {});
    await expectCode(portalCall(h, 'portal.sign_in.passkey', { challengeId: o4.challengeId, response: authr.authenticate(o4.options) }, { ip: freshIp() }), 'invalid_credentials');
  });

  it('a disabled account loses its sessions at once; sessions without a user agent still work', async () => {
    const p = await portalPatient(h, c, { name: 'Kátia Rocha', email: 'katia@portal.test' });
    const client = await invitedAndSignedIn(h, c, p);
    // The resend pause applies right after the invitation code (same contact).
    await expectCode(portalCall(h, 'portal.sign_in.request_code', { kind: 'email', value: 'katia@portal.test' }, { ip: client.ip, userAgent: null }), 'rate_limited');
    h.advance(31_000);
    const ch = await portalCall<{ challengeId: string }>(h, 'portal.sign_in.request_code', { kind: 'email', value: 'katia@portal.test' }, { ip: client.ip, userAgent: null });
    const done = await portalCall(h, 'portal.sign_in.verify_code', { challengeId: ch.challengeId, code: lastEmailCode(h, 'katia@portal.test') }, { ip: client.ip, userAgent: null });
    const s = done.__effects.portalSession;
    const token = s && s !== 'clear' ? s.token : '';
    const devices = await portalCall<{ items: { label: string }[] }>(h, 'portal.devices.list', {}, { token });
    expect(devices.items.map((d) => d.label)).toContain('—');
    await db((tx) => tx.execute(sql`update portal_accounts set status = 'disabled' where id = ${client.accountId}`));
    expect(await resolvePortalSession(h.services, client.token)).toBeNull();
    expect(await resolvePortalSession(h.services, token)).toBeNull();
    await db((tx) => tx.execute(sql`update portal_accounts set status = 'active' where id = ${client.accountId}`));
  });

  it('requirePatient refuses a context without a patient', () => {
    expect(() => requirePatient({ patient: null } as never)).toThrow('unauthenticated');
  });

  it('the profile keeps the language; a patient action needs a patient session', async () => {
    const p = await portalPatient(h, c, { name: 'Helga Prates', email: 'helga@portal.test' });
    const client = await invitedAndSignedIn(h, c, p);
    await asPatient(h, client, 'portal.profile.update', { locale: 'es' });
    expect((await asPatient<{ locale: string }>(h, client, 'portal.session.get')).locale).toBe('es');
    await expectCode(portalCall(h, 'portal.session.get', {}), 'unauthenticated');
    await expectCode(portalCall(h, 'portal.session.get', {}, { token: 'not-a-session' }), 'unauthenticated');
  });
});

describe('invitation expiry', () => {
  it('an unused invitation expires after seven days', async () => {
    const p = await portalPatient(h, c, { name: 'Ingrid Melo', email: 'ingrid@portal.test' });
    await call(h, 'portal.access.invite', { patientId: p.patientId, contactId: p.emailContactId }, { session: rec, tenant: c.tenant });
    const token = lastInviteToken(h, 'ingrid@portal.test');
    const ip = freshIp();
    const ch = await portalCall<{ challengeId: string }>(h, 'portal.invitation.request_code', { token }, { ip });
    h.advance(PORTAL_POLICY.invite.ttlMs + 1_000);
    await expectCode(portalCall(h, 'portal.invitation.get', { token }), 'link_expired');
    await expectCode(portalCall(h, 'portal.invitation.request_code', { token }, { ip: freshIp() }), 'link_expired');
    await expectCode(portalCall(h, 'portal.sign_in.verify_code', { challengeId: ch.challengeId, code: lastEmailCode(h, 'ingrid@portal.test') }, { ip }), 'otp_invalid');
  });
});
