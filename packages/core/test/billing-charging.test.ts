import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dunningActions, invoices, promoLinks, subscriptions, withContext, type Tx } from '@af/db';
import { NotConnectedPaymentProvider, PaymentsRouter, billingHooks, resolveEntitlements, type InvoiceEvent, type InvoiceRefundEvent, type SubscriptionEndedEvent } from '../src/index';
import { addCycle, applySubscriptionEvent, chargedAmount, createInvoice, dunningPolicyFor, markInvoiceFailed, markInvoicePaid, nextInvoiceNumber, runDunning } from '../src/billing/charging';
import type { NormalizedEvent } from '../src/payments/types';
import { FakeProviders, SECRETS } from './fake-providers';
import { STRONG_PASSWORD, call, createHarness, expectCode, makeFounder, signIn, stepUp, type Harness, type Session } from './harness';

/**
 * Build 4 — subscription charging in depth: checkout validations, plan changes, cancellation and
 * resumption at every provider shape, invoices (numbering, payment, failure, refunds), every
 * provider subscription event and every dunning step. Dates are moved by ageing rows (never the
 * clock: sessions and webhook signatures stay valid).
 */
let h: Harness;
let founder: Session;
const fake = new FakeProviders();
const paid: InvoiceEvent[] = [];
const refunded: InvoiceRefundEvent[] = [];
const ended: SubscriptionEndedEvent[] = [];
const plan: Record<'solo' | 'clinic' | 'hidden' | 'promo' | 'noseats' | 'unlimited', { id: string }> = {} as never;
const DAY = 86_400_000;

type SubRow = typeof subscriptions.$inferSelect;
type InvRow = typeof invoices.$inferSelect;
type Sub = { id: string; status: string; planId: string; billingCycle: string; unitPriceCents: number; nextChargeCents: number; cancelAtPeriodEnd: boolean; provider: string | null; currency: string };
type Invoice = { id: string; number: string; status: string; totalCents: number; hostedUrl: string | null; receiptNumber: string | null };

const sys = <T>(fn: (tx: Tx) => Promise<T>) => withContext(h.services.db, { scope: 'system' }, fn);
const exec = (statement: ReturnType<typeof sql>) => sys((tx) => tx.execute(statement));
const subOf = async (id: string): Promise<SubRow> => (await sys((tx) => tx.select().from(subscriptions).where(eq(subscriptions.id, id))))[0]!;
const liveSubOf = async (orgId: string): Promise<SubRow> =>
  (await sys((tx) => tx.select().from(subscriptions).where(and(eq(subscriptions.organizationId, orgId), sql`${subscriptions.status} <> 'canceled'`))))[0]!;
const invByRef = async (ref: string): Promise<InvRow> => (await sys((tx) => tx.select().from(invoices).where(eq(invoices.providerInvoiceRef, ref))))[0]!;
const invById = async (id: string): Promise<InvRow> => (await sys((tx) => tx.select().from(invoices).where(eq(invoices.id, id))))[0]!;
const event = (provider: 'stripe' | 'asaas', e: Record<string, unknown>) => sys((tx) => applySubscriptionEvent(tx, h.services, provider, e as unknown as Extract<NormalizedEvent, { kind: 'subscription' }>));
const invoiceEvent = (providerSubscriptionRef: string, providerInvoiceRef: string, status: string, extra: Record<string, unknown> = {}) => ({
  kind: 'subscription_invoice',
  providerSubscriptionRef,
  providerInvoiceRef,
  status,
  amountCents: 29_900,
  currency: 'BRL',
  dueAt: new Date(h.services.now().getTime() + 5 * DAY),
  paidAt: null,
  hostedUrl: null,
  attempt: null,
  failureReason: null,
  ...extra,
});

/** A Founder session whose last re-authentication is older than the step-up window. */
async function staleFounder(): Promise<Session> {
  const s = await signIn(h, 'founder@example.com', STRONG_PASSWORD, { totpSecret: founder.totpSecret });
  await exec(sql`update sessions set step_up_at = now() - interval '1 hour' where id = ${s.actor.sessionId}`);
  return s;
}

let orgSeq = 0;
async function makeOrg(name: string, extra: Record<string, unknown> = {}): Promise<{ orgId: string; owner: Session }> {
  const email = `dono${++orgSeq}@cobranca.test`;
  const o = await call<{ organizationId: string; ownerInvitationLink: string }>(h, 'platform.organization.create', { name, clinics: [{ name: `${name} Centro` }], owner: { email, displayName: 'Dono' }, ...extra }, { session: founder });
  await call(h, 'auth.invitation.accept', { token: /convite\/([\w-]+)/.exec(o.ownerInvitationLink)![1]!, displayName: 'Dono', password: STRONG_PASSWORD });
  const owner = await signIn(h, email);
  await stepUp(h, owner);
  return { orgId: o.organizationId, owner };
}

/** A subscription the Founder created by hand (no provider), optionally moved into a provider's shape. */
async function manualSub(name: string, patch: { provider?: string; ref?: string; customerRef?: string; country?: string | null; status?: string; planId?: string; cycle?: 'monthly' | 'annual' } = {}) {
  const o = await call<{ organizationId: string }>(h, 'platform.organization.create', { name, clinics: [{ name: `${name} Centro` }], owner: { email: `m${++orgSeq}@cobranca.test`, displayName: 'Dono' } }, { session: founder });
  await call(h, 'platform.subscription.create', { organizationId: o.organizationId, planId: patch.planId ?? plan.solo.id, billingCycle: patch.cycle ?? 'monthly', startTrial: false }, { session: founder });
  const s = await liveSubOf(o.organizationId);
  await exec(sql`update subscriptions set provider = ${patch.provider ?? null}, provider_ref = ${patch.ref ?? null}, provider_customer_ref = ${patch.customerRef ?? null},
                 country_code = ${patch.country === undefined ? null : patch.country}, status = ${patch.status ?? s.status} where id = ${s.id}`);
  return { orgId: o.organizationId, subId: s.id };
}

