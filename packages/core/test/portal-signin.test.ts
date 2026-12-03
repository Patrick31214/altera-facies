import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext } from '@af/db';
import { PORTAL_POLICY, resolvePortalSession } from '../src/index';
import { clinicFixture, type ClinicFixture } from './clinic-fixture';
import { auditCount, call, createHarness, expectCode, makeFounder, stepUp, type Harness } from './harness';
import {
  asPatient,
  freshIp,
  invitedAndSignedIn,
  lastEmailCode,
  portalCall,
  portalPatient,
  signInByEmail,
  type PortalClient,
  type PortalPatient,
} from './portal-fixture';

let h: Harness;
let a: ClinicFixture;
let b: ClinicFixture;
let helena: PortalPatient;
let first: PortalClient & { accountId: string };

const db = <T>(fn: Parameters<typeof withContext<T>>[2]) => withContext(h.services.db, { scope: 'system' }, fn);
const codesFor = async (challengeId: string) => (await db((tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from portal_codes where id = ${challengeId}`))).rows[0]!.n;
const requestCode = (email: string, ip: string) => portalCall<{ challengeId: string; channel: string; hint: string; resendAfterSeconds: number }>(h, 'portal.sign_in.request_code', { kind: 'email', value: email }, { ip });
const verify = (challengeId: string, code: string, ip: string) => portalCall<{ accountId: string; clinics: number }>(h, 'portal.sign_in.verify_code', { challengeId, code }, { ip });
const wrong = (code: string) => (code === '000000' ? '111111' : '000000');

beforeAll(async () => {
  h = await createHarness('portalsignin');
  const founder = await makeFounder(h);
  a = await clinicFixture(h, { founder, name: 'Clínica Aurora' });
  b = await clinicFixture(h, { founder, name: 'Clínica Boreal' });
  helena = await portalPatient(h, a, { name: 'Helena Prado', email: 'helena@example.com' });
  first = await invitedAndSignedIn(h, a, helena);
});
afterAll(() => h.close());

describe('invitation acceptance and the first session', () => {
  it('a code to the invited contact creates the account, activates the link and signs the patient in', async () => {
    const me = await asPatient<{ accountId: string; contacts: { kind: string; hint: string }[]; clinics: { patientId: string; organizationName: string; clinic: { name: string }; firstName: string }[] }>(h, first, 'portal.session.get');
    expect(me.accountId).toBe(first.accountId);
    expect(me.contacts).toEqual([expect.objectContaining({ kind: 'email', hint: 'h•••@example.com' })]);
    expect(me.clinics).toEqual([expect.objectContaining({ patientId: helena.patientId, clinic: expect.objectContaining({ name: 'Centro' }), firstName: 'Helena' })]);
    const access = await call<{ status: string; acceptedAt: string | null }>(h, 'portal.access.get', { patientId: helena.patientId }, { session: a.owner, tenant: a.tenant });
    expect(access.status).toBe('active');
    expect(access.acceptedAt).not.toBeNull();
    expect(await auditCount(h, { action: 'portal.invitation.accept', outcome: 'success' })).toBe(1);
    // The contact is stored encrypted with a blind index; the code is gone (single use).
    const rows = (await db((tx) => tx.execute<{ value_ciphertext: string; n: number }>(sql`select value_ciphertext, (select count(*)::int from portal_codes) as n from portal_contacts`))).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.value_ciphertext).not.toContain('helena');
    expect(rows[0]!.n).toBe(0);
  });

  it('the invitation link works once', async () => {
    const iris = await portalPatient(h, a, { name: 'Iris Lago', email: 'iris2@example.com' });
    await call(h, 'portal.access.invite', { patientId: iris.patientId, contactId: iris.emailContactId }, { session: a.owner, tenant: a.tenant });
    const token = /\/convite\/([\w-]+)/.exec(h.mailer.last('invitation')!.text)![1]!;
    const view = await portalCall<{ clinicName: string; contactKind: string; hint: string }>(h, 'portal.invitation.get', { token });
    expect(view).toMatchObject({ clinicName: 'Centro', contactKind: 'email', hint: expect.stringContaining('@example.com') });
    const ip = freshIp();
    const ch = await portalCall<{ challengeId: string }>(h, 'portal.invitation.request_code', { token }, { ip });
    await verify(ch.challengeId, lastEmailCode(h, 'iris2@example.com'), ip);
    await expectCode(portalCall(h, 'portal.invitation.get', { token }), 'invitation_invalid');
    await expectCode(portalCall(h, 'portal.invitation.request_code', { token }, { ip: freshIp() }), 'invitation_invalid');
  });
});

describe('one-time codes', () => {
  it('never reveals whether a contact has an account', async () => {
    const before = h.mailer.sent.length;
    const ip = freshIp();
    const unknown = await requestCode('nobody@example.com', ip);
    expect(unknown).toMatchObject({ channel: 'email', hint: 'n•••@example.com', resendAfterSeconds: 30 });
    expect(h.mailer.sent.length).toBe(before);
    const e = await expectCode(verify(unknown.challengeId, '123456', ip), 'otp_invalid');
    expect(e.details).toEqual({ reason: 'wrong', attemptsLeft: 4 });
    // Same shape for a real account.
    h.advance(31_000);
    const known = await requestCode('helena@example.com', freshIp());
    expect(Object.keys(known).sort()).toEqual(Object.keys(unknown).sort());
    expect(h.mailer.sent.length).toBe(before + 1);
  });

  it('a wrong code costs an attempt; the fifth burns the challenge (even the right code fails then)', async () => {
    h.advance(31_000);
    const ip = freshIp();
    const ch = await requestCode('helena@example.com', ip);
    const code = lastEmailCode(h, 'helena@example.com');
    for (let left = 4; left >= 1; left--) {
      const e = await expectCode(verify(ch.challengeId, wrong(code), ip), 'otp_invalid');
      expect(e.details).toEqual({ reason: 'wrong', attemptsLeft: left });
    }
    const burned = await expectCode(verify(ch.challengeId, wrong(code), ip), 'otp_invalid');
    expect(burned.details).toEqual({ reason: 'burned', attemptsLeft: 0 });
    expect(await codesFor(ch.challengeId)).toBe(0);
    expect((await expectCode(verify(ch.challengeId, code, ip), 'otp_invalid')).details).toEqual({ reason: 'expired' });
    expect(await auditCount(h, { action: 'portal.sign_in', outcome: 'failure' })).toBeGreaterThanOrEqual(5);
  });

  it('codes expire after ten minutes and are deleted', async () => {
    h.advance(31_000);
    const ip = freshIp();
    const ch = await requestCode('helena@example.com', ip);
    const code = lastEmailCode(h, 'helena@example.com');
    h.advance(PORTAL_POLICY.code.ttlMs + 1_000);
    expect((await expectCode(verify(ch.challengeId, code, ip), 'otp_invalid')).details).toEqual({ reason: 'expired' });
    expect(await codesFor(ch.challengeId)).toBe(0);
  });

  it('a new code replaces the previous one, only after the resend pause; typed spaces are fine', async () => {
    h.advance(PORTAL_POLICY.rate.perContact[0].windowMs);
    const ip = freshIp();
    const one = await requestCode('helena@example.com', ip);
    const e = await expectCode(requestCode('helena@example.com', ip), 'rate_limited');
    expect(e.details).toMatchObject({ scope: 'resend' });
    h.advance(31_000);
    const two = await requestCode('helena@example.com', ip);
    expect(await codesFor(one.challengeId)).toBe(0);
    const code = lastEmailCode(h, 'helena@example.com');
    const ok = await verify(two.challengeId, `${code.slice(0, 3)} ${code.slice(3)}`, ip);
    expect(ok).toMatchObject({ accountId: first.accountId, clinics: 1 });
    expect(ok.__effects.portalSession).toMatchObject({ token: expect.any(String) });
    // Single use.
    expect((await expectCode(verify(two.challengeId, code, ip), 'otp_invalid')).details).toEqual({ reason: 'expired' });
  });

  it('limits codes per contact', async () => {
    // A fresh quarter-hour window for this contact.
    h.advance(PORTAL_POLICY.rate.perContact[0].windowMs);
    for (let i = 0; i < PORTAL_POLICY.rate.perContact[0].max; i++) {
      await requestCode('helena@example.com', freshIp());
      h.advance(31_000);
    }
    const e = await expectCode(requestCode('helena@example.com', freshIp()), 'rate_limited');
    expect(e.details).toMatchObject({ scope: 'contact' });
    expect((e.details as { retryAfterSeconds: number }).retryAfterSeconds).toBeGreaterThan(0);
    const logged = await db((tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from portal_sign_in_events where kind = 'rate_limited'`));
    expect(logged.rows[0]!.n).toBeGreaterThanOrEqual(1);
  });

  it('limits codes per IP address, whatever the contact', async () => {
    const ip = freshIp();
    for (let i = 0; i < PORTAL_POLICY.rate.perIp[0].max; i++) await requestCode(`visitor${i}@example.com`, ip);
    const e = await expectCode(requestCode('another@example.com', ip), 'rate_limited');
    expect(e.details).toMatchObject({ scope: 'ip' });
    // Another address is not affected.
    await requestCode('another@example.com', freshIp());
  });

  it('locks the account after repeated wrong codes, across challenges, then lets it in again', async () => {
    h.advance(PORTAL_POLICY.rate.perContact[0].windowMs);
    const ip = freshIp();
    let failures = 0;
    let locked = false;
    while (!locked) {
      h.advance(31_000);
      const ch = await requestCode('helena@example.com', ip);
      const code = lastEmailCode(h, 'helena@example.com');
      for (let i = 0; i < PORTAL_POLICY.code.maxAttempts && !locked; i++) {
        failures++;
        try {
          await verify(ch.challengeId, wrong(code), ip);
        } catch (error) {
          locked = (error as { code: string }).code === 'account_locked';
        }
      }
    }
    expect(failures).toBe(PORTAL_POLICY.lockout.maxFailures);
    // Locked: no code is issued.
    h.advance(31_000);
    await expectCode(requestCode('helena@example.com', freshIp()), 'account_locked');
    const events = await db((tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from portal_sign_in_events where kind = 'locked'`));
    expect(events.rows[0]!.n).toBe(1);
    expect(await auditCount(h, { action: 'portal.sign_in', outcome: 'failure' })).toBeGreaterThanOrEqual(10);
    // Existing sessions keep working (the lock stops new sign-ins only).
    await asPatient(h, first, 'portal.session.get');
    h.advance(PORTAL_POLICY.lockout.lockMs + 1_000);
    await signInByEmail(h, 'helena@example.com');
  });

  it('accepts only well-formed requests', async () => {
    await expectCode(portalCall(h, 'portal.sign_in.request_code', { kind: 'email', value: 'not-an-email' }, { ip: freshIp() }), 'validation_failed');
    await expectCode(portalCall(h, 'portal.sign_in.request_code', { kind: 'phone', value: '+55 11 98765-4321' }, { ip: freshIp() }), 'channel_not_connected');
    expect(await portalCall(h, 'portal.sign_in.options', {})).toMatchObject({ whatsapp: false, email: true, passkey: true });
    await expectCode(verify('01900000-0000-7000-8000-000000000000', '123456', freshIp()), 'otp_invalid');
  });
});

describe('one person, several clinics', () => {
  it('a person who is a patient of two clinics has one account with both records', async () => {
    const inA = await portalPatient(h, a, { name: 'Maria Souza', email: 'maria@example.com' });
    const inB = await portalPatient(h, b, { name: 'Maria Souza', email: 'maria@example.com' });
    const fromA = await invitedAndSignedIn(h, a, inA);
    h.advance(31_000);
    const c = await invitedAndSignedIn(h, b, inB);
    expect(c.accountId).toBe(fromA.accountId);
    const me = await asPatient<{ clinics: { patientId: string; organizationName: string }[] }>(h, c, 'portal.session.get');
    expect(me.clinics.map((x) => x.patientId).sort()).toEqual([inA.patientId, inB.patientId].sort());

    // Clinic A revokes: the account keeps clinic B and stays signed in.
    await stepUp(h, a.owner);
    await call(h, 'portal.access.revoke', { patientId: inA.patientId, reason: 'Paciente pediu para sair do portal' }, { session: a.owner, tenant: a.tenant });
    const after = await resolvePortalSession(h.services, c.token);
    expect(after?.patients).toEqual([{ orgId: b.orgId, patientId: inB.patientId }]);
    await expectCode(asPatient(h, c, 'portal.home', { patientId: inA.patientId }), 'not_found');

    // Clinic B revokes too: no clinic left, every session ends.
    await stepUp(h, b.owner);
    const revoked = await call<{ status: string }>(h, 'portal.access.revoke', { patientId: inB.patientId, reason: 'Encerramento do acompanhamento' }, { session: b.owner, tenant: b.tenant });
    expect(revoked.status).toBe('revoked');
    expect(await resolvePortalSession(h.services, c.token)).toBeNull();
    expect(await resolvePortalSession(h.services, fromA.token)).toBeNull();
  });
});

describe('sessions', () => {
  it('rotates the token after an hour; the old one works only for the grace period', async () => {
    // A new day: the per-contact daily code limit starts over.
    h.advance(PORTAL_POLICY.rate.perContact[1].windowMs);
    const c = await signInByEmail(h, 'helena@example.com');
    const old = c.token;
    h.advance(PORTAL_POLICY.session.rotateAfterMs + 1_000);
    // A server-side render reads the session without rotating (it could not store the cookie).
    const read = await asPatient<{ rotated: boolean }>(h, c, 'portal.session.get');
    expect(read.rotated).toBe(false);
    expect(read.__effects.portalSession).toBeUndefined();
    const me = await asPatient<{ rotated: boolean }>(h, c, 'portal.session.get', { rotate: 'true' });
    expect(me.rotated).toBe(true);
    expect(c.token).not.toBe(old);
    expect(await resolvePortalSession(h.services, old)).not.toBeNull();
    expect((await asPatient<{ rotated: boolean }>(h, c, 'portal.session.get', { rotate: 'true' })).rotated).toBe(false);
    h.advance(PORTAL_POLICY.session.graceMs + 1_000);
    expect(await resolvePortalSession(h.services, old)).toBeNull();
    expect(await resolvePortalSession(h.services, c.token)).not.toBeNull();
  });

  it('lists devices; one can be removed; sign out ends this one; sign out everywhere ends all', async () => {
    const phone = await signInByEmail(h, 'helena@example.com');
    h.advance(31_000);
    const laptop = await signInByEmail(h, 'helena@example.com', { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15' });
    const list = await asPatient<{ items: { id: string; label: string; current: boolean; method: string }[] }>(h, phone, 'portal.devices.list');
    const current = list.items.find((d) => d.current)!;
    expect(current.label).toBe('iPhone · Safari');
    const mac = list.items.find((d) => d.label === 'Mac · Safari')!;
    expect(mac.current).toBe(false);
    expect(mac.method).toBe('code_email');
    await asPatient(h, phone, 'portal.devices.revoke', { sessionId: mac.id });
    expect(await resolvePortalSession(h.services, laptop.token)).toBeNull();
    await expectCode(asPatient(h, laptop, 'portal.session.get'), 'unauthenticated');
    await expectCode(asPatient(h, phone, 'portal.devices.revoke', { sessionId: mac.id }), 'not_found');

    const out = await asPatient(h, phone, 'portal.sign_out');
    expect(out.__effects.portalSession).toBe('clear');
    expect(await resolvePortalSession(h.services, phone.token)).toBeNull();

    h.advance(31_000);
    const x = await signInByEmail(h, 'helena@example.com');
    h.advance(31_000);
    const y = await signInByEmail(h, 'helena@example.com');
    const all = await asPatient<{ revoked: number }>(h, x, 'portal.sign_out_everywhere');
    expect(all.revoked).toBeGreaterThanOrEqual(2);
    expect(await resolvePortalSession(h.services, x.token)).toBeNull();
    expect(await resolvePortalSession(h.services, y.token)).toBeNull();
    expect(await resolvePortalSession(h.services, first.token)).toBeNull();
    expect(await auditCount(h, { action: 'portal.sign_out_everywhere' })).toBe(1);
  });

  it('expires after the idle period', async () => {
    const c = await signInByEmail(h, 'helena@example.com');
    h.advance(PORTAL_POLICY.session.idleMs + 1_000);
    expect(await resolvePortalSession(h.services, c.token)).toBeNull();
    expect(await resolvePortalSession(h.services, 'x'.repeat(300))).toBeNull();
  });
});
