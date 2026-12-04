import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId, withContext } from '@af/db';
import { INVITE_TEMPLATE_KEY, SIGN_IN_TEMPLATE_KEY, deliverMessage, resolvePortalSession } from '../src/index';
import { clinicFixture, type ClinicFixture } from './clinic-fixture';
import { startFakeGraph, type FakeGraph } from './fake-graph';
import { call, createHarness, expectCode, makeFounder, stepUp, type Harness } from './harness';
import { freshIp, portalCall, portalPatient, type PortalPatient } from './portal-fixture';

/**
 * WhatsApp in the portal: invitations through the clinic's messaging (an approved template
 * outside the 24-hour window) and one-time codes on the platform number with an approved
 * authentication template, metered and stoppable (law 15).
 */
let h: Harness;
let g: FakeGraph;
let c: ClinicFixture;
let helena: PortalPatient;
const PHONE = '+5511987654321';

const db = <T>(fn: Parameters<typeof withContext<T>>[2]) => withContext(h.services.db, { scope: 'system' }, fn);
const platformTemplate = (key: string, name: string, category: string, body: string, params: number) =>
  db((tx) =>
    tx.execute(sql`insert into whatsapp_templates (id, key, name, language, category, body_text, param_count, status, approved_at)
      values (${newId()}, ${key}, ${name}, 'pt_BR', ${category}, ${body}, ${params}, 'approved', now())`),
  );
const lastCode = () => {
  const sent = g.sent().filter((s) => (s.body.template as { name?: string } | undefined)?.name === 'codigo_portal').at(-1)!;
  const comps = (sent.body.template as { components: { type: string; parameters: { text: string }[] }[] }).components;
  return { to: sent.to, code: comps[0]!.parameters[0]!.text };
};

beforeAll(async () => {
  h = await createHarness('portalwa');
  g = await startFakeGraph();
  const founder = await makeFounder(h);
  c = await clinicFixture(h, { founder, name: 'Clínica Aurora' });
  await stepUp(h, c.owner);
  await call(h, 'messaging.channel.use_platform', {}, { session: c.owner, tenant: c.tenant });
  helena = await portalPatient(h, c, { name: 'Helena Prado', email: 'helena@wa.test', phone: PHONE });
  await call(h, 'consents.record', { patientId: helena.patientId, purpose: 'messaging', textVersion: '2026-11' }, { session: c.owner, tenant: c.tenant });
});
afterAll(async () => {
  await g.close();
  await h.close();
});

describe('WhatsApp codes and invitations', () => {
  it('codes by WhatsApp are offered only with the platform number and an approved authentication template', async () => {
    expect(await portalCall(h, 'portal.sign_in.options', {})).toMatchObject({ whatsapp: false });
    await expectCode(portalCall(h, 'portal.sign_in.request_code', { kind: 'phone', value: PHONE }, { ip: freshIp() }), 'channel_not_connected');
    await platformTemplate(SIGN_IN_TEMPLATE_KEY, 'codigo_portal', 'authentication', '{{1}} é o seu código de verificação.', 1);
    expect(await portalCall(h, 'portal.sign_in.options', {})).toMatchObject({ whatsapp: true });
  });

  it('invites by WhatsApp with the approved template, then the code goes to the same number', async () => {
    // Without the invitation template the clinic is told, and nothing changes.
    await expectCode(call(h, 'portal.access.invite', { patientId: helena.patientId, contactId: helena.phoneContactId }, { session: c.owner, tenant: c.tenant }), 'channel_not_connected');
    await platformTemplate(INVITE_TEMPLATE_KEY, 'convite_portal', 'utility', '{{1}} convidou você para o portal do paciente: {{2}}', 2);
    const invited = await call<{ status: string; inviteChannel: string }>(h, 'portal.access.invite', { patientId: helena.patientId, contactId: helena.phoneContactId }, { session: c.owner, tenant: c.tenant });
    expect(invited).toMatchObject({ status: 'invited', inviteChannel: 'whatsapp' });
    for (const j of h.jobs.take('messaging.send')) await deliverMessage(h.services, (j.data as { messageId: string }).messageId);
    const out = g.sent().at(-1)!;
    expect(out.to).toBe(PHONE.slice(1));
    expect(out.body.template).toMatchObject({ name: 'convite_portal' });
    const token = /\/convite\/([\w-]+)/.exec(JSON.stringify(out.body.template))![1]!;

    const ip = freshIp();
    const ch = await portalCall<{ challengeId: string; channel: string; hint: string }>(h, 'portal.invitation.request_code', { token }, { ip });
    expect(ch).toMatchObject({ channel: 'whatsapp', hint: '•••• 4321' });
    const sent = lastCode();
    expect(sent.to).toBe(PHONE.slice(1));
    expect(sent.code).toMatch(/^\d{6}$/);
    const done = await portalCall<{ accountId: string }>(h, 'portal.sign_in.verify_code', { challengeId: ch.challengeId, code: sent.code }, { ip });
    const s = done.__effects.portalSession;
    expect(s && s !== 'clear' ? await resolvePortalSession(h.services, s.token) : null).toMatchObject({ patients: [{ orgId: c.orgId, patientId: helena.patientId }] });
    const method = await db((tx) => tx.execute<{ method: string }>(sql`select method from portal_sessions where account_id = ${done.accountId}`));
    expect(method.rows).toEqual([{ method: 'code_whatsapp' }]);
    // The authentication message is metered to the inviting organization.
    const ledger = await db((tx) => tx.execute<{ organization_id: string; quantity: string }>(sql`select organization_id, quantity::text from spend_ledger where meter_key = 'whatsapp.message.authentication'`));
    expect(ledger.rows).toEqual([{ organization_id: c.orgId, quantity: '1' }]);
  });

  it('signs in with the phone number typed the local way; the code goes by WhatsApp', async () => {
    h.advance(31_000);
    const ip = freshIp();
    const ch = await portalCall<{ challengeId: string; channel: string }>(h, 'portal.sign_in.request_code', { kind: 'phone', value: '(11) 98765-4321', country: 'BR' }, { ip });
    expect(ch.channel).toBe('whatsapp');
    await portalCall(h, 'portal.sign_in.verify_code', { challengeId: ch.challengeId, code: lastCode().code }, { ip });
    const ledger = await db((tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from spend_ledger where meter_key = 'whatsapp.message.authentication'`));
    expect(ledger.rows[0]!.n).toBe(2);
  });

  it('the Founder’s kill switch stops WhatsApp codes (nothing that spends money runs when paused)', async () => {
    await call(h, 'platform.kill_switch.activate', { scopeType: 'organization', organizationId: c.orgId, reason: 'teste de pausa' }, { session: c.founder });
    h.advance(31_000);
    const before = g.sent().length;
    await expectCode(portalCall(h, 'portal.sign_in.request_code', { kind: 'phone', value: PHONE }, { ip: freshIp() }), 'spend_paused');
    expect(g.sent().length).toBe(before);
    // The e-mail code still works (it costs nothing).
    await portalCall(h, 'portal.sign_in.request_code', { kind: 'email', value: 'helena@wa.test' }, { ip: freshIp() });
    await call(h, 'platform.kill_switch.release', { scopeType: 'organization', organizationId: c.orgId }, { session: c.founder });
  });
});