beforeAll(async () => {
  h = await createHarness('billcharge');
  Object.assign(h.services, { payments: new PaymentsRouter({ ...SECRETS, publicUrl: 'https://app.test' }, fake.fetch) });
  billingHooks.onInvoicePaid((_tx, _s, e) => Promise.resolve(void paid.push(e)));
  billingHooks.onInvoiceRefunded((_tx, _s, e) => Promise.resolve(void refunded.push(e)));
  billingHooks.onSubscriptionEnded((_tx, _s, e) => Promise.resolve(void ended.push(e)));
  founder = await makeFounder(h);
  const mk = (code: string, fields: Record<string, unknown>) => call<{ id: string }>(h, 'platform.plan.create', { code, status: 'active', ...fields }, { session: founder });
  plan.solo = await mk('solo', { name: 'Solo', priceMonthlyCents: 29_900, priceAnnualCents: 299_000, trialDays: 14, entitlements: [{ key: 'limit.units', enabled: true, limitValue: 1 }, { key: 'module.copilot', enabled: true }] });
  plan.clinic = await mk('clinica', { name: 'Clínica', priceMonthlyCents: 89_900, priceAnnualCents: 899_000, entitlements: [{ key: 'limit.units', enabled: true, limitValue: 5 }] });
  plan.hidden = await mk('interno', { name: 'Interno', priceMonthlyCents: 1_000, priceAnnualCents: 10_000, visibility: 'hidden' });
  plan.promo = await mk('verao', { name: 'Pacote Verão', priceMonthlyCents: 19_900, priceAnnualCents: 199_000, visibility: 'promotional' });
  plan.noseats = await mk('semassentos', { name: 'Sem assentos', priceMonthlyCents: 9_900, priceAnnualCents: 99_000, entitlements: [{ key: 'limit.units', enabled: true, limitValue: null }, { key: 'limit.seats', enabled: false }] });
  plan.unlimited = await mk('ilimitado', { name: 'Ilimitado', priceMonthlyCents: 49_900, priceAnnualCents: 499_000, entitlements: [{ key: 'limit.units', enabled: true, limitValue: null }] });
  await call(h, 'platform.promo_code.create', { code: 'FIXO10', discountKind: 'fixed', amountOffCents: 1_000, durationCycles: 2 }, { session: founder });
  const linked = await call<{ id: string }>(h, 'platform.promo_code.create', { code: 'LINKCODE', discountKind: 'percent', percentBp: 1_000, durationCycles: 1, perCustomerLimit: 5 }, { session: founder });
  await call(h, 'platform.promo_code.create', { code: 'OUTRO', discountKind: 'percent', percentBp: 500 }, { session: founder });
  await call(h, 'platform.promo_link.create', { promoCodeId: linked.id, slug: 'link-promo' }, { session: founder });
  await call(h, 'platform.country.set_plan_prices', { countryCode: 'PT', prices: [{ planId: plan.solo.id, priceMonthlyCents: 4_900, priceAnnualCents: 49_000 }] }, { session: founder });
  await call(h, 'platform.country.set_sale', { countryCode: 'PT', enabled: true, reason: 'lançamento em Portugal' }, { session: founder });
});
afterAll(() => h.close());

describe('the payment provider placeholder', () => {
  it('reports "not connected" and refuses to charge', async () => {
    const p = new NotConnectedPaymentProvider();
    expect(await p.status()).toMatchObject({ connected: false, provider: null, capabilities: [] });
    await expect(p.charge()).rejects.toThrow('payment_provider_not_connected');
  });
});

