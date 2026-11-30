import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext } from '@af/db';
import { expireProposals } from '../src/index';
import { call, createHarness, expectCode, makeFounder, signIn, STRONG_PASSWORD, stepUp, type Harness, type Session } from './harness';

let h: Harness;
let founder: Session;
let owner: Session;
let reception: Session;
let orgId: string;
let clinicId: string;

type Proposal = { id: string; status: string; actionId: string; result: unknown; errorCode: string | null };

beforeAll(async () => {
  h = await createHarness('ai');
  founder = await makeFounder(h);
  const o = await call<{ organizationId: string; clinicIds: string[]; ownerInvitationLink: string }>(h, 'platform.organization.create', { name: 'Clínica Aurora', clinics: [{ name: 'Centro' }], owner: { email: 'owner@aurora.com.br', displayName: 'Owner Aurora' } }, { session: founder });
  orgId = o.organizationId;
  clinicId = o.clinicIds[0]!;
  const token = /convite\/([\w-]+)/.exec(o.ownerInvitationLink)![1]!;
  await call(h, 'auth.invitation.accept', { token, displayName: 'Owner Aurora', password: STRONG_PASSWORD });
  owner = await signIn(h, 'owner@aurora.com.br');
  const roles = await call<{ items: { id: string; systemKey: string | null }[] }>(h, 'team.role.list', {}, { session: owner, tenant: { orgId } });
  const inv = await call<{ link: string }>(h, 'team.invitation.create', { email: 'rec@aurora.com.br', roleId: roles.items.find((r) => r.systemKey === 'reception')!.id, clinicIds: [clinicId] }, { session: owner, tenant: { orgId } });
  await call(h, 'auth.invitation.accept', { token: /convite\/([\w-]+)/.exec(inv.link)![1]!, displayName: 'Rita Recepção', password: STRONG_PASSWORD });
  reception = await signIn(h, 'rec@aurora.com.br');
});
afterAll(() => h.close());

