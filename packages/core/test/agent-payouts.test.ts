import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { grants, newId, withContext } from '@af/db';
import { PaymentsRouter, bindNetworkNotifier, type NetworkNotification } from '../src/index';
import { partnersMaintenance, sendPartnerPayout, settlePartnerPayouts } from '../src/partners/program';
import { FakeProviders, SECRETS } from './fake-providers';
import { call, createHarness, expectCode, makeFounder, makeUser, signIn, stepUp, type Harness, type Session } from './harness';

/**
 * Build 4 — sales-agent payouts end to end (screen 17): payout details (the agent's own and the
 * Founder's side), payouts through the same approval and sending path as partners', rejection and
 * provider failures returning the commissions to the agent's balance, and every refusal.
 */
let h: Harness;
let founder: Session;
let agent: Session;
let other: Session;
let agentId: string;
const fake = new FakeProviders();
const notes: NetworkNotification[] = [];

type Details = {
  agentId: string;
  countryCode: string;
  legalName: string | null;
  taxIdType: string | null;
  taxId: string | null;
  pixKeyType: string | null;
  pixKeyHint: string | null;
  method: 'pix' | 'stripe' | 'none';
  payoutAccount: { status: string; payoutsEnabled: boolean } | null;
  updatedAt: string | null;
  balances: { currency: string; accruedCents: number; availableCents: number }[];
  payouts: { id: string; status: string; amountCents: number; commissions: number; destinationHint: string | null }[];
};

const sys = <T>(fn: Parameters<typeof withContext<T>>[2]) => withContext(h.services.db, { scope: 'system' }, fn);
const CPF = '52998224725';

async function grant(userId: string, key: string) {
  await sys((tx) => tx.insert(grants).values({ id: newId(), userId, permissionKey: key, scopeType: 'platform', grantedBy: founder.userId }));
  h.services.permissions.invalidate(userId);
}

async function commission(amountCents: number, currency = 'BRL', kind: 'accrual' | 'adjustment' = 'accrual') {
  const id = newId();
  await sys((tx) =>
    tx.execute(sql`insert into sales_commissions (id, agent_id, kind, base_cents, rate_bp, amount_cents, currency, idempotency_key)
      values (${id}, ${agentId}, ${kind}, ${Math.abs(amountCents) * 10}, 1000, ${amountCents}, ${currency}, ${`test:${id}`})`),
  );
  return id;
}

const payoutRow = async (id: string) =>
  (await sys((tx) => tx.execute<{ status: string; beneficiary_type: string; provider: string; method: string; destination_hint: string | null; destination_ciphertext: string | null; account_id: string | null }>(sql`select * from payment_payouts where id = ${id}`))).rows[0]!;
const available = async (currency = 'BRL') => (await call<Details>(h, 'sales.agent.payout_details_get', { agentId }, { session: founder })).balances.find((b) => b.currency === currency)?.availableCents ?? 0;
const createPayout = (currency = 'BRL') => call<{ payoutId: string; amountCents: number; commissions: number }>(h, 'sales.agent.payout_create', { agentId, currency, reason: 'comissões do mês' }, { session: founder });
const fresh = async () => {
  // The step-up window is short: the Founder re-authenticates before money actions.
  await stepUp(h, founder);
};

beforeAll(async () => {
  h = await createHarness('agent_payouts');
  Object.assign(h.services, { payments: new PaymentsRouter({ ...SECRETS, publicUrl: 'https://app.test' }, fake.fetch) });
  bindNetworkNotifier((_tx, _s, n) => {
    notes.push(n);
    return Promise.resolve();
  });
  founder = await makeFounder(h);
  const agentUserId = await makeUser(h, 'lucas@agentes.com', 'Lucas Agente');
  await makeUser(h, 'outro@agentes.com', 'Outra Pessoa');
  agent = await signIn(h, 'lucas@agentes.com');
  other = await signIn(h, 'outro@agentes.com');
  await grant(agentUserId, 'sales.lead.work');
  await grant(agentUserId, 'sales.payout.manage_own');
  await grant(other.userId, 'sales.payout.manage_own');
  agentId = (await call<{ id: string }>(h, 'sales.agent.upsert', { userId: agentUserId, kind: 'autonomous', countries: ['BR'], commissionBp: 1000, commissionMonths: 12 }, { session: founder })).id;
});
afterAll(() => h.close());