describe('catalog, quote and checkout validations', () => {
  let orgId: string;
  let owner: Session;
  const t = () => ({ session: owner, tenant: { orgId } });

  it('lists only public plans sold in the country, and no providers when payments are not connected', async () => {
    ({ orgId, owner } = await makeOrg('Clínica Catálogo', { cnpj: '11.222.333/0001-81' }));
    const offers = await call<{ providers: string[]; items: { planId: string }[] }>(h, 'billing.plan.catalog', {}, t());
    expect(offers.providers).toEqual(['asaas', 'stripe']);
    const ids = offers.items.map((i) => i.planId);
    expect(ids).toEqual(expect.arrayContaining([plan.solo.id, plan.clinic.id, plan.noseats.id]));
    expect(ids).not.toContain(plan.hidden.id);
    expect(ids).not.toContain(plan.promo.id);
    const router = h.services.payments;
    Object.assign(h.services, { payments: new NotConnectedPaymentProvider() });
    try {
      expect((await call<{ providers: string[] }>(h, 'billing.plan.catalog', {}, t())).providers).toEqual([]);
    } finally {
      Object.assign(h.services, { payments: router });
    }
  });

  it('previews: no promotion, hidden and unknown plans, promotional plans, links and fixed discounts', async () => {
    const plain = await call<{ discountCycles: number | null; discountCents: number; firstChargeCents: number }>(h, 'billing.checkout.preview', { planId: plan.clinic.id, billingCycle: 'annual' }, t());
    expect(plain).toMatchObject({ discountCycles: null, discountCents: 0, firstChargeCents: 899_000 });
    await expectCode(call(h, 'billing.checkout.preview', { planId: plan.hidden.id, billingCycle: 'monthly' }, t()), 'plan_unavailable');
    await expectCode(call(h, 'billing.checkout.preview', { planId: '01900000-0000-7000-8000-000000000000', billingCycle: 'monthly' }, t()), 'plan_unavailable');
    const promoOnly = await expectCode(call(h, 'billing.checkout.preview', { planId: plan.promo.id, billingCycle: 'monthly' }, t()), 'plan_unavailable');
    expect(promoOnly.details).toMatchObject({ reason: 'promotional_plan' });
    expect(await call(h, 'billing.checkout.preview', { planId: plan.promo.id, billingCycle: 'monthly', promoCode: 'OUTRO' }, t())).toMatchObject({ firstChargeCents: 18_905 });
    const unknown = await expectCode(call(h, 'billing.checkout.preview', { planId: plan.solo.id, billingCycle: 'monthly', promoLinkSlug: 'nao-existe' }, t()), 'promo_invalid');
    expect(unknown.details).toMatchObject({ reason: 'unknown_link' });
    const mismatch = await expectCode(call(h, 'billing.checkout.preview', { planId: plan.solo.id, billingCycle: 'monthly', promoLinkSlug: 'link-promo', promoCode: 'OUTRO' }, t()), 'promo_invalid');
    expect(mismatch.details).toMatchObject({ reason: 'link_code_mismatch' });
    expect(await call(h, 'billing.checkout.preview', { planId: plan.solo.id, billingCycle: 'monthly', promoLinkSlug: 'link-promo' }, t())).toMatchObject({ discountCents: 2_990, discountCycles: 1 });
    expect(await call(h, 'billing.checkout.preview', { planId: plan.solo.id, billingCycle: 'monthly', promoLinkSlug: 'link-promo', promoCode: 'linkcode' }, t())).toMatchObject({ discountCents: 2_990 });
    expect(await call(h, 'billing.checkout.preview', { planId: plan.solo.id, billingCycle: 'monthly', promoCode: 'FIXO10' }, t())).toMatchObject({ discountCents: 1_000, firstChargeCents: 28_900, discountCycles: 2 });
  });

  it('refuses a provider the country does not offer for subscriptions', async () => {
    const e = await expectCode(call(h, 'billing.checkout.create', { planId: plan.solo.id, billingCycle: 'monthly', provider: 'pagarme' }, t()), 'provider_unavailable');
    expect(e.details).toMatchObject({ country: 'BR' });
  });

  it('a Stripe checkout through a promo link counts the conversion; a new checkout replaces the abandoned one', async () => {
    const first = await call<{ subscription: Sub; checkoutUrl: string }>(h, 'billing.checkout.create', { planId: plan.solo.id, billingCycle: 'monthly', provider: 'stripe', promoLinkSlug: 'link-promo' }, t());
    expect(first.subscription).toMatchObject({ status: 'incomplete', provider: 'stripe', nextChargeCents: 26_910 });
    expect(first.checkoutUrl).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    const [link] = await sys((tx) => tx.select().from(promoLinks).where(eq(promoLinks.slug, 'link-promo')));
    expect(link!.conversionsCount).toBe(1);
    const second = await call<{ subscription: Sub; checkoutUrl: string | null }>(h, 'billing.checkout.create', { planId: plan.clinic.id, billingCycle: 'annual', promoCode: 'FIXO10' }, t());
    expect(second.subscription).toMatchObject({ status: 'active', provider: 'asaas', billingCycle: 'annual', unitPriceCents: 899_000, nextChargeCents: 898_000 });
    const old = await subOf(first.subscription.id);
    expect(old).toMatchObject({ status: 'canceled', cancelReason: 'replaced by a new checkout' });
    const row = await subOf(second.subscription.id);
    expect(row.currentPeriodEnd.getTime()).toBe(addCycle(row.currentPeriodStart, 'annual').getTime());
    expect(JSON.parse(fake.last('POST', /asaas\.com\/v3\/subscriptions$/)!.body!)).toMatchObject({ cycle: 'YEARLY' });
  });

  it('the asaas customer has no card portal: changing the card is unsupported there', async () => {
    await expectCode(call(h, 'billing.subscription.payment_method', {}, t()), 'unsupported');
  });

  it('invoices: provider updates, pagination, detail, paying through the provider’s page', async () => {
    const s = await liveSubOf(orgId);
    for (const ref of ['pay_cat_1', 'pay_cat_2', 'pay_cat_3']) await event('asaas', invoiceEvent(s.providerRef!, ref, 'open', { amountCents: 898_000, hostedUrl: `https://sandbox.asaas.com/i/${ref}` }));
    // The provider changed the payment page: the invoice follows.
    await event('asaas', invoiceEvent(s.providerRef!, 'pay_cat_1', 'open', { amountCents: 898_000, hostedUrl: 'https://sandbox.asaas.com/i/new' }));
    expect((await invByRef('pay_cat_1')).hostedUrl).toBe('https://sandbox.asaas.com/i/new');
    const page1 = await call<{ items: Invoice[]; nextCursor: string | null }>(h, 'billing.invoice.list', { limit: 2 }, t());
    expect(page1.items).toHaveLength(2);
    expect(page1.nextCursor).not.toBeNull();
    const page2 = await call<{ items: Invoice[]; nextCursor: string | null }>(h, 'billing.invoice.list', { limit: 2, cursor: page1.nextCursor }, t());
    expect(page2.items).toHaveLength(1);
    expect(page2.nextCursor).toBeNull();
    const numbers = [...page1.items, ...page2.items].map((i) => i.number).sort();
    expect(new Set(numbers).size).toBe(3);
    const inv1 = await invByRef('pay_cat_1');
    await expectCode(call(h, 'billing.invoice.get', { invoiceId: '01900000-0000-7000-8000-000000000001' }, t()), 'not_found');
    const detail = await call<{ customer: { taxId: string | null }; planName: string; lines: { amountCents: number }[]; dunning: unknown[] }>(h, 'billing.invoice.get', { invoiceId: inv1.id }, t());
    expect(detail).toMatchObject({ customer: { taxId: '11.222.333/0001-81' }, planName: 'Clínica', lines: [{ amountCents: 899_000 }, { amountCents: -1_000 }], dunning: [] });
    await expectCode(call(h, 'billing.invoice.pay', { invoiceId: '01900000-0000-7000-8000-000000000001' }, t()), 'not_found');
    expect(await call(h, 'billing.invoice.pay', { invoiceId: inv1.id }, t())).toMatchObject({ status: 'open', url: 'https://sandbox.asaas.com/i/new' });
  });

  it('the Founder lists, filters, pages and opens invoices; settling twice is refused', async () => {
    const inv1 = await invByRef('pay_cat_1');
    const byOrg = await call<{ items: Invoice[] }>(h, 'platform.invoice.list', { organizationId: orgId, status: 'open' }, { session: founder });
    expect(byOrg.items).toHaveLength(3);
    const p1 = await call<{ items: Invoice[]; nextCursor: string | null }>(h, 'platform.invoice.list', { organizationId: orgId, limit: 1 }, { session: founder });
    const p2 = await call<{ items: Invoice[] }>(h, 'platform.invoice.list', { organizationId: orgId, limit: 1, cursor: p1.nextCursor }, { session: founder });
    expect(p2.items[0]!.id).not.toBe(p1.items[0]!.id);
    expect((await call<{ items: Invoice[] }>(h, 'platform.invoice.list', { organizationId: orgId, overdue: true }, { session: founder })).items).toHaveLength(0);
    await exec(sql`update invoices set due_at = now() - interval '1 day' where id = ${inv1.id}`);
    expect((await call<{ items: Invoice[] }>(h, 'platform.invoice.list', { organizationId: orgId, overdue: true }, { session: founder })).items.map((i) => i.id)).toEqual([inv1.id]);
    const dunning = await call<{ openOverdue: { currency: string; invoices: number }[] }>(h, 'platform.dunning.list', {}, { session: founder });
    expect(dunning.openOverdue).toEqual(expect.arrayContaining([expect.objectContaining({ currency: 'BRL' })]));
    expect(await call(h, 'platform.invoice.get', { invoiceId: inv1.id }, { session: founder })).toMatchObject({ id: inv1.id, customer: { taxId: '11.222.333/0001-81' } });
    await expectCode(call(h, 'platform.invoice.get', { invoiceId: '01900000-0000-7000-8000-000000000002' }, { session: founder }), 'not_found');
    // Sensitive: settling needs a fresh step-up.
    const plain = await staleFounder();
    await expectCode(call(h, 'platform.invoice.mark_paid', { invoiceId: inv1.id, reason: 'pago por transferência' }, { session: plain }), 'step_up_required');
    expect(await call(h, 'platform.invoice.mark_paid', { invoiceId: inv1.id, reason: 'pago por transferência' }, { session: founder })).toMatchObject({ status: 'paid', receiptNumber: `R-${inv1.number}` });
    await expectCode(call(h, 'platform.invoice.mark_paid', { invoiceId: inv1.id, reason: 'de novo' }, { session: founder }), 'invalid_state');
    await expectCode(call(h, 'billing.invoice.pay', { invoiceId: inv1.id }, t()), 'invalid_state');
    // Another clinic cannot see or pay this clinic's invoice.
    const other = await makeOrg('Clínica Vizinha');
    await expectCode(call(h, 'billing.invoice.get', { invoiceId: inv1.id }, { session: other.owner, tenant: { orgId: other.orgId } }), 'not_found');
    await expectCode(call(h, 'billing.invoice.pay', { invoiceId: inv1.id }, { session: other.owner, tenant: { orgId: other.orgId } }), 'not_found');
    await expectCode(call(h, 'billing.invoice.list', {}, { session: other.owner, tenant: { orgId } }), 'permission_denied');
  });
});