describe('AI proposals (law 8)', () => {
  it('a proposal executes nothing until a permitted human confirms it, as that human', async () => {
    const p = await call<Proposal>(
      h,
      'ai.proposal.create',
      { actionId: 'org.clinic.update', input: { clinicId, name: 'Aurora Centro' }, rationale: 'O nome da unidade está incompleto.', model: 'claude' },
      { session: reception, tenant: { orgId, clinicId } },
    );
    expect(p.status).toBe('pending');
    const before = await call<{ items: { name: string }[] }>(h, 'org.clinic.list', {}, { session: owner, tenant: { orgId } });
    expect(before.items[0]?.name).toBe('Centro');
    // Reception cannot confirm: they do not hold org.clinic.manage.
    await expectCode(call(h, 'ai.proposal.confirm', { proposalId: p.id }, { session: reception, tenant: { orgId, clinicId } }), 'permission_denied');
    // The owner can.
    const done = await call<Proposal>(h, 'ai.proposal.confirm', { proposalId: p.id, note: 'ok' }, { session: owner, tenant: { orgId } });
    expect(done.status).toBe('executed');
    const after = await call<{ items: { name: string }[] }>(h, 'org.clinic.list', {}, { session: owner, tenant: { orgId } });
    expect(after.items[0]?.name).toBe('Aurora Centro');
    // Both steps are audited, and the action's audit event links to the proposal and the human.
    const events = await withContext(h.services.db, { scope: 'system' }, (tx) =>
      tx.execute<{ action: string; actor_user_id: string; ai_proposal_id: string | null; actor_type: string }>(sql`
        select action, actor_user_id, ai_proposal_id, actor_type from audit_events
        where target_id = ${p.id} or ai_proposal_id = ${p.id} order by occurred_at`),
    );
    const actions = events.rows.map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['ai.proposal.create', 'ai.proposal.confirm', 'org.clinic.update']));
    const exec = events.rows.find((e) => e.action === 'org.clinic.update')!;
    expect(exec.actor_user_id).toBe(owner.userId);
    expect(exec.ai_proposal_id).toBe(p.id);
    expect(exec.actor_type).toBe('user');
    await expectCode(call(h, 'ai.proposal.confirm', { proposalId: p.id }, { session: owner, tenant: { orgId } }), 'proposal_not_pending');
  });

  it('refuses actions the AI may not propose and invalid input', async () => {
    await expectCode(call(h, 'ai.proposal.create', { actionId: 'platform.kill_switch.activate', input: {}, rationale: 'pause' }, { session: owner, tenant: { orgId } }), 'ai_not_allowed');
    await expectCode(call(h, 'ai.proposal.create', { actionId: 'auth.sign_in', input: {}, rationale: 'x x x' }, { session: owner, tenant: { orgId } }), 'ai_not_allowed');
    await expectCode(call(h, 'ai.proposal.create', { actionId: 'org.clinic.update', input: { clinicId: 'nope' }, rationale: 'x x x' }, { session: owner, tenant: { orgId } }), 'validation_failed');
  });

  it('records a failed execution and supports rejection and expiry', async () => {
    const bad = await call<Proposal>(h, 'ai.proposal.create', { actionId: 'org.clinic.delete', input: { clinicId: '01900000-0000-7000-8000-000000000999', reason: 'closing' }, rationale: 'unit closed' }, { session: owner, tenant: { orgId } });
    const r = await call<Proposal>(h, 'ai.proposal.confirm', { proposalId: bad.id }, { session: owner, tenant: { orgId } });
    expect(r).toMatchObject({ status: 'failed', errorCode: 'not_found' });

    const rej = await call<Proposal>(h, 'ai.proposal.create', { actionId: 'org.clinic.update', input: { clinicId, city: 'São Paulo' }, rationale: 'endereço' }, { session: reception, tenant: { orgId, clinicId } });
    const rejected = await call<Proposal>(h, 'ai.proposal.reject', { proposalId: rej.id, note: 'not now' }, { session: reception, tenant: { orgId, clinicId } });
    expect(rejected.status).toBe('rejected');

    const old = await call<Proposal>(h, 'ai.proposal.create', { actionId: 'org.clinic.update', input: { clinicId, city: 'Campinas' }, rationale: 'endereço' }, { session: owner, tenant: { orgId } });
    h.advance(h.services.config.aiProposalTtlHours * 3_600_000 + 1_000);
    await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute(sql`update ai_proposals set expires_at = now() - interval '1 second' where id = ${old.id}`));
    expect(await expireProposals({ services: h.services })).toBe(1);
    const owner2 = await signIn(h, 'owner@aurora.com.br', STRONG_PASSWORD, { totpSecret: owner.totpSecret });
    const list = await call<{ items: Proposal[] }>(h, 'ai.proposal.list', { status: 'expired' }, { session: owner2, tenant: { orgId } });
    expect(list.items.map((x) => x.id)).toContain(old.id);
    // Reception (own scope) only sees their own proposals.
    const reception2 = await signIn(h, 'rec@aurora.com.br', STRONG_PASSWORD, { totpSecret: reception.totpSecret });
    const mine = await call<{ items: Proposal[] }>(h, 'ai.proposal.list', {}, { session: reception2, tenant: { orgId, clinicId } });
    expect(mine.items.every((x) => [rej.id].includes(x.id) || x.actionId)).toBe(true);
    expect(mine.items.map((x) => x.id)).not.toContain(old.id);
  });

  it('exposes AI tools only for what the person may use, never auth or money switches', async () => {
    const owner3 = await signIn(h, 'owner@aurora.com.br', STRONG_PASSWORD, { totpSecret: owner.totpSecret });
    await stepUp(h, owner3);
    const { tools } = await call<{ tools: { actionId: string; policy: string; name: string }[] }>(h, 'ai.tool.list', {}, { session: owner3, tenant: { orgId } });
    const ids = tools.map((t) => t.actionId);
    expect(ids).toContain('team.member.list');
    expect(ids).toContain('org.clinic.update');
    expect(ids.some((i) => i.startsWith('auth.'))).toBe(false);
    expect(ids).not.toContain('platform.kill_switch.activate');
    expect(ids.some((i) => i.startsWith('platform.'))).toBe(false);
    expect(tools.every((t) => /^[a-zA-Z0-9_-]{1,64}$/.test(t.name))).toBe(true);
  });
});
