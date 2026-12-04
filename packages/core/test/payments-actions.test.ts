import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { newId, paymentAccounts, paymentCharges, paymentDisputes, paymentPayouts, withContext, type Tx } from '@af/db';
import { PaymentsRouter, receiveWebhook, type PaymentGateway } from '../src/index';
import { FakeProviders, SECRETS } from './fake-providers';
import { STRONG_PASSWORD, call, createHarness, expectCode, makeFounder, signIn, stepUp, type Harness, type Session } from './harness';

/**
 * Build 4 — the payments actions, every refusal and every optional path: accounts in countries
 * with fewer providers, providers lacking a capability, clinic-scoped reads, refunds the provider
 * settles later, disputes, payouts, the public payment page and the Founder's lists.
 */
let h: Harness;
let founder: Session;
let owner: Session;
let usOwner: Session;
let orgId: string;
let usOrgId: string;
let otherOrgId: string;
let clinicA: string;
let clinicB: string;
const fake = new FakeProviders();
let router: PaymentsRouter;

type Account = { id: string; provider: string; status: string; isDefault: boolean };
type Charge = { id: string; status: string; clinicId: string | null; checkoutUrl: string | null; refundedCents: number; refunds: { status: string; amountCents: number }[] };
type Page<T> = { items: T[]; nextCursor: string | null };

const sys = <T>(fn: (tx: Tx) => Promise<T>) => withContext(h.services.db, { scope: 'system' }, fn);
const gw = (id: string): PaymentGateway => router.gateway(id)!;
const tenant = (extra: { clinicId?: string } = {}) => ({ session: owner, tenant: { orgId, ...extra } });

async function without<T>(gateway: PaymentGateway, key: keyof PaymentGateway, fn: () => Promise<T>): Promise<T> {
  const g = gateway as unknown as Record<string, unknown>;
  const own = Object.prototype.hasOwnProperty.call(g, key);
  const prev = g[key];
  g[key] = undefined;
  try {
    return await fn();
  } finally {
    if (own) g[key] = prev;
    else delete g[key];
  }
}

async function makeOrg(name: string, email: string, extra: Record<string, unknown> = {}) {
  const o = await call<{ organizationId: string; clinicIds: string[]; ownerInvitationLink: string }>(h, 'platform.organization.create', { name, clinics: [{ name: `${name} Centro` }, { name: `${name} Sul` }], owner: { email, displayName: 'Dono' }, ...extra }, { session: founder });
  await call(h, 'auth.invitation.accept', { token: /convite\/([\w-]+)/.exec(o.ownerInvitationLink)![1]!, displayName: 'Dono', password: STRONG_PASSWORD });
  const s = await signIn(h, email);
  await stepUp(h, s);
  return { orgId: o.organizationId, clinicIds: o.clinicIds, owner: s };
}

async function insertCharge(values: Partial<typeof paymentCharges.$inferInsert> = {}) {
  const id = newId();
  const [row] = await sys((tx) =>
    tx
      .insert(paymentCharges)
      .values({
        id,
        organizationId: orgId,
        purpose: 'patient',
        provider: 'asaas',
        amountCents: 10_000,
        currency: 'BRL',
        methods: ['pix', 'boleto', 'card'],
        status: 'pending',
        description: 'Cobrança avulsa',
        linkToken: `tok_${id.replace(/-/g, '')}`,
        expiresAt: new Date(h.services.now().getTime() + 86_400_000),
        idempotencyKey: `test:${id}`,
        ...values,
      })
      .returning(),
  );
  return row!;
}

const pagarmeExtra = {
  bankAccount: { holderName: 'Clinica Lumi Ltda', holderDocument: '11222333000181', bank: '341', branchNumber: '1234', accountNumber: '12345', accountCheckDigit: '6', type: 'checking' },
  representative: { name: 'Marina Alves', document: '52998224725', email: 'marina@lumi.com.br', birthdate: '10/05/1985', monthlyIncome: 2_000_000, occupation: 'Dentista', phone: '+5511912345678' },
  annualRevenue: 120_000_000,
};