describe('Portugal: plans priced per country, fixed promotions only in their currency', () => {
  it('skips plans without a Portuguese price and refuses a BRL discount on a EUR price', async () => {
    const { orgId, owner } = await makeOrg('Clínica Coimbra', { countryCode: 'PT', taxId: { type: 'pt.nipc', value: '501442600' } });
    const t = { session: owner, tenant: { orgId } };
    const offers = await call<{ currency: string; items: { planId: string }[] }>(h, 'billing.plan.catalog', {}, t);
    expect(offers).toMatchObject({ currency: 'EUR', items: [{ planId: plan.solo.id }] });
    const notSold = await expectCode(call(h, 'billing.checkout.preview', { planId: plan.clinic.id, billingCycle: 'monthly' }, t), 'plan_unavailable');
    expect(notSold.details).toMatchObject({ reason: 'not_sold_in_country', country: 'PT' });
    const currency = await expectCode(call(h, 'billing.checkout.preview', { planId: plan.solo.id, billingCycle: 'monthly', promoCode: 'FIXO10' }, t), 'promo_invalid');
    expect(currency.details).toMatchObject({ reason: 'currency' });
  });
});

describe('Stripe in Brazil: change plan, cancel at period end, resume, card portal', () => {
  let orgId: string;
  let owner: Session;
  const t = () => ({ session: owner, tenant: { orgId } });

  it('nothing to change or cancel until the checkout completes', async () => {
    ({ orgId, owner } = await makeOrg('Clínica Stripe', { cnpj: '11.444.777/0001-61' }));
    await expectCode(call(h, 'billing.subscription.change_plan', { planId: plan.clinic.id }, t()), 'invalid_state');
    await expectCode(call(h, 'billing.subscription.cancel', { reason: 'mudamos de ideia' }, t()), 'invalid_state');
    await expectCode(call(h, 'billing.subscription.payment_method', {}, t()), 'invalid_state');
    const r = await call<{ subscription: Sub }>(h, 'billing.checkout.create', { planId: plan.solo.id, billingCycle: 'monthly', provider: 'stripe' }, t());
    await expectCode(call(h, 'billing.subscription.change_plan', { planId: plan.clinic.id }, t()), 'invalid_state');
    expect(await event('stripe', { kind: 'checkout_completed', providerCheckoutRef: 'cs_br', reference: r.subscription.id, providerChargeRef: null, providerSubscriptionRef: 'sub_br_1', providerCustomerRef: 'cus_br_1' })).toBe('applied');
    expect(await subOf(r.subscription.id)).toMatchObject({ status: 'trialing', providerRef: 'sub_br_1', providerCustomerRef: 'cus_br_1', checkoutUrl: null });
  });

  it('changes to an annual plan (the provider price follows), and refuses a different currency or exceeded limits', async () => {
    const up = await call<Sub>(h, 'billing.subscription.change_plan', { planId: plan.clinic.id, billingCycle: 'annual' }, t());
    expect(up).toMatchObject({ planId: plan.clinic.id, billingCycle: 'annual', unitPriceCents: 899_000 });
    expect(fake.last('POST', /api\.stripe\.com\/v1\/subscriptions\/sub_br_1$/)!.body).toContain('year');
    await exec(sql`update subscriptions set currency = 'USD' where provider_ref = 'sub_br_1'`);
    await expectCode(call(h, 'billing.subscription.change_plan', { planId: plan.solo.id }, t()), 'currency_mismatch');
    await exec(sql`update subscriptions set currency = 'BRL' where provider_ref = 'sub_br_1'`);
    const e = await expectCode(call(h, 'billing.subscription.change_plan', { planId: plan.noseats.id }, t()), 'conflict');
    expect(e.details).toMatchObject({ reason: 'limits_exceeded', entitlement: 'limit.seats', limit: 0 });
  });

  it('cancels at the period end at Stripe (twice is harmless), resumes there, opens the card portal', async () => {
    const c = await call<Sub>(h, 'billing.subscription.cancel', { reason: 'vamos pausar' }, t());
    expect(c.cancelAtPeriodEnd).toBe(true);
    expect(fake.last('POST', /api\.stripe\.com\/v1\/subscriptions\/sub_br_1$/)!.body).toContain('cancel_at_period_end=true');
    const before = fake.requests.length;
    expect((await call<Sub>(h, 'billing.subscription.cancel', { reason: 'de novo' }, t())).cancelAtPeriodEnd).toBe(true);
    expect(fake.requests.length).toBe(before);
    expect((await call<Sub>(h, 'billing.subscription.resume', {}, t())).cancelAtPeriodEnd).toBe(false);
    expect(fake.last('POST', /api\.stripe\.com\/v1\/subscriptions\/sub_br_1$/)!.body).toContain('cancel_at_period_end=false');
    await expectCode(call(h, 'billing.subscription.resume', {}, t()), 'invalid_state');
    expect((await call<{ url: string }>(h, 'billing.subscription.payment_method', {}, t())).url).toContain('billing.stripe.com');
  });

  it('pays an open Stripe invoice now, or sends to the page when the card is declined', async () => {
    await event('stripe', invoiceEvent('sub_br_1', 'in_br_1', 'open', { amountCents: 899_000, hostedUrl: 'https://invoice.stripe.com/i/1' }));
    await event('stripe', invoiceEvent('sub_br_1', 'in_br_2', 'open', { amountCents: 899_000, hostedUrl: 'https://invoice.stripe.com/i/2' }));
    const inv1 = await invByRef('in_br_1');
    const inv2 = await invByRef('in_br_2');
    expect(await call(h, 'billing.invoice.pay', { invoiceId: inv1.id }, t())).toEqual(expect.objectContaining({ status: 'paid', url: null }));
    expect((await invById(inv1.id)).status).toBe('paid');
    fake.failNext = 402;
    expect(await call(h, 'billing.invoice.pay', { invoiceId: inv2.id }, t())).toEqual(expect.objectContaining({ status: 'open', url: 'https://invoice.stripe.com/i/2' }));
  });
});

