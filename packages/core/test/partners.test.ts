import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId, paymentPayouts, withContext } from '@af/db';
import { PaymentsRouter, bindNetworkNotifier, billingHooks, receiveWebhook, processPaymentEvent, type NetworkNotification } from '../src/index';
import { partnersMaintenance } from '../src/partners/program';
import { FakeProviders, SECRETS } from './fake-providers';
import { STRONG_PASSWORD, auditCount, call, createHarness, expectCode, makeFounder, signIn, stepUp, type Harness, type Session } from './harness';

let h: Harness;
let founder: Session;
let ana: Session;
let owner: Session;
let anaPartnerId: string;
let planId: string;
const fake = new FakeProviders();
const notes: NetworkNotification[] = [];

type Detail = { id: string; status: string; links: { code: string; url: string; clicks: number; signups: number; conversions: number }[]; balances: Balance[]; attributions: { status: string; rejectionReason: string | null }[] };
type Balance = { currency: string; pendingCents: number; availableCents: number; earnedCents: number; paidOutCents: number };
type Portal = { id: string; status: string; balances: Balance[]; links: { code: string }[]; referrals: unknown[]; payouts: { id: string; status: string }[]; tax: { taxId: string | null; pixKeyHint: string | null }; payoutMethod: string; minPayoutCents: number };

const sys = <T>(fn: Parameters<typeof withContext<T>>[2]) => withContext(h.services.db, { scope: 'system' }, fn);

async function newClinic(name: string, ownerEmail: string): Promise<{ orgId: string; ownerId: string; subscriptionId: string }> {
  const o = await call<{ organizationId: string; ownerInvitationLink: string }>(h, 'platform.organization.create', { name, clinics: [{ name }], owner: { email: ownerEmail, displayName: `${name} Owner` } }, { session: founder });
  await call(h, 'auth.invitation.accept', { token: /convite\/([\w-]+)/.exec(o.ownerInvitationLink)![1]!, displayName: `${name} Owner`, password: STRONG_PASSWORD });
  const sub = await call<{ id: string }>(h, 'platform.subscription.create', { organizationId: o.organizationId, planId, billingCycle: 'monthly', startTrial: false }, { session: founder });
  const u = await sys((tx) => tx.execute<{ user_id: string }>(sql`select user_id from memberships where organization_id = ${o.organizationId} limit 1`));
  return { orgId: o.organizationId, ownerId: u.rows[0]!.user_id, subscriptionId: sub.id };
}

const started = (c: { orgId: string; ownerId: string; subscriptionId: string }, code: string | null, userId = c.ownerId) =>
  sys((tx) => billingHooks.subscriptionStarted(tx, h.services, { organizationId: c.orgId, subscriptionId: c.subscriptionId, planId, trial: false, referralCode: code, promoCode: null, userId, at: h.services.now() }));

const paid = (c: { orgId: string; subscriptionId: string }, invoiceId: string, amountCents: number, sequence: number) =>
  sys((tx) =>
    billingHooks.invoicePaid(tx, h.services, {
      invoiceId,
      organizationId: c.orgId,
      subscriptionId: c.subscriptionId,
      planId,
      amountCents,
      currency: 'BRL',
      periodStart: h.services.now(),
      periodEnd: new Date(h.services.now().getTime() + 30 * 86_400_000),
      paidAt: h.services.now(),
      sequence,
    }),
  );

beforeAll(async () => {
  h = await createHarness('partners');
  Object.assign(h.services, { payments: new PaymentsRouter({ ...SECRETS, publicUrl: 'https://app.test' }, fake.fetch) });
  bindNetworkNotifier((_tx, _s, n) => {
    notes.push(n);
    return Promise.resolve();
  });
  founder = await makeFounder(h);
  const plan = await call<{ id: string }>(h, 'platform.plan.create', { code: 'solo', name: 'Solo', priceMonthlyCents: 29_900, priceAnnualCents: 299_000, status: 'active' }, { session: founder });
  planId = plan.id;
});
afterAll(() => h.close());