describe('payout details', () => {
  it('starts with no way to pay: a payout asks for the details first', async () => {
    await commission(10_000);
    await commission(-1_000, 'BRL', 'adjustment');
    const me = await call<Details>(h, 'sales.agent.payout_details_me', {}, { session: agent });
    expect(me).toMatchObject({ countryCode: 'BR', method: 'none', legalName: null, taxId: null, payoutAccount: null, updatedAt: null, balances: [{ currency: 'BRL', accruedCents: 9_000, availableCents: 9_000 }], payouts: [] });
    expect((await call<{ items: { payoutMethod: string }[] }>(h, 'sales.agent.list', {}, { session: founder })).items[0]!.payoutMethod).toBe('none');
    const err = await expectCode(createPayout(), 'invalid_state');
    expect(err.details).toMatchObject({ reason: 'no_payout_method' });
    expect((await expectCode(createPayout('USD'), 'invalid_state')).details).toMatchObject({ reason: 'nothing_available' });
    await expectCode(call(h, 'sales.agent.payout_create', { agentId: newId(), currency: 'BRL', reason: 'ninguém' }, { session: founder }), 'not_found');
    // Nothing was reserved by the refused attempt.
    expect(await available()).toBe(9_000);
  });

  it('the agent registers their own details: re-authenticated, validated, encrypted, audited without identifiers', async () => {
    const body = { countryCode: 'BR', legalName: 'Lucas Agente ME', taxId: { type: 'br.cpf', value: CPF }, pixKey: { type: 'phone', key: '+55 11 98888 7777' } };
    // The sign-in's own re-authentication has expired.
    h.advance(11 * 60_000);
    await expectCode(call(h, 'sales.agent.payout_details_set_own', body, { session: agent }), 'step_up_required');
    await stepUp(h, agent);
    await expectCode(call(h, 'sales.agent.payout_details_set_own', { ...body, taxId: { type: 'br.cpf', value: '11111111111' } }, { session: agent }), 'validation_failed');
    const badPix = await expectCode(call(h, 'sales.agent.payout_details_set_own', { ...body, pixKey: { type: 'cnpj', key: '123' } }, { session: agent }), 'validation_failed');
    expect(badPix.details).toMatchObject({ fields: { 'pixKey.key': 'validation.pix_key' } });
    expect(
      (await expectCode(call(h, 'sales.agent.payout_details_set_own', { ...body, pixKey: { type: 'email', key: 'not-an-email' } }, { session: agent }), 'validation_failed')).details,
    ).toMatchObject({ fields: { 'pixKey.key': 'validation.pix_key' } });
    expect((await expectCode(call(h, 'sales.agent.payout_details_set_own', { ...body, pixKey: { type: 'cpf', key: '123' } }, { session: agent }), 'validation_failed')).details).toMatchObject({
      fields: { 'pixKey.key': 'validation.pix_key' },
    });
    notes.length = 0;
    const saved = await call<Details>(h, 'sales.agent.payout_details_set_own', body, { session: agent });
    expect(saved).toMatchObject({ method: 'pix', legalName: 'Lucas Agente ME', taxIdType: 'br.cpf', taxId: '529.982.247-25', pixKeyType: 'phone', pixKeyHint: 'phone •••7777' });
    expect(saved.updatedAt).toBeTruthy();
    expect(notes.find((n) => n.kind === 'agent_payout.details_changed')).toMatchObject({ link: '/founder/agentes/meus-ganhos' });
    // Omitting the key keeps it.
    const kept = await call<Details>(h, 'sales.agent.payout_details_set_own', { countryCode: 'BR', legalName: 'Lucas A. ME', taxId: { type: 'br.cpf', value: CPF } }, { session: agent });
    expect(kept.pixKeyHint).toBe('phone •••7777');
    const row = await sys((tx) => tx.execute<{ pix: string; tax: string }>(sql`select pix_key_ciphertext as pix, tax_id_ciphertext as tax from sales_agents where id = ${agentId}`));
    expect(row.rows[0]!.pix).not.toContain('5511988887777');
    expect(row.rows[0]!.tax).not.toContain(CPF);
    const audit = await sys((tx) => tx.execute<{ after: unknown; before: unknown }>(sql`select before, after from audit_events where action = 'sales.agent.payout_details_set_own' order by occurred_at desc limit 1`));
    const logged = JSON.stringify(audit.rows[0]);
    expect(logged).toContain('phone •••7777');
    expect(logged).not.toContain(CPF);
    expect(logged).not.toContain('98888');
  });

  it('only the agent themself, with the permission, reaches their own details', async () => {
    await expectCode(call(h, 'sales.agent.payout_details_me', {}, { session: other }), 'not_found');
    await expectCode(call(h, 'sales.agent.payout_details_get', { agentId }, { session: agent }), 'permission_denied');
    await expectCode(call(h, 'sales.agent.payout_details_set', { agentId, countryCode: 'BR', legalName: 'Xx Yy', taxId: { type: 'br.cpf', value: CPF }, reason: 'teste de acesso' }, { session: agent }), 'permission_denied');
    await expectCode(call(h, 'sales.agent.payout_create', { agentId, currency: 'BRL', reason: 'para mim' }, { session: agent }), 'permission_denied');
    await expectCode(call(h, 'sales.agent.payout_details_get', { agentId: newId() }, { session: founder }), 'not_found');
  });
});