describe('a subscription the Founder created by hand (no provider)', () => {
  it('changes, cancels and resumes without a provider; the Founder ends it once', async () => {
    const { orgId } = await manualSub('Clínica Manual');
    // An owner for this clinic.
    const o = await makeOrg('Clínica Manual Dona');
    await call(h, 'platform.subscription.create', { organizationId: o.orgId, planId: plan.solo.id, billingCycle: 'monthly', startTrial: false }, { session: founder });
    const t = { session: o.owner, tenant: { orgId: o.orgId } };
    const before = fake.requests.length;
    expect(await call<Sub>(h, 'billing.subscription.change_plan', { planId: plan.clinic.id }, t)).toMatchObject({ planId: plan.clinic.id, provider: null });
    expect((await call<Sub>(h, 'billing.subscription.cancel', { reason: 'fechando a clínica' }, t)).cancelAtPeriodEnd).toBe(true);
    expect((await call<Sub>(h, 'billing.subscription.resume', {}, t)).cancelAtPeriodEnd).toBe(false);
    await expectCode(call(h, 'billing.subscription.payment_method', {}, t), 'invalid_state');
    expect(fake.requests.length).toBe(before);
    const s = await liveSubOf(orgId);
    const plain = await staleFounder();
    await expectCode(call(h, 'platform.subscription.end_now', { subscriptionId: s.id, reason: 'pedido da clínica' }, { session: plain }), 'step_up_required');
    await stepUp(h, founder);
    await call(h, 'platform.subscription.end_now', { subscriptionId: s.id, reason: 'pedido da clínica' }, { session: founder });
    expect(ended.at(-1)).toMatchObject({ organizationId: orgId, reason: 'canceled' });
    await expectCode(call(h, 'platform.subscription.end_now', { subscriptionId: s.id, reason: 'de novo' }, { session: founder }), 'invalid_state');
    await expectCode(call(h, 'platform.subscription.end_now', { subscriptionId: '01900000-0000-7000-8000-000000000003', reason: 'nenhuma' }, { session: founder }), 'invalid_state');
    const status = await call<{ subscription: unknown; openInvoices: unknown[] }>(h, 'billing.subscription.status', {}, t);
    expect(status.subscription).not.toBeNull();
  });
});

describe('providers without a scheduled cancellation', () => {
  it('Pagar.me has no subscription API to touch; Asaas gets a new subscription from the period end when resumed', async () => {
    const o = await makeOrg('Clínica Retomada');
    await call(h, 'platform.subscription.create', { organizationId: o.orgId, planId: plan.solo.id, billingCycle: 'monthly', startTrial: false }, { session: founder });
    const t = { session: o.owner, tenant: { orgId: o.orgId } };
    const s = await liveSubOf(o.orgId);
    await exec(sql`update subscriptions set provider = 'pagarme', provider_ref = 'pg_sub_1' where id = ${s.id}`);
    const before = fake.requests.length;
    expect(await call<Sub>(h, 'billing.subscription.change_plan', { planId: plan.unlimited.id }, t)).toMatchObject({ planId: plan.unlimited.id, unitPriceCents: 49_900 });
    expect((await call<Sub>(h, 'billing.subscription.cancel', { reason: 'pausa' }, t)).cancelAtPeriodEnd).toBe(true);
    expect((await call<Sub>(h, 'billing.subscription.resume', {}, t)).cancelAtPeriodEnd).toBe(false);
    expect(fake.requests.length).toBe(before);
    expect((await subOf(s.id)).providerRef).toBe('pg_sub_1');
    // Asaas: the subscription was ended at cancellation; resuming creates the next one (annual, no tax id on file).
    await exec(sql`update subscriptions set provider = 'asaas', provider_ref = 'sub_old', billing_cycle = 'annual', cancel_at_period_end = true where id = ${s.id}`);
    expect((await call<Sub>(h, 'billing.subscription.resume', {}, t)).cancelAtPeriodEnd).toBe(false);
    const sent = JSON.parse(fake.last('POST', /asaas\.com\/v3\/subscriptions$/)!.body!) as { cycle: string; externalReference: string };
    expect(sent).toMatchObject({ cycle: 'YEARLY', externalReference: s.id });
    expect((await subOf(s.id)).providerRef).not.toBe('sub_old');
  });

  it('an annual promotion that ends sets the full yearly price at the provider', async () => {
    const m = await manualSub('Clínica Anual Asaas', { provider: 'asaas', ref: 'sub_annual', cycle: 'annual', country: 'BR' });
    await exec(sql`update subscriptions set discount_kind = 'percent', discount_percent_bp = 1_000, discount_cycles_remaining = 1 where id = ${m.subId}`);
    const row = await subOf(m.subId);
    await event('asaas', invoiceEvent('sub_annual', 'pay_annual', 'paid', { amountCents: row.unitPriceCents - 29_900, dueAt: row.currentPeriodEnd, paidAt: h.services.now() }));
    expect(await subOf(m.subId)).toMatchObject({ discountCyclesRemaining: 0, paidInvoices: 1 });
    expect(JSON.parse(fake.last('POST', /asaas\.com\/v3\/subscriptions\/sub_annual$/)!.body!)).toMatchObject({ value: 2_990, cycle: 'YEARLY' });
  });
});