beforeAll(async () => {
  h = await createHarness('payact');
  router = new PaymentsRouter({ ...SECRETS, publicUrl: 'https://app.test' }, fake.fetch);
  Object.assign(h.services, { payments: router });
  founder = await makeFounder(h);
  const br = await makeOrg('Clínica Lumi', 'owner@lumi.com.br', { cnpj: '11.222.333/0001-81' });
  orgId = br.orgId;
  [clinicA, clinicB] = br.clinicIds as [string, string];
  owner = br.owner;
  const us = await makeOrg('Glow Studio', 'owner@glow.us', { countryCode: 'US' });
  usOrgId = us.orgId;
  usOwner = us.owner;
  otherOrgId = (await call<{ organizationId: string }>(h, 'platform.organization.create', { name: 'Clínica Outra', clinics: [{ name: 'Outra' }], owner: { email: 'dono@outra.com.br', displayName: 'Dono' } }, { session: founder })).organizationId;
});
afterAll(() => h.close());

describe('receiving accounts', () => {
  it('a country with fewer providers: the catalog’s defaults, and providers it does not allow are refused', async () => {
    const list = await call<{ countryCode: string; available: { provider: string; methods: string[]; maxInstallments: number }[] }>(h, 'payments.account.list', {}, { session: usOwner, tenant: { orgId: usOrgId } });
    expect(list.countryCode).toBe('US');
    expect(list.available).toEqual([expect.objectContaining({ provider: 'stripe', methods: ['card'], maxInstallments: 1 })]);
    await expectCode(call(h, 'payments.account.connect', { provider: 'asaas' }, { session: usOwner, tenant: { orgId: usOrgId } }), 'provider_unavailable');
    // No tax ID and no e-mail: the provider collects them on its own pages.
    const r = await call<{ account: Account; nextUrl: string | null }>(h, 'payments.account.connect', { provider: 'stripe' }, { session: usOwner, tenant: { orgId: usOrgId } });
    expect(r.nextUrl).toMatch(/^https:\/\/connect\.stripe\.com\//);
    const sent = decodeURIComponent(fake.last('POST', /stripe\.com\/v1\/accounts$/)!.body!);
    expect(sent).toContain('country=US');
    expect(sent).not.toContain('tax_id');
  });

  it('refuses an invalid e-mail and a provider that cannot open accounts', async () => {
    await expectCode(call(h, 'payments.account.connect', { provider: 'stripe', email: 'not-an-email' }, tenant()), 'validation_failed');
    await without(gw('stripe'), 'createConnectedAccount', () => expectCode(call(h, 'payments.account.connect', { provider: 'stripe' }, tenant()), 'provider_unavailable'));
    await expectCode(call(h, 'payments.account.refresh', { accountId: newId() }, tenant()), 'not_found');
  });

  it('an account opened without an onboarding step returns no next URL', async () => {
    const spy = vi.spyOn(gw('pagarme'), 'createConnectedAccount').mockResolvedValueOnce({ accountRef: 're_direct', status: 'active' });
    try {
      const r = await call<{ account: Account; nextUrl: string | null }>(h, 'payments.account.connect', { provider: 'pagarme', email: 'fin@lumi.com.br', pagarme: pagarmeExtra }, tenant());
      expect(r).toMatchObject({ nextUrl: null, account: { provider: 'pagarme', status: 'active' } });
    } finally {
      spy.mockRestore();
    }
  });

  it('OAuth: a provider without code exchange, tokens without expiry, and a seller already used elsewhere', async () => {
    const r = await call<{ account: Account; nextUrl: string }>(h, 'payments.account.connect', { provider: 'mercadopago' }, tenant());
    const pending = r.account;
    // A pending OAuth account has no provider account yet: no onboarding link, nothing to refresh.
    await expectCode(call(h, 'payments.account.onboarding_link', { accountId: pending.id }, tenant()), 'invalid_state');
    expect(await call<Account>(h, 'payments.account.refresh', { accountId: pending.id }, tenant())).toMatchObject({ id: pending.id, status: 'pending' });
    const state = new URL(r.nextUrl).searchParams.get('state')!;
    await without(gw('mercadopago'), 'exchangeAuthorizationCode', () => expectCode(call(h, 'payments.account.oauth_complete', { code: 'TG-code', state }, tenant()), 'provider_unavailable'));
    // A fresh authorization (the state above was used up).
    const state2 = 's'.repeat(32);
    await h.services.challenges.put(`pay-oauth:${state2}`, JSON.stringify({ accountId: pending.id, orgId, userId: owner.userId }), 900);
    const spy = vi.spyOn(gw('mercadopago'), 'exchangeAuthorizationCode').mockResolvedValueOnce({ accountRef: '987654321', status: 'active', credentials: { accessToken: 'APP_USR-x' } });
    try {
      expect(await call<Account>(h, 'payments.account.oauth_complete', { code: 'TG-code', state: state2 }, tenant())).toMatchObject({ status: 'active' });
    } finally {
      spy.mockRestore();
    }
    const [row] = await sys((tx) => tx.select().from(paymentAccounts).where(eq(paymentAccounts.id, pending.id)));
    expect(row!.credentialsExpiresAt).toBeNull();
    // Another clinic authorizing the same Mercado Pago seller is refused.
    const otherId = newId();
    await sys((tx) => tx.insert(paymentAccounts).values({ id: otherId, ownerType: 'organization', organizationId: otherOrgId, provider: 'mercadopago', countryCode: 'BR', currency: 'BRL', status: 'pending' }));
    const state3 = 't'.repeat(32);
    await h.services.challenges.put(`pay-oauth:${state3}`, JSON.stringify({ accountId: otherId, orgId: otherOrgId, userId: founder.userId }), 900);
    await expectCode(call(h, 'payments.account.oauth_complete', { code: 'TG-code', state: state3 }, { session: founder, tenant: { orgId: otherOrgId } }), 'conflict');
    // Disconnected (no open charges): it can no longer be the default.
    const off = await call<Account>(h, 'payments.account.disconnect', { accountId: pending.id, reason: 'trocamos de provedor' }, tenant());
    expect(off).toMatchObject({ status: 'disconnected', isDefault: false });
    await expectCode(call(h, 'payments.account.set_default', { accountId: pending.id }, tenant()), 'invalid_state');
  });
});

describe('charges', () => {
  let account: Account;

  beforeAll(async () => {
    fake.state.asaasAccountStatus = 'APPROVED';
    const r = await call<{ account: Account }>(h, 'payments.account.connect', { provider: 'asaas', email: 'financeiro@lumi.com.br' }, tenant());
    account = await call<Account>(h, 'payments.account.refresh', { accountId: r.account.id }, tenant());
    await call(h, 'payments.account.set_default', { accountId: account.id }, tenant());
  });

  it('validates the payer’s e-mail and phone', async () => {
    expect(account.status).toBe('active');
    await expectCode(call(h, 'payments.charge.create', { amountCents: 5_000, description: 'Consulta', payer: { name: 'Ana', email: 'ana@' } }, tenant()), 'validation_failed');
    await expectCode(call(h, 'payments.charge.create', { amountCents: 5_000, description: 'Consulta', payer: { name: 'Ana', phone: '12' } }, tenant()), 'validation_failed');
  });

  it('a provider answer without a hosted page or Pix has none on the charge', async () => {
    const spy = vi.spyOn(gw('asaas'), 'createCharge').mockResolvedValueOnce({ providerChargeRef: 'pay_bare', status: 'pending' });
    try {
      const c = await call<Charge & { pix: unknown; boleto: unknown }>(h, 'payments.charge.create', { amountCents: 5_000, description: 'Retorno', payer: { name: 'Bia' }, methods: ['pix'] }, tenant());
      expect(c).toMatchObject({ checkoutUrl: null, pix: null, boleto: null, status: 'pending' });
    } finally {
      spy.mockRestore();
    }
  });

  it('clinic-scoped lists and reads, with filters and pages', async () => {
    const source = newId();
    const party = newId();
    const a1 = await call<Charge>(h, 'payments.charge.create', { amountCents: 7_000, description: 'Toxina', payer: { name: 'Caio', partyType: 'patient', partyId: party, taxId: { type: 'br.cpf', value: '52998224725' } }, sourceType: 'beauty_plan', sourceId: source }, tenant({ clinicId: clinicA }));
    const a2 = await call<Charge>(h, 'payments.charge.create', { amountCents: 8_000, description: 'Preenchimento', payer: { name: 'Caio', partyType: 'patient', partyId: party, taxId: { type: 'br.cpf', value: '52998224725' } }, sourceType: 'beauty_plan', sourceId: source }, tenant({ clinicId: clinicA }));
    await call<Charge>(h, 'payments.charge.create', { amountCents: 9_000, description: 'Outra unidade', payer: { name: 'Davi', taxId: { type: 'br.cpf', value: '52998224725' } } }, tenant({ clinicId: clinicB }));
    expect(a1.clinicId).toBe(clinicA);
    const first = await call<Page<Charge>>(h, 'payments.charge.list', { limit: 1, status: 'pending', sourceType: 'beauty_plan', sourceId: source, payerPartyId: party }, tenant({ clinicId: clinicA }));
    expect(first.items.map((c) => c.id)).toEqual([a2.id]);
    expect(first.nextCursor).not.toBeNull();
    const second = await call<Page<Charge>>(h, 'payments.charge.list', { limit: 1, cursor: first.nextCursor!, sourceId: source }, tenant({ clinicId: clinicA }));
    expect(second).toMatchObject({ items: [{ id: a1.id }], nextCursor: null });
    const unitA = await call<Page<Charge>>(h, 'payments.charge.list', {}, tenant({ clinicId: clinicA }));
    expect(unitA.items.every((c) => c.clinicId === clinicA)).toBe(true);
    // Another unit of the same clinic does not see it.
    await expectCode(call(h, 'payments.charge.get', { chargeId: a1.id }, tenant({ clinicId: clinicB })), 'not_found');
  });

  it('cancels a charge that never reached a provider', async () => {
    const c = await insertCharge();
    expect((await call<Charge>(h, 'payments.charge.cancel', { chargeId: c.id, reason: 'lançado por engano' }, tenant())).status).toBe('canceled');
  });

  it('refunds the provider settles later count against what is left; repeats are idempotent', async () => {
    await expectCode(call(h, 'payments.charge.refund', { chargeId: newId(), reason: 'não existe' }, tenant()), 'not_found');
    const c = await insertCharge({ status: 'paid', providerChargeRef: 'pay_later', paidAt: new Date() });
    const spy = vi.spyOn(gw('asaas'), 'refund').mockResolvedValue({ providerRefundRef: 'rf_later', status: 'pending' });
    try {
      const r = await call<Charge>(h, 'payments.charge.refund', { chargeId: c.id, amountCents: 4_000, reason: 'desconto combinado', idempotencyKey: 'rf-1' }, tenant());
      expect(r).toMatchObject({ status: 'paid', refundedCents: 0, refunds: [{ status: 'pending', amountCents: 4_000 }] });
      expect(spy.mock.calls[0]![0].account).toEqual({ kind: 'platform' });
      const again = await call<Charge>(h, 'payments.charge.refund', { chargeId: c.id, amountCents: 4_000, reason: 'desconto combinado', idempotencyKey: 'rf-1' }, tenant());
      expect(again.refunds).toHaveLength(1);
      await expectCode(call(h, 'payments.charge.refund', { chargeId: c.id, amountCents: 7_000, reason: 'mais do que sobra' }, tenant()), 'refund_not_allowed');
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('disputes and payouts', () => {
  it('lists every dispute, answers only open ones, and works for providers without an evidence API', async () => {
    const c = await insertCharge({ status: 'disputed', providerChargeRef: 'pay_dp', paidAt: new Date() });
    const open = newId();
    const reviewing = newId();
    await sys((tx) =>
      tx.insert(paymentDisputes).values([
        { id: open, organizationId: orgId, chargeId: c.id, provider: 'asaas', providerDisputeRef: 'dp_open', status: 'needs_response', amountCents: 10_000, currency: 'BRL', reason: 'chargeback' },
        { id: reviewing, organizationId: orgId, chargeId: c.id, provider: 'asaas', providerDisputeRef: 'dp_review', status: 'under_review', amountCents: 10_000, currency: 'BRL', reason: 'chargeback' },
      ]),
    );
    const all = await call<{ items: { id: string }[] }>(h, 'payments.dispute.list', {}, tenant());
    expect(all.items.map((d) => d.id)).toEqual(expect.arrayContaining([open, reviewing]));
    await expectCode(call(h, 'payments.dispute.respond', { disputeId: newId(), evidence: 'Termo de consentimento assinado em 20/11.' }, tenant()), 'not_found');
    await expectCode(call(h, 'payments.dispute.respond', { disputeId: reviewing, evidence: 'Termo de consentimento assinado em 20/11.' }, tenant()), 'invalid_state');
    await call(h, 'payments.dispute.respond', { disputeId: open, evidence: 'Termo de consentimento assinado em 20/11.' }, tenant());
    const [row] = await sys((tx) => tx.select().from(paymentDisputes).where(eq(paymentDisputes.id, open)));
    expect(row).toMatchObject({ status: 'under_review', respondedBy: owner.userId });
  });

  it('filters open disputes by the words true/false and reads one with its response', async () => {
    const c = await insertCharge({ status: 'disputed', providerChargeRef: 'pay_dp2', paidAt: new Date() });
    const won = newId();
    const pending = newId();
    await sys((tx) =>
      tx.insert(paymentDisputes).values([
        { id: won, organizationId: orgId, chargeId: c.id, provider: 'asaas', providerDisputeRef: 'dp_won', status: 'won', amountCents: 5_000, currency: 'BRL', reason: 'fraud' },
        { id: pending, organizationId: orgId, chargeId: c.id, provider: 'asaas', providerDisputeRef: 'dp_pending', status: 'needs_response', amountCents: 5_000, currency: 'BRL', reason: 'fraud', evidenceDueBy: new Date(Date.now() + 5 * 86_400_000) },
      ]),
    );
    const open = await call<{ items: { id: string; status: string }[] }>(h, 'payments.dispute.list', { open: 'true' }, tenant());
    expect(open.items.map((d) => d.id)).toContain(pending);
    expect(open.items.map((d) => d.id)).not.toContain(won);
    expect(open.items.every((d) => ['needs_response', 'under_review'].includes(d.status))).toBe(true);
    const all = await call<{ items: { id: string }[] }>(h, 'payments.dispute.list', { open: 'false' }, tenant());
    expect(all.items.map((d) => d.id)).toEqual(expect.arrayContaining([won, pending]));
    await expectCode(call(h, 'payments.dispute.list', { open: 'yes' }, tenant()), 'validation_failed');
    expect((await call<{ items: { id: string }[] }>(h, 'payments.dispute.list', { open: false }, tenant())).items.map((d) => d.id)).toContain(won);

    const before = await call<{ status: string; evidenceNote: string | null; chargeId: string; evidenceDueBy: string | null }>(h, 'payments.dispute.get', { disputeId: pending }, tenant());
    expect(before).toMatchObject({ status: 'needs_response', evidenceNote: null, chargeId: c.id });
    expect(before.evidenceDueBy).not.toBeNull();
    await call(h, 'payments.dispute.respond', { disputeId: pending, evidence: 'Procedimento realizado, termo assinado e fotos do antes e depois.' }, tenant());
    const after = await call<{ status: string; evidenceNote: string; respondedByName: string | null; respondedAt: string | null }>(h, 'payments.dispute.get', { disputeId: pending }, tenant());
    expect(after).toMatchObject({ status: 'under_review', evidenceNote: 'Procedimento realizado, termo assinado e fotos do antes e depois.' });
    expect(after.respondedByName).not.toBeNull();
    expect(after.respondedAt).not.toBeNull();
    await expectCode(call(h, 'payments.dispute.get', { disputeId: newId() }, tenant()), 'not_found');
  });

  it('pages the clinic’s incoming payouts', async () => {
    for (const ref of ['po_p1', 'po_p2']) {
      const id = newId();
      await sys((tx) => tx.insert(paymentPayouts).values({ id, direction: 'incoming', beneficiaryType: 'organization', organizationId: orgId, provider: 'asaas', providerPayoutRef: ref, amountCents: 1_000, currency: 'BRL', method: 'provider', status: 'paid', description: 'provider payout', idempotencyKey: `t:${ref}` }));
    }
    const first = await call<Page<{ id: string }>>(h, 'payments.payout.list', { limit: 1 }, tenant());
    expect(first.items).toHaveLength(1);
    const second = await call<Page<{ id: string }>>(h, 'payments.payout.list', { limit: 1, cursor: first.nextCursor! }, tenant());
    expect(second.items).toHaveLength(1);
    expect(second.items[0]!.id).not.toBe(first.items[0]!.id);
    expect(second.nextCursor).toBeNull();
    const one = await call<{ id: string; status: string; description: string; failureReason: string | null }>(h, 'payments.payout.get', { payoutId: first.items[0]!.id }, tenant());
    expect(one).toMatchObject({ id: first.items[0]!.id, status: 'paid', description: 'provider payout', failureReason: null });
    await expectCode(call(h, 'payments.payout.get', { payoutId: newId() }, tenant()), 'not_found');
  });
});

describe('the public payment page', () => {
  const token = (c: { linkToken: string }) => c.linkToken;

  it('names the organization when the charge has no unit, and shows how to pay only while it is open', async () => {
    const paid = await insertCharge({ status: 'paid', paidAt: new Date(), checkoutUrl: 'https://pay.example/x', pixCopyPaste: '000201pix', boletoUrl: 'https://boleto.example/x' });
    const page = await call<{ clinicName: string; checkoutUrl: string | null; pix: unknown; boleto: unknown; paidAt: string | null }>(h, 'public.payment_link.get', { token: token(paid) });
    expect(page).toMatchObject({ clinicName: 'Clínica Lumi', checkoutUrl: null, pix: null, boleto: null });
    expect(page.paidAt).not.toBeNull();
    const open = await insertCharge({ clinicId: clinicA, checkoutUrl: 'https://pay.example/y', pixCopyPaste: '000201pix', boletoUrl: 'https://boleto.example/y' });
    const openPage = await call<{ clinicName: string; checkoutUrl: string | null; pix: { copyPaste: string } | null; boleto: { url: string } | null }>(h, 'public.payment_link.get', { token: token(open) });
    expect(openPage).toMatchObject({ clinicName: 'Clínica Lumi Centro', checkoutUrl: 'https://pay.example/y', pix: { copyPaste: '000201pix' }, boleto: { url: 'https://boleto.example/y' } });
  });

  it('refresh asks the provider only for open charges with a provider ref, and survives a slow provider', async () => {
    const spy = vi.spyOn(gw('asaas'), 'getCharge');
    try {
      const paid = await insertCharge({ status: 'paid', paidAt: new Date(), providerChargeRef: 'pay_pub_paid' });
      expect((await call<{ status: string }>(h, 'public.payment_link.refresh', { token: token(paid) })).status).toBe('paid');
      const local = await insertCharge();
      expect((await call<{ status: string }>(h, 'public.payment_link.refresh', { token: token(local) })).status).toBe('pending');
      expect(spy).not.toHaveBeenCalled();
      const slow = await insertCharge({ providerChargeRef: 'pay_pub_slow' });
      spy.mockRejectedValueOnce(new Error('timeout'));
      expect((await call<{ status: string }>(h, 'public.payment_link.refresh', { token: token(slow) })).status).toBe('pending');
      const done = await insertCharge({ providerChargeRef: 'pay_pub_done' });
      spy.mockResolvedValueOnce({ providerChargeRef: 'pay_pub_done', status: 'paid', amountCents: 10_000, refundedCents: 0, currency: 'BRL', method: 'pix' });
      expect((await call<{ status: string }>(h, 'public.payment_link.refresh', { token: token(done) })).status).toBe('paid');
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('the Founder’s payment lists', () => {
  it('filters and pages every clinic’s charges', async () => {
    await insertCharge({ status: 'failed' });
    await insertCharge({ status: 'failed', organizationId: otherOrgId });
    const failed = await call<Page<{ id: string; status: string; organizationName: string }>>(h, 'platform.payment.charges', { status: 'failed', purpose: 'patient', limit: 1 }, { session: founder });
    expect(failed.items[0]!.status).toBe('failed');
    const rest = await call<Page<{ id: string; status: string }>>(h, 'platform.payment.charges', { status: 'failed', purpose: 'patient', limit: 1, cursor: failed.nextCursor! }, { session: founder });
    expect(rest.items.map((c) => c.status)).toEqual(['failed']);
    expect(rest.items[0]!.id).not.toBe(failed.items[0]!.id);
    expect(rest.nextCursor).toBeNull();
    const subs = await call<Page<unknown>>(h, 'platform.payment.charges', { purpose: 'subscription' }, { session: founder });
    expect(subs.items).toEqual([]);
  });

  it('filters and pages the providers’ notifications; replaying an unknown one is refused', async () => {
    for (const n of [1, 2]) {
      const body = JSON.stringify({ id: `evt_list_${n}`, event: 'PAYMENT_CREATED', payment: { id: `pay_list_${n}` } });
      await receiveWebhook(h.services, 'asaas', Buffer.from(body), { 'asaas-access-token': SECRETS.asaas.webhookToken });
    }
    const first = await call<Page<{ id: string; provider: string }>>(h, 'platform.payment.events', { provider: 'asaas', limit: 1 }, { session: founder });
    expect(first.items[0]!.provider).toBe('asaas');
    const second = await call<Page<{ id: string }>>(h, 'platform.payment.events', { provider: 'asaas', limit: 1, cursor: first.nextCursor! }, { session: founder });
    expect(second.items[0]!.id).not.toBe(first.items[0]!.id);
    // An unknown provider name filters nothing out.
    const all = await call<Page<{ id: string }>>(h, 'platform.payment.events', { provider: 'paypal' }, { session: founder });
    expect(all.items.length).toBeGreaterThanOrEqual(2);
    await expectCode(call(h, 'platform.payment.event_replay', { eventId: newId() }, { session: founder }), 'not_found');
  });

  it('starts a reconciliation on demand, after the request commits', async () => {
    const before = await call<{ lastReconciliation: { startedAt: string } | null }>(h, 'platform.payment.overview', {}, { session: founder });
    expect(await call<{ status: string }>(h, 'platform.payment.reconcile', {}, { session: founder })).toMatchObject({ status: 'started' });
    await vi.waitFor(async () => {
      const after = await call<{ lastReconciliation: { startedAt: string; status: string } | null }>(h, 'platform.payment.overview', {}, { session: founder });
      expect(after.lastReconciliation).toMatchObject({ status: 'completed' });
      expect(after.lastReconciliation!.startedAt).not.toBe(before.lastReconciliation?.startedAt);
    });
  });

  it('clinic owners cannot read the Founder’s lists', async () => {
    await expectCode(call(h, 'platform.payment.charges', {}, { session: owner }), 'permission_denied');
    await expectCode(call(h, 'platform.payment.events', {}, { session: owner }), 'permission_denied');
    await expectCode(call(h, 'platform.payment.event_replay', { eventId: newId() }, { session: owner }), 'permission_denied');
    await expectCode(call(h, 'platform.payment.reconcile', {}, { session: owner }), 'permission_denied');
  });
});