describe('payouts: approve → sent, reject and failures → back to the balance', () => {
  it('creates the payout with the destination fixed at request time and sends it on approval', async () => {
    await fresh();
    notes.length = 0;
    const p = await createPayout();
    expect(p).toMatchObject({ amountCents: 9_000, commissions: 2 });
    const row = await payoutRow(p.payoutId);
    expect(row).toMatchObject({ status: 'pending_approval', beneficiary_type: 'sales_agent', provider: 'asaas', method: 'pix', destination_hint: 'Pix phone •••7777' });
    expect(row.destination_ciphertext).toBeTruthy();
    expect(row.destination_ciphertext).not.toContain('98888');
    expect(await available()).toBe(0);
    expect(notes.find((n) => n.kind === 'payout.requested')).toMatchObject({ link: `/founder/afiliados/repasses/${p.payoutId}` });
    expect(notes.find((n) => n.kind === 'agent_payout.requested')).toMatchObject({ link: `/founder/agentes/meus-ganhos?repasse=${p.payoutId}` });
    // Not approved yet: nothing to send.
    expect(await sendPartnerPayout(h.services, p.payoutId)).toBe('skipped');

    // The Founder's payout queue shows agents next to partners.
    const list = await call<{ items: { id: string; beneficiaryType: string; agentName: string | null; partnerName: string | null }[] }>(h, 'platform.payout.list', { status: 'pending_approval' }, { session: founder });
    expect(list.items.find((i) => i.id === p.payoutId)).toMatchObject({ beneficiaryType: 'sales_agent', agentName: 'Lucas Agente', partnerName: null });
    const one = await call<{ agentId: string; balances: { currency: string; availableCents: number; earnedCents: number; paidOutCents: number }[]; recentEntries: unknown[] }>(h, 'platform.payout.get', { payoutId: p.payoutId }, { session: founder });
    expect(one).toMatchObject({ agentId, balances: [{ currency: 'BRL', availableCents: 0, earnedCents: 9_000, paidOutCents: 9_000 }], recentEntries: [] });

    // Changing the details afterwards does not move a payout already requested.
    await stepUp(h, agent);
    await call(h, 'sales.agent.payout_details_set_own', { countryCode: 'BR', legalName: 'Lucas A. ME', taxId: { type: 'br.cpf', value: CPF }, pixKey: { type: 'random', key: '123e4567-e89b-12d3-a456-426614174000' } }, { session: agent });

    await fresh();
    fake.requests.length = 0;
    await call(h, 'platform.payout.approve', { payoutId: p.payoutId }, { session: founder });
    const transfer = fake.last('POST', /asaas.*\/transfers$/);
    expect(transfer).toBeTruthy();
    expect(JSON.parse(transfer!.body!)).toMatchObject({ value: 90, pixAddressKey: '+5511988887777' });
    expect((await payoutRow(p.payoutId)).status).toBe('processing');
    // The provider confirms: the agent is told where the money went.
    await sys((tx) => tx.execute(sql`update payment_payouts set status = 'paid', paid_at = now() where id = ${p.payoutId}`));
    notes.length = 0;
    expect(await settlePartnerPayouts(h.services, [p.payoutId])).toEqual({ paid: 1, returned: 0 });
    expect(notes.find((n) => n.kind === 'agent_payout.paid')).toMatchObject({ userIds: [agent.userId], link: `/founder/agentes/meus-ganhos?repasse=${p.payoutId}` });
    expect(notes.find((n) => n.kind === 'agent_payout.paid')!.body['pt-BR']).toContain('Pix phone •••7777');
    // Paid commissions never come back.
    expect(await available()).toBe(0);
    await expectCode(createPayout(), 'invalid_state');
    const mine = await call<Details>(h, 'sales.agent.payout_details_me', {}, { session: agent });
    expect(mine.payouts[0]).toMatchObject({ id: p.payoutId, status: 'paid', commissions: 2 });
  });

  it('a rejected payout returns the commissions to the balance, never to a partner ledger', async () => {
    // The agent is also an affiliate: the partner program must not be credited.
    await fresh();
    await call(h, 'platform.partner.create', { kind: 'affiliate', displayName: 'Lucas Afiliado', email: 'lucas@agentes.com', countryCode: 'BR', invite: false }, { session: founder });
    await commission(5_000);
    const p = await createPayout();
    expect(await available()).toBe(0);
    notes.length = 0;
    await fresh();
    const rejected = await call<{ status: string; beneficiaryType: string }>(h, 'platform.payout.reject', { payoutId: p.payoutId, reason: 'conferir a chave Pix' }, { session: founder });
    expect(rejected).toMatchObject({ status: 'canceled', beneficiaryType: 'sales_agent' });
    expect(await available()).toBe(5_000);
    expect(notes.find((n) => n.kind === 'agent_payout.returned')).toMatchObject({ userIds: [agent.userId], link: `/founder/agentes/meus-ganhos?repasse=${p.payoutId}` });
    expect(notes.find((n) => n.kind === 'agent_payout.returned')!.body['pt-BR']).toContain('conferir a chave Pix');
    const ledger = await sys((tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from commission_entries where payout_id = ${p.payoutId}`));
    expect(ledger.rows[0]!.n).toBe(0);
    await expectCode(call(h, 'platform.payout.approve', { payoutId: p.payoutId }, { session: founder }), 'invalid_state');
    // Settling again does not notify twice.
    notes.length = 0;
    expect(await settlePartnerPayouts(h.services, [p.payoutId])).toEqual({ paid: 0, returned: 1 });
    expect(notes.filter((n) => n.kind === 'agent_payout.returned')).toHaveLength(1);
  });

  it('a provider failure while sending returns the commissions; they can be paid again', async () => {
    await fresh();
    const p = await createPayout();
    fake.failNext = 503;
    await fresh();
    await call(h, 'platform.payout.approve', { payoutId: p.payoutId }, { session: founder });
    expect((await payoutRow(p.payoutId)).status).toBe('failed');
    expect(await available()).toBe(5_000);
    expect(notes.find((n) => n.kind === 'agent_payout.returned' && n.link.endsWith(p.payoutId))).toBeTruthy();
    // The same commissions go into a new payout (sent to the details as they are now).
    await fresh();
    const again = await createPayout();
    expect(again).toMatchObject({ amountCents: 5_000, commissions: 1 });
    expect((await payoutRow(again.payoutId)).destination_hint).toBe('Pix random •••4000');
  });

  it('the maintenance job sends approved agent payouts that were left behind', async () => {
    const rows = await sys((tx) => tx.execute<{ id: string }>(sql`select id from payment_payouts where beneficiary_type = 'sales_agent' and status = 'pending_approval'`));
    const id = rows.rows[0]!.id;
    await sys((tx) => tx.execute(sql`update payment_payouts set status = 'approved' where id = ${id}`));
    h.advance(3 * 60_000);
    const m = await partnersMaintenance(h.services);
    expect(m.sent).toBeGreaterThanOrEqual(1);
    expect((await payoutRow(id)).status).toBe('processing');
  });
});

describe('the Founder manages payout details; Stripe abroad', () => {
  it('sets and removes an agent’s details with a reason, and the agent is told', async () => {
    await fresh();
    notes.length = 0;
    const set = await call<Details>(
      h,
      'sales.agent.payout_details_set',
      { agentId, countryCode: 'BR', legalName: 'Lucas Agente LTDA', taxId: { type: 'br.cnpj', value: '11222333000181' }, pixKey: { type: 'email', key: 'Lucas@Agentes.com' }, reason: 'pedido do agente por telefone' },
      { session: founder },
    );
    expect(set).toMatchObject({ legalName: 'Lucas Agente LTDA', taxId: '11.222.333/0001-81', pixKeyType: 'email', pixKeyHint: 'email •••.com', method: 'pix' });
    expect(notes.find((n) => n.kind === 'agent_payout.details_changed')!.userIds).toEqual([agent.userId]);
    const audit = await sys((tx) => tx.execute<{ reason: string }>(sql`select reason from audit_events where action = 'sales.agent.payout_details_set' order by occurred_at desc limit 1`));
    expect(audit.rows[0]!.reason).toBe('pedido do agente por telefone');
    await expectCode(call(h, 'sales.agent.payout_details_set', { agentId, countryCode: 'BR', legalName: 'Lucas', taxId: { type: 'br.cnpj', value: '1' }, reason: 'tentativa' }, { session: founder }), 'validation_failed');
    const removed = await call<Details>(h, 'sales.agent.payout_details_set', { agentId, countryCode: 'BR', legalName: 'Lucas Agente LTDA', taxId: { type: 'br.cnpj', value: '11222333000181' }, pixKey: null, reason: 'chave encerrada' }, { session: founder });
    expect(removed).toMatchObject({ method: 'none', pixKeyHint: null });
    await commission(2_000);
    expect((await expectCode(createPayout(), 'invalid_state')).details).toMatchObject({ reason: 'no_payout_method' });
  });

  it('agents abroad connect a Stripe account; payouts go there once Stripe enables them', async () => {
    await stepUp(h, agent);
    // Argentina has no payout provider: nothing to connect.
    await call(h, 'sales.agent.payout_details_set_own', { countryCode: 'AR', legalName: 'Lucas Agente', taxId: { type: 'ar.cuit', value: '20-12345678-6' } }, { session: agent }).catch(() => undefined);
    await sys((tx) => tx.execute(sql`update sales_agents set payout_country_code = 'AR' where id = ${agentId}`));
    await expectCode(call(h, 'sales.agent.payout_account_connect_own', {}, { session: agent }), 'provider_unavailable');
    // No legal name yet: Stripe gets the person's name.
    await sys((tx) => tx.execute(sql`update sales_agents set payout_country_code = 'PT', legal_name = null where id = ${agentId}`));
    const first = await call<{ url: string }>(h, 'sales.agent.payout_account_connect_own', {}, { session: agent });
    expect(first.url).toBeTruthy();
    const again = await call<{ url: string }>(h, 'sales.agent.payout_account_connect_own', {}, { session: agent });
    expect(again.url).toBeTruthy();
    const accounts = await sys((tx) => tx.execute<{ owner_type: string; n: number }>(sql`select owner_type, count(*)::int as n from payment_accounts where owner_user_id = ${agent.userId} group by owner_type`));
    expect(accounts.rows).toEqual([{ owner_type: 'sales_agent', n: 1 }]);
    let me = await call<Details>(h, 'sales.agent.payout_details_me', {}, { session: agent });
    expect(me).toMatchObject({ countryCode: 'PT', method: 'stripe', payoutAccount: { payoutsEnabled: false } });
    await commission(7_000, 'EUR');
    await fresh();
    expect((await expectCode(createPayout('EUR'), 'invalid_state')).details).toMatchObject({ reason: 'no_payout_method' });
    await sys((tx) => tx.execute(sql`update payment_accounts set status = 'active', payouts_enabled = true where owner_user_id = ${agent.userId} and owner_type = 'sales_agent'`));
    me = await call<Details>(h, 'sales.agent.payout_details_me', {}, { session: agent });
    expect(me.payoutAccount).toMatchObject({ status: 'active', payoutsEnabled: true });
    const p = await createPayout('EUR');
    const row = await payoutRow(p.payoutId);
    expect(row).toMatchObject({ provider: 'stripe', method: 'connected_account' });
    expect(row.account_id).toBeTruthy();
    await fresh();
    await call(h, 'platform.payout.approve', { payoutId: p.payoutId }, { session: founder });
    expect(fake.last('POST', /stripe\.com\/v1\/transfers$/)).toBeTruthy();
    expect((await payoutRow(p.payoutId)).status).not.toBe('approved');
    // A new country drops the Stripe account (it belongs to one country).
    await stepUp(h, agent);
    const back = await call<Details>(h, 'sales.agent.payout_details_set_own', { countryCode: 'BR', legalName: 'Lucas Agente', taxId: { type: 'br.cpf', value: CPF } }, { session: agent });
    expect(back).toMatchObject({ countryCode: 'BR', payoutAccount: null, method: 'none' });
  });
});

describe('settlement edge cases', () => {
  it('handles payouts without a hint, without commissions, and to people who are no longer agents', async () => {
    // A second agent with no countries is paid in Brazil by default.
    const userId = await makeUser(h, 'sem-pais@agentes.com', 'Sem País');
    const second = await call<{ id: string }>(h, 'sales.agent.upsert', { userId, kind: 'employee', commissionBp: 500, commissionMonths: 0 }, { session: founder });
    expect((await call<Details>(h, 'sales.agent.payout_details_get', { agentId: second.id }, { session: founder })).countryCode).toBe('BR');
    const insert = (beneficiaryUserId: string, status: 'paid' | 'failed') =>
      sys(async (tx) => {
        const id = newId();
        await tx.execute(sql`insert into payment_payouts (id, direction, beneficiary_type, beneficiary_user_id, provider, amount_cents, currency, method, status, description, idempotency_key)
          values (${id}, 'outgoing', 'sales_agent', ${beneficiaryUserId}, 'asaas', 1234, 'BRL', 'pix', ${status}, 'teste', ${`test:${id}`})`);
        return id;
      });
    const paidNoHint = await insert(userId, 'paid');
    const strangerPaid = await insert(other.userId, 'paid');
    const strangerFailed = await insert(other.userId, 'failed');
    notes.length = 0;
    expect(await settlePartnerPayouts(h.services, [paidNoHint, strangerPaid, strangerFailed])).toEqual({ paid: 1, returned: 0 });
    expect(notes.find((n) => n.kind === 'agent_payout.paid')!.body['pt-BR']).toContain('sua conta');
    expect(notes.some((n) => n.link.endsWith(strangerPaid) || n.link.endsWith(strangerFailed))).toBe(false);
    const details = await call<Details>(h, 'sales.agent.payout_details_get', { agentId: second.id }, { session: founder });
    expect(details.payouts).toEqual([expect.objectContaining({ id: paidNoHint, commissions: 0, status: 'paid' })]);
  });
});