describe('provider subscription events', () => {
  it('ignores checkouts it cannot match', async () => {
    const cc = (reference: string | null) => ({ kind: 'checkout_completed', providerCheckoutRef: 'cs_x', reference, providerChargeRef: null, providerSubscriptionRef: null, providerCustomerRef: null });
    expect(await event('stripe', cc(null))).toBe('unknown');
    expect(await event('stripe', cc('not-a-uuid'))).toBe('unknown');
    expect(await event('stripe', cc('01900000-0000-7000-8000-000000000004'))).toBe('unknown');
  });

  it('a completed checkout on a live subscription keeps its references; an incomplete one without trial becomes active', async () => {
    const live = await manualSub('Clínica Viva', { provider: 'stripe', ref: 'sub_live', customerRef: 'cus_live' });
    expect(await event('stripe', { kind: 'checkout_completed', providerCheckoutRef: 'cs_live', reference: live.subId, providerChargeRef: null, providerSubscriptionRef: null, providerCustomerRef: null })).toBe('applied');
    expect(await subOf(live.subId)).toMatchObject({ status: 'active', providerRef: 'sub_live', providerCustomerRef: 'cus_live' });
    const inc = await manualSub('Clínica Incompleta', { provider: 'stripe', status: 'incomplete' });
    await event('stripe', { kind: 'checkout_completed', providerCheckoutRef: 'cs_inc', reference: inc.subId, providerChargeRef: null, providerSubscriptionRef: 'sub_inc', providerCustomerRef: 'cus_inc' });
    expect(await subOf(inc.subId)).toMatchObject({ status: 'active', providerRef: 'sub_inc' });
  });

  it('subscription status changes: past due once, canceled once, the rest ignored', async () => {
    const s = await manualSub('Clínica Eventos', { provider: 'stripe', ref: 'sub_ev', country: 'BR' });
    expect(await event('stripe', { kind: 'subscription', providerSubscriptionRef: 'sub_unknown', status: 'canceled' })).toBe('unknown');
    expect(await event('stripe', { kind: 'subscription', providerSubscriptionRef: 'sub_ev', status: 'active' })).toBe('applied');
    expect((await subOf(s.subId)).status).toBe('active');
    await event('stripe', { kind: 'subscription', providerSubscriptionRef: 'sub_ev', status: 'past_due' });
    const pd = await subOf(s.subId);
    expect(pd.status).toBe('past_due');
    expect(pd.graceUntil!.getTime()).toBeGreaterThan(h.services.now().getTime());
    await event('stripe', { kind: 'subscription', providerSubscriptionRef: 'sub_ev', status: 'past_due' });
    expect((await subOf(s.subId)).pastDueSince!.getTime()).toBe(pd.pastDueSince!.getTime());
    const endedBefore = ended.length;
    await event('stripe', { kind: 'subscription', providerSubscriptionRef: 'sub_ev', status: 'canceled' });
    expect(await subOf(s.subId)).toMatchObject({ status: 'canceled', cancelReason: 'canceled at the provider' });
    await event('stripe', { kind: 'subscription', providerSubscriptionRef: 'sub_ev', status: 'canceled' });
    expect(ended.length).toBe(endedBefore + 1);
  });

  it('invoice events: unknown voids, defaults, failures, voids, refunds and overdue notices', async () => {
    const s = await manualSub('Clínica Faturas', { provider: 'asaas', ref: 'sub_inv', country: 'BR' });
    expect(await event('asaas', invoiceEvent('sub_inv', 'pay_void_unknown', 'void'))).toBe('applied');
    expect(await invByRef('pay_void_unknown')).toBeUndefined();
    // No currency and no due date from the provider: the subscription's currency, due now.
    await event('asaas', invoiceEvent('sub_inv', 'pay_def', 'open', { currency: '', dueAt: null }));
    const def = await invByRef('pay_def');
    expect(def).toMatchObject({ currency: 'BRL', status: 'open' });
    // Paid with no amount and no date reported: the invoice total, paid now.
    await event('asaas', invoiceEvent('sub_inv', 'pay_def', 'paid', { amountCents: 0, paidAt: null }));
    expect(await invByRef('pay_def')).toMatchObject({ status: 'paid', amountPaidCents: 29_900 });
    expect(paid.at(-1)).toMatchObject({ invoiceId: def.id, amountCents: 29_900 });
    // A failure reported for a paid invoice changes nothing; a refund of it refunds it once.
    await event('asaas', invoiceEvent('sub_inv', 'pay_def', 'failed', { failureReason: 'card_declined' }));
    expect((await invByRef('pay_def')).status).toBe('paid');
    await event('asaas', invoiceEvent('sub_inv', 'pay_def', 'refunded'));
    expect(await invByRef('pay_def')).toMatchObject({ status: 'refunded', amountRefundedCents: 29_900 });
    expect(refunded.at(-1)).toMatchObject({ invoiceId: def.id, refundedCents: 29_900 });
    await event('asaas', invoiceEvent('sub_inv', 'pay_def', 'refunded'));
    expect(refunded.filter((r) => r.invoiceId === def.id)).toHaveLength(1);
    // Open: a plain update does nothing; "overdue" counts as a failed attempt.
    await event('asaas', invoiceEvent('sub_inv', 'pay_due', 'open'));
    await event('asaas', invoiceEvent('sub_inv', 'pay_due', 'open'));
    expect((await invByRef('pay_due')).attemptCount).toBe(0);
    await event('asaas', invoiceEvent('sub_inv', 'pay_due', 'open', { failureReason: 'overdue' }));
    expect(await invByRef('pay_due')).toMatchObject({ attemptCount: 1, lastFailureReason: 'overdue' });
    expect((await subOf(s.subId)).status).toBe('past_due');
    // Failed on an open invoice: another attempt; voided: void once, a second void changes nothing.
    await event('asaas', invoiceEvent('sub_inv', 'pay_due', 'failed', { failureReason: null }));
    expect(await invByRef('pay_due')).toMatchObject({ attemptCount: 2, lastFailureReason: 'payment_failed' });
    // Already past due: the grace period does not restart.
    expect((await subOf(s.subId)).status).toBe('past_due');
    await event('asaas', invoiceEvent('sub_inv', 'pay_due', 'void'));
    const voided = await invByRef('pay_due');
    expect(voided).toMatchObject({ status: 'void', voidReason: 'voided at the provider' });
    await event('asaas', invoiceEvent('sub_inv', 'pay_due', 'void'));
    expect((await invByRef('pay_due')).voidedAt!.getTime()).toBe(voided.voidedAt!.getTime());
    await event('asaas', invoiceEvent('sub_inv', 'pay_due', 'failed'));
    expect((await invByRef('pay_due')).attemptCount).toBe(2);
  });
});