describe('the Founder sets up the program', () => {
  it('creates the mockup rule (20% for 12 months, 25% after 50 sales, 30% after 150) and the program rules', async () => {
    await expectCode(call(h, 'platform.commission.rule_create', { name: 'Bad', kind: 'percent', duration: 'one_off', recurringMonths: 3, tiers: [] }, { session: founder }), 'validation_failed');
    await expectCode(call(h, 'platform.commission.rule_create', { name: 'Bad', kind: 'percent', percentBp: 2000, duration: 'recurring', tiers: [{ minSales: 50, percentBp: 2500 }, { minSales: 10, percentBp: 3000 }] }, { session: founder }), 'validation_failed');
    await expectCode(call(h, 'platform.commission.rule_create', { name: 'Bad', kind: 'fixed', amountCents: 100, duration: 'one_off', tiers: [] }, { session: founder }), 'validation_failed');
    const rule = await call<{ id: string; isDefault: boolean }>(
      h,
      'platform.commission.rule_create',
      { name: 'Afiliados padrão', kind: 'percent', percentBp: 2000, duration: 'recurring', recurringMonths: 12, tiers: [{ minSales: 50, percentBp: 2500 }, { minSales: 150, percentBp: 3000 }], appliesTo: 'any', isDefault: true },
      { session: founder },
    );
    expect(rule.isDefault).toBe(true);
    const program = await call<{ holdDays: number }>(h, 'platform.commission.program_update', { holdDays: 30, minPayoutCents: { BRL: 5_000 } }, { session: founder });
    expect(program.holdDays).toBe(30);
    const listed = await call<{ items: { id: string }[] }>(h, 'platform.commission.rule_list', {}, { session: founder });
    expect(listed.items.map((r) => r.id)).toContain(rule.id);
  });

  it('registers an affiliate with a referral link and an invitation to the portal', async () => {
    const created = await call<Detail & { invitationLink: string }>(
      h,
      'platform.partner.create',
      { kind: 'affiliate', displayName: 'Ana Lopes', email: 'ana@lopes.com.br', origin: 'curso de HOF', link: { code: 'ANALOPES', landingPath: '/planos' } },
      { session: founder },
    );
    anaPartnerId = created.id;
    expect(created).toMatchObject({ status: 'pending', links: [{ code: 'ANALOPES' }] });
    expect(created.links[0]!.url).toBe('http://localhost:3000/r/analopes');
    expect(created.invitationLink).toMatch(/\/convite\//);
    expect(h.mailer.last('invitation')?.subject).toContain('programa de parceiros');
    await expectCode(call(h, 'platform.partner.create', { kind: 'affiliate', displayName: 'Dup', email: 'ANA@lopes.com.br' }, { session: founder }), 'already_exists');
    await expectCode(call(h, 'platform.partner.link_create', { partnerId: anaPartnerId, code: 'ANALOPES' }, { session: founder }), 'already_exists');
    // The invitation creates the account; the portal claims the partner record on first visit.
    await call(h, 'auth.invitation.accept', { token: /convite\/([\w-]+)/.exec(created.invitationLink)![1]!, displayName: 'Ana Lopes', password: STRONG_PASSWORD });
    ana = await signIn(h, 'ana@lopes.com.br');
    const portal = await call<Portal>(h, 'partner.portal.get', {}, { session: ana });
    expect(portal).toMatchObject({ id: anaPartnerId, status: 'active', payoutMethod: 'none', minPayoutCents: 5_000 });
  });

  it('records clicks without personal data and resolves codes and slugs', async () => {
    const r = await call<{ code: string; landingPath: string; utm: { source: string } }>(h, 'public.referral.resolve', { code: 'analopes' });
    expect(r).toMatchObject({ code: 'ANALOPES', landingPath: '/planos', utm: { source: 'referral' } });
    await call(h, 'public.referral.click', { code: 'ANALOPES', visitorId: crypto.randomUUID(), referrer: 'https://instagram.com/ana' });
    const row = await sys((tx) => tx.execute<{ ip: Buffer | null; host: string }>(sql`select ip_hash as ip, referrer_host as host from partner_link_clicks limit 1`));
    expect(row.rows[0]!.host).toBe('instagram.com');
    expect(Buffer.from(row.rows[0]!.ip!).length).toBe(32);
    await expectCode(call(h, 'public.referral.resolve', { code: 'NOPE-CODE' }), 'not_found');
  });
});

describe('attribution, accrual, reversal and tiers', () => {
  let aurora: Awaited<ReturnType<typeof newClinic>>;

  it('attributes a clinic that subscribed with the code, and accrues 20% of each paid invoice once', async () => {
    aurora = await newClinic('Aurora', 'marina@aurora.com.br');
    await started(aurora, 'analopes');
    const invoice = newId();
    await paid(aurora, invoice, 29_900, 1);
    await paid(aurora, invoice, 29_900, 1);
    const d = await call<Detail>(h, 'platform.partner.get', { partnerId: anaPartnerId }, { session: founder });
    expect(d.attributions[0]).toMatchObject({ status: 'active' });
    expect(d.links[0]).toMatchObject({ clicks: 1, signups: 1, conversions: 1 });
    expect(d.balances).toEqual([{ currency: 'BRL', pendingCents: 5_980, availableCents: 0, earnedCents: 5_980, paidOutCents: 0 }]);
    expect(notes.find((n) => n.kind === 'commission.created')).toMatchObject({ userIds: [ana.userId], link: expect.stringMatching(/^\/parceiro\/ganhos\?lancamento=/) as string });
    // A refund of half the invoice takes back half the commission.
    await sys((tx) => billingHooks.invoiceRefunded(tx, h.services, { invoiceId: invoice, organizationId: aurora.orgId, refundedCents: 14_950, currency: 'BRL', at: h.services.now() }));
    const after = await call<Portal>(h, 'partner.portal.get', {}, { session: ana });
    expect(after.balances[0]).toMatchObject({ pendingCents: 2_990, earnedCents: 2_990 });
  });

  it('refuses self-referrals and company-domain referrals, and keeps the first partner (first touch)', async () => {
    const self = await newClinic('Self', 'dono@self.com');
    await started(self, 'ANALOPES', ana.userId);
    const domain = await newClinic('Lopes Estética', 'socio@lopes.com.br');
    await started(domain, 'ANALOPES');
    const d = await call<Detail>(h, 'platform.partner.get', { partnerId: anaPartnerId }, { session: founder });
    expect(d.attributions.map((a) => a.rejectionReason).filter(Boolean).sort()).toEqual(['same_email_domain', 'self_referral']);
    const other = await call<Detail>(h, 'platform.partner.create', { kind: 'partner', displayName: 'Distribuidora Vértice', email: 'contato@vertice.com', dealLabel: '8% por pedido', link: { code: 'VERTICE' }, invite: false }, { session: founder });
    await started(aurora, 'VERTICE');
    const v = await call<Detail>(h, 'platform.partner.get', { partnerId: other.id }, { session: founder });
    expect(v.attributions[0]).toMatchObject({ status: 'rejected', rejectionReason: 'partner_inactive' });
  });

  it('raises the rate when the partner reaches a tier', async () => {
    const tiered = await call<{ id: string }>(h, 'platform.commission.rule_create', { name: 'Escada', kind: 'percent', percentBp: 1000, duration: 'recurring', tiers: [{ minSales: 2, percentBp: 3000 }] }, { session: founder });
    await call(h, 'platform.partner.update', { partnerId: anaPartnerId, commissionRuleId: tiered.id }, { session: founder });
    const sorriso = await newClinic('Sorriso', 'paulo@sorriso.com.br');
    await started(sorriso, 'ANALOPES');
    await paid(sorriso, newId(), 10_000, 1);
    const ledger = await call<{ items: { kind: string; amountCents: number; rateBp: number | null; organizationName: string | null }[] }>(h, 'platform.commission.ledger', { partnerId: anaPartnerId }, { session: founder });
    expect(ledger.items[0]).toMatchObject({ kind: 'accrual', amountCents: 3_000, rateBp: 3000, organizationName: 'Sorriso' });
    await expectCode(call(h, 'platform.commission.rule_archive', { ruleId: tiered.id, archived: true }, { session: founder }), 'conflict');
  });
});

describe('maturity, tax data and payouts', () => {
  let payoutId: string;

  it('pays out only matured commissions above the minimum, by Pix, after the Founder approves', async () => {
    await expectCode(call(h, 'partner.portal.request_payout', { currency: 'BRL' }, { session: ana }), 'invalid_state');
    h.advance(31 * 86_400_000);
    // A month later every web session has expired: both sign in again.
    ana = await signIn(h, 'ana@lopes.com.br', STRONG_PASSWORD, ana);
    founder = await signIn(h, 'founder@example.com', STRONG_PASSWORD, founder);
    const portal = await call<Portal>(h, 'partner.portal.get', {}, { session: ana });
    expect(portal.balances[0]).toMatchObject({ pendingCents: 0, availableCents: 5_990 });
    await expectCode(call(h, 'partner.portal.request_payout', { currency: 'BRL' }, { session: ana }), 'invalid_state');
    // Past the sign-in's own re-authentication window, changing where the money goes asks again.
    h.advance(11 * 60_000);
    await expectCode(call(h, 'partner.portal.update_tax', { legalName: 'Ana Lopes', taxId: { type: 'br.cpf', value: '52998224725' } }, { session: ana }), 'step_up_required');
    await stepUp(h, ana);
    await expectCode(call(h, 'partner.portal.update_tax', { legalName: 'Ana Lopes', taxId: { type: 'br.cpf', value: '1' } }, { session: ana }), 'validation_failed');
    await expectCode(call(h, 'partner.portal.update_tax', { legalName: 'Ana Lopes', taxId: { type: 'br.cpf', value: '52998224725' }, pixKey: { type: 'cpf', key: '123' } }, { session: ana }), 'validation_failed');
    const taxed = await call<Portal>(h, 'partner.portal.update_tax', { legalName: 'Ana Lopes', taxId: { type: 'br.cpf', value: '52998224725' }, pixKey: { type: 'email', key: 'Ana@Lopes.com.br' } }, { session: ana });
    expect(taxed).toMatchObject({ payoutMethod: 'pix', tax: { taxId: '529.982.247-25', pixKeyHint: 'email •••m.br' } });
    await expectCode(call(h, 'partner.portal.request_payout', { currency: 'BRL', amountCents: 4_000 }, { session: ana }), 'invalid_state');
    payoutId = (await call<{ payoutId: string }>(h, 'partner.portal.request_payout', { currency: 'BRL' }, { session: ana })).payoutId;
    const reserved = await call<Portal>(h, 'partner.portal.get', {}, { session: ana });
    expect(reserved.balances[0]).toMatchObject({ availableCents: 0, paidOutCents: 5_990 });
    await expectCode(call(h, 'partner.portal.request_payout', { currency: 'BRL' }, { session: ana }), 'invalid_state');
    expect(notes.find((n) => n.kind === 'payout.requested')?.link).toBe(`/founder/afiliados/repasses/${payoutId}`);
    await expectCode(call(h, 'platform.payout.approve', { payoutId }, { session: ana }), 'permission_denied');
    await expectCode(call(h, 'platform.payout.approve', { payoutId }, { session: founder }), 'step_up_required');
    await stepUp(h, founder);
    const approved = await call<{ status: string; destinationHint: string }>(h, 'platform.payout.approve', { payoutId }, { session: founder });
    expect(approved.status).toBe('approved');
    const sent = await sys((tx) => tx.select().from(paymentPayouts).where(sql`id = ${payoutId}`));
    expect(sent[0]).toMatchObject({ status: 'processing', provider: 'asaas', method: 'pix' });
    expect(JSON.parse(fake.last('POST', /transfers$/)!.body!)).toMatchObject({ value: 59.9, pixAddressKey: 'ana@lopes.com.br', pixAddressKeyType: 'EMAIL' });
    await expectCode(call(h, 'platform.payout.approve', { payoutId }, { session: founder }), 'invalid_state');
  });

  it('settles from the provider’s notification and tells the partner', async () => {
    const [row] = await sys((tx) => tx.select().from(paymentPayouts).where(sql`id = ${payoutId}`));
    const body = JSON.stringify({ id: 'evt_partner_tr', event: 'TRANSFER_DONE', transfer: { id: row!.providerPayoutRef, status: 'DONE', value: 59.9 } });
    const r = await receiveWebhook(h.services, 'asaas', Buffer.from(body), { 'asaas-access-token': SECRETS.asaas.webhookToken });
    await processPaymentEvent(h.services, r.eventId);
    const m = await partnersMaintenance(h.services);
    expect(m.paid).toBeGreaterThanOrEqual(1);
    expect(notes.find((n) => n.kind === 'payout.paid')).toMatchObject({ userIds: [ana.userId], link: `/parceiro/repasses?repasse=${payoutId}` });
  });

  it('a rejected or failed payout returns the money to the balance, once', async () => {
    await call(h, 'platform.commission.adjust', { partnerId: anaPartnerId, amountCents: 10_000, currency: 'BRL', reason: 'bônus de lançamento' }, { session: founder });
    const p1 = await call<{ payoutId: string }>(h, 'platform.payout.create', { partnerId: anaPartnerId, currency: 'BRL' }, { session: founder });
    const rejected = await call<{ status: string }>(h, 'platform.payout.reject', { payoutId: p1.payoutId, reason: 'dados bancários divergentes' }, { session: founder });
    expect(rejected.status).toBe('canceled');
    expect((await call<Portal>(h, 'partner.portal.get', {}, { session: ana })).balances[0]!.availableCents).toBe(10_000);
    // A payout the provider failed (e.g. invalid Pix key) also returns, through maintenance.
    const p2 = await call<{ payoutId: string }>(h, 'platform.payout.create', { partnerId: anaPartnerId, currency: 'BRL', amountCents: 6_000 }, { session: founder });
    await sys((tx) => tx.update(paymentPayouts).set({ status: 'failed', failureReason: 'invalid key' }).where(sql`id = ${p2.payoutId}`));
    await partnersMaintenance(h.services);
    await partnersMaintenance(h.services);
    expect((await call<Portal>(h, 'partner.portal.get', {}, { session: ana })).balances[0]!.availableCents).toBe(10_000);
    expect(notes.filter((n) => n.kind === 'payout.failed')).toHaveLength(2);
    const payouts = await call<{ items: { id: string; status: string; partnerName: string }[] }>(h, 'platform.payout.list', {}, { session: founder });
    expect(payouts.items.map((p) => p.status).sort()).toEqual(['canceled', 'failed', 'paid']);
    expect(payouts.items[0]!.partnerName).toBe('Ana Lopes');
    const one = await call<{ balances: Balance[] }>(h, 'platform.payout.get', { payoutId: p2.payoutId }, { session: founder });
    expect(one.balances[0]!.availableCents).toBe(10_000);
  });
});

describe('the console, the portal and permissions', () => {
  it('shows the screen-16 figures', async () => {
    const o = await call<{ partners: number; signups: number; subscriptions: number; commissions: { currency: string; earnedCents: number }[]; defaultRule: { percentBp: number } }>(h, 'platform.partner.overview', { kind: 'affiliate' }, { session: founder });
    expect(o).toMatchObject({ partners: 1, signups: 2, subscriptions: 2, defaultRule: { percentBp: 2000 } });
    expect(o.commissions[0]).toEqual({ currency: 'BRL', earnedCents: 2_990 + 3_000 + 10_000 });
    const list = await call<{ items: { displayName: string; clicks: number; sales: number; commissionCents: number }[] }>(h, 'platform.partner.list', { kind: 'affiliate' }, { session: founder });
    expect(list.items[0]).toMatchObject({ displayName: 'Ana Lopes', clicks: 1, sales: 2, commissionCents: 15_990 });
    const partnersOnly = await call<{ items: { dealLabel: string }[] }>(h, 'platform.partner.list', { kind: 'partner', q: 'vért' }, { session: founder });
    expect(partnersOnly.items[0]!.dealLabel).toBe('8% por pedido');
  });

  it('the portal is the partner’s alone; the console is the platform’s', async () => {
    owner = await signIn(h, 'marina@aurora.com.br', STRONG_PASSWORD);
    await expectCode(call(h, 'partner.portal.get', {}, { session: owner }), 'not_found');
    await expectCode(call(h, 'platform.partner.list', {}, { session: owner }), 'permission_denied');
    await expectCode(call(h, 'platform.partner.get', { partnerId: anaPartnerId }, { session: ana }), 'permission_denied');
    const link = await call<{ code: string }>(h, 'partner.portal.link_create', { label: 'Instagram' }, { session: ana });
    expect(link.code).toMatch(/^ANALOPES\d+$/);
    const ledger = await call<{ items: unknown[] }>(h, 'partner.portal.ledger', { limit: 2 }, { session: ana });
    expect(ledger.items).toHaveLength(2);
  });

  it('suspends, deletes and restores partners (soft delete), audited', async () => {
    const v = await call<{ items: { id: string }[] }>(h, 'platform.partner.list', { kind: 'partner' }, { session: founder });
    const id = v.items[0]!.id;
    await expectCode(call(h, 'platform.partner.set_status', { partnerId: id, status: 'active', reason: 'sem conta ainda' }, { session: founder }), 'invalid_state');
    await call(h, 'platform.partner.delete', { partnerId: id, reason: 'contrato encerrado' }, { session: founder });
    const deleted = await call<{ items: { id: string }[] }>(h, 'platform.partner.list', { status: 'deleted' }, { session: founder });
    expect(deleted.items.map((p) => p.id)).toEqual([id]);
    await call(h, 'platform.partner.restore', { partnerId: id }, { session: founder });
    const s = await call<{ status: string }>(h, 'platform.partner.set_status', { partnerId: anaPartnerId, status: 'suspended', reason: 'auditoria de fraude' }, { session: founder });
    expect(s.status).toBe('suspended');
    await expectCode(call(h, 'public.referral.resolve', { code: 'ANALOPES' }), 'not_found');
    expect(await auditCount(h, { action: 'platform.partner.set_status' })).toBeGreaterThanOrEqual(1);
    const re = await call<{ invitationLink: string }>(h, 'platform.partner.invite', { partnerId: id }, { session: founder });
    expect(re.invitationLink).toMatch(/\/convite\//);
  });
});