describe('invoices, payments and failures in detail', () => {
  it('numbers invoices without gaps under concurrency', async () => {
    const now = h.services.now();
    const numbers = await Promise.all(Array.from({ length: 8 }, () => sys((tx) => nextInvoiceNumber(tx, now))));
    const seq = numbers.map((n) => Number(n.split('-')[1])).sort((a, b) => a - b);
    expect(new Set(seq).size).toBe(8);
    expect(seq.at(-1)! - seq[0]!).toBe(7);
    expect(numbers.every((n) => n.startsWith(`${now.getUTCFullYear()}-`))).toBe(true);
  });

  it('prices: promotion while it lasts, fixed and percent', () => {
    const base = { unitPriceCents: 10_000, discountPercentBp: null, discountAmountCents: null };
    expect(chargedAmount({ ...base, discountKind: null, discountCyclesRemaining: null })).toBe(10_000);
    expect(chargedAmount({ ...base, discountKind: 'percent', discountPercentBp: 2_500, discountCyclesRemaining: 2 })).toBe(7_500);
    expect(chargedAmount({ ...base, discountKind: 'percent', discountCyclesRemaining: null })).toBe(10_000);
    expect(chargedAmount({ ...base, discountKind: 'fixed', discountAmountCents: 1_500, discountCyclesRemaining: null })).toBe(8_500);
    expect(chargedAmount({ ...base, discountKind: 'fixed', discountCyclesRemaining: 1 })).toBe(10_000);
    expect(chargedAmount({ ...base, discountKind: 'fixed', discountAmountCents: 1_500, discountCyclesRemaining: 0 })).toBe(10_000);
  });

  it('a manual annual invoice for the current period, for a clinic without tax id; paid twice counts once; the fixed promotion counts down', async () => {
    const s = await manualSub('Clínica Anual', { cycle: 'annual', country: null });
    await exec(sql`update subscriptions set discount_kind = 'fixed', discount_amount_cents = 5_000, discount_cycles_remaining = 1 where id = ${s.subId}`);
    const row = await subOf(s.subId);
    const inv = await sys((tx) =>
      createInvoice(tx, h.services, row, { provider: 'manual', providerInvoiceRef: null, totalCents: row.unitPriceCents - 5_000, currency: row.currency, dueAt: new Date(row.currentPeriodEnd.getTime() - 30 * DAY), hostedUrl: null, now: h.services.now() }),
    );
    expect(inv).toMatchObject({ customerTaxIdCiphertext: null, discountCents: 5_000, sequence: 1 });
    expect(inv.periodStart.getTime()).toBe(row.currentPeriodStart.getTime());
    expect(inv.lines[0]!.description).toContain('anual');
    const before = fake.requests.length;
    await sys((tx) => markInvoicePaid(tx, h.services, inv, h.services.now(), inv.totalCents));
    const paidCount = paid.length;
    await sys(async (tx) => markInvoicePaid(tx, h.services, (await tx.select().from(invoices).where(eq(invoices.id, inv.id)))[0]!, h.services.now(), inv.totalCents));
    expect(paid.length).toBe(paidCount);
    expect(await subOf(s.subId)).toMatchObject({ paidInvoices: 1, discountCyclesRemaining: 0 });
    // No provider: nothing to tell about the promotion ending.
    expect(fake.requests.length).toBe(before);
    // Its detail: no tax id on the receipt.
    const o = await makeOrg('Clínica Sem Documento');
    await call(h, 'platform.subscription.create', { organizationId: o.orgId, planId: plan.solo.id, billingCycle: 'monthly', startTrial: false }, { session: founder });
    const s2 = await liveSubOf(o.orgId);
    const inv2 = await sys((tx) => createInvoice(tx, h.services, s2, { provider: 'manual', providerInvoiceRef: null, totalCents: s2.unitPriceCents, currency: s2.currency, dueAt: s2.currentPeriodEnd, hostedUrl: null, now: h.services.now() }));
    const detail = await call<{ customer: { taxId: string | null; taxIdType: string | null } }>(h, 'billing.invoice.get', { invoiceId: inv2.id }, { session: o.owner, tenant: { orgId: o.orgId } });
    expect(detail.customer).toMatchObject({ taxId: null, taxIdType: null });
  });

  it('a country that does not reactivate on payment keeps the clinic suspended after it pays', async () => {
    await call(h, 'platform.dunning.set', { countryCode: 'MX', retryDays: [1], reminderDaysBefore: [], graceDays: 1, cancelAfterDays: 10, reactivateOnPayment: false }, { session: founder });
    expect((await sys((tx) => dunningPolicyFor(tx, 'MX'))).source).toBe('country');
    expect((await sys((tx) => dunningPolicyFor(tx, null))).source).toBe('built_in');
    expect((await sys((tx) => dunningPolicyFor(tx, 'CL'))).source).toBe('built_in');
    const s = await manualSub('Clínica México', { country: 'MX', status: 'suspended' });
    const row = await subOf(s.subId);
    const inv = await sys((tx) => createInvoice(tx, h.services, row, { provider: 'manual', providerInvoiceRef: null, totalCents: row.unitPriceCents, currency: row.currency, dueAt: row.currentPeriodEnd, hostedUrl: null, now: h.services.now() }));
    await sys((tx) => markInvoicePaid(tx, h.services, inv, h.services.now(), inv.totalCents));
    const after = await subOf(s.subId);
    expect(after).toMatchObject({ status: 'suspended', paidInvoices: 1 });
    expect(after.currentPeriodEnd.getTime()).toBe(inv.periodEnd.getTime());
    expect((await sys((tx) => tx.select().from(dunningActions).where(eq(dunningActions.subscriptionId, s.subId))))).toHaveLength(0);
    // A failure of an old invoice whose retries are all over: no next attempt.
    const old = await sys((tx) => createInvoice(tx, h.services, after, { provider: 'manual', providerInvoiceRef: null, totalCents: 100, currency: row.currency, dueAt: new Date(h.services.now().getTime() - 30 * DAY), hostedUrl: null, now: h.services.now() }));
    await sys((tx) => markInvoiceFailed(tx, h.services, old, null, h.services.now()));
    expect(await invById(old.id)).toMatchObject({ attemptCount: 1, nextAttemptAt: null, lastFailureReason: 'payment_failed' });
    expect((await subOf(s.subId)).status).toBe('suspended');
    await call(h, 'platform.dunning.remove', { countryCode: 'MX', reason: 'volta ao padrão' }, { session: founder });
  });
});

describe('the dunning run, step by step', () => {
  const actionsOf = (subId: string) => sys((tx) => tx.select().from(dunningActions).where(eq(dunningActions.subscriptionId, subId)));

  it('uses the Founder’s default rules (updated in place)', async () => {
    await call(h, 'platform.dunning.set', { countryCode: null, retryDays: [9], reminderDaysBefore: [1], graceDays: 9, cancelAfterDays: 90, reactivateOnPayment: true }, { session: founder });
    const set = await call<{ graceDays: number }>(h, 'platform.dunning.set', { countryCode: null, retryDays: [3, 1], reminderDaysBefore: [0, 3], graceDays: 2, cancelAfterDays: 5, reactivateOnPayment: true }, { session: founder });
    expect(set.graceDays).toBe(2);
    const list = await call<{ default: { retryDays: number[]; updatedAt: string | null }; countries: unknown[] }>(h, 'platform.dunning.list', {}, { session: founder });
    expect(list.default).toMatchObject({ retryDays: [1, 3] });
    expect(list.default.updatedAt).not.toBeNull();
    expect((await sys((tx) => dunningPolicyFor(tx, 'CL'))).source).toBe('default');
    const status = await makeOrg('Clínica Regras');
    expect(await call(h, 'billing.subscription.status', {}, { session: status.owner, tenant: { orgId: status.orgId } })).toMatchObject({ subscription: null, openInvoices: [], dunning: { graceDays: 2, cancelAfterDays: 5 } });
  });

  it('reminds before the due date once a day, only on the chosen days', async () => {
    const a = await manualSub('Clínica Lembrete', { provider: 'asaas', ref: 'sub_rem', country: 'BR' });
    const b = await manualSub('Clínica Sem Lembrete', { provider: 'asaas', ref: 'sub_norem', country: 'BR' });
    const now = h.services.now().getTime();
    await event('asaas', invoiceEvent('sub_rem', 'pay_rem', 'open', { dueAt: new Date(now + 3 * DAY + 2 * 3_600_000) }));
    await event('asaas', invoiceEvent('sub_norem', 'pay_norem', 'open', { dueAt: new Date(now + 2 * DAY + 2 * 3_600_000) }));
    await runDunning(h.services);
    await runDunning(h.services);
    expect((await actionsOf(a.subId)).map((x) => x.kind)).toEqual(['reminder']);
    expect(await actionsOf(b.subId)).toHaveLength(0);
  });

  it('overdue: starts the retries, waits for the next attempt, reminds once a day, stops when the retries are over', async () => {
    const s = await manualSub('Clínica Atrasada', { provider: 'asaas', ref: 'sub_late', country: 'BR' });
    await event('asaas', invoiceEvent('sub_late', 'pay_late', 'open', { dueAt: new Date(h.services.now().getTime() - 3_600_000) }));
    await runDunning(h.services);
    let inv = await invByRef('pay_late');
    expect(inv.attemptCount).toBe(1);
    expect(inv.nextAttemptAt!.getTime()).toBeGreaterThan(h.services.now().getTime());
    expect((await subOf(s.subId)).status).toBe('past_due');
    await runDunning(h.services);
    expect((await invByRef('pay_late')).attemptCount).toBe(1);
    // The next attempt is due (Asaas retries by itself: the clinic is reminded).
    await exec(sql`update invoices set next_attempt_at = now() - interval '1 minute', due_at = now() - interval '2 days' where id = ${inv.id}`);
    await runDunning(h.services);
    inv = await invByRef('pay_late');
    expect(inv.attemptCount).toBe(2);
    expect(inv.nextAttemptAt).not.toBeNull();
    expect((await actionsOf(s.subId)).filter((x) => x.kind === 'reminder')).toHaveLength(1);
    // Again the same day, after the last retry day: no second reminder, no further attempt.
    await exec(sql`update invoices set next_attempt_at = now() - interval '1 minute', due_at = now() - interval '10 days' where id = ${inv.id}`);
    await runDunning(h.services);
    inv = await invByRef('pay_late');
    expect(inv).toMatchObject({ attemptCount: 3, nextAttemptAt: null });
    expect((await actionsOf(s.subId)).filter((x) => x.kind === 'reminder')).toHaveLength(1);
  });

  it('a declined Stripe retry is recorded; a clinic without a provider is reminded', async () => {
    const st = await manualSub('Clínica Cartão', { provider: 'stripe', ref: 'sub_card', country: 'BR' });
    await event('stripe', invoiceEvent('sub_card', 'in_card', 'open', { dueAt: new Date(h.services.now().getTime() - 40 * DAY) }));
    await exec(sql`update invoices set attempt_count = 1, next_attempt_at = now() - interval '1 minute' where provider_invoice_ref = 'in_card'`);
    const manual = await manualSub('Clínica Boleto', { country: 'BR' });
    const row = await subOf(manual.subId);
    const minv = await sys((tx) => createInvoice(tx, h.services, row, { provider: 'manual', providerInvoiceRef: null, totalCents: row.unitPriceCents, currency: row.currency, dueAt: new Date(h.services.now().getTime() - 39 * DAY), hostedUrl: null, now: h.services.now() }));
    await exec(sql`update invoices set attempt_count = 1, next_attempt_at = now() - interval '1 minute' where id = ${minv.id}`);
    fake.failNext = 402;
    const run = await runDunning(h.services);
    expect(run.retried).toBeGreaterThanOrEqual(1);
    expect((await actionsOf(st.subId)).map((a) => [a.kind, a.result])).toEqual([['retry', 'failed']]);
    expect(await invByRef('in_card')).toMatchObject({ status: 'open', attemptCount: 2, nextAttemptAt: null });
    expect((await actionsOf(manual.subId)).map((a) => a.kind)).toEqual(['reminder']);
  });

  it('cancels a clinic suspended for too long, tells trials that are ending once, and ends scheduled cancellations', async () => {
    const sus = await manualSub('Clínica Suspensa', { country: 'BR', status: 'suspended' });
    await exec(sql`update subscriptions set suspended_at = now() - interval '6 days' where id = ${sus.subId}`);
    const trial = await manualSub('Clínica Teste', { country: 'BR', status: 'trialing' });
    await exec(sql`update subscriptions set trial_ends_at = now() + interval '2 days' where id = ${trial.subId}`);
    const sched = await manualSub('Clínica Agendada', { country: 'BR' });
    await exec(sql`update subscriptions set cancel_at_period_end = true, cancel_reason = null, current_period_start = now() - interval '31 days', current_period_end = now() - interval '1 minute' where id = ${sched.subId}`);
    await runDunning(h.services);
    await runDunning(h.services);
    expect(await subOf(sus.subId)).toMatchObject({ status: 'canceled', cancelReason: 'unpaid: canceled after suspension' });
    expect(ended.find((e) => e.subscriptionId === sus.subId)).toMatchObject({ reason: 'churned' });
    expect((await actionsOf(sus.subId)).map((a) => a.kind)).toEqual(['cancel']);
    expect((await actionsOf(trial.subId)).map((a) => a.kind)).toEqual(['trial_ending']);
    expect(await subOf(sched.subId)).toMatchObject({ status: 'canceled', cancelReason: 'canceled at period end' });
    expect((await sys((tx) => resolveEntitlements(tx, sched.orgId))).subscription).toBeNull();
  });
});
