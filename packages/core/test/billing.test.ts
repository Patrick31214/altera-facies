import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext } from '@af/db';
import { PaymentsRouter, billingHooks, processPaymentEvent, receiveWebhook, resolveEntitlements, runDunning, type InvoiceEvent, type SubscriptionEndedEvent, type SubscriptionStartedEvent } from '../src/index';
import { FakeProviders, SECRETS, stripeEvent, stripeSignature } from './fake-providers';
import { STRONG_PASSWORD, call, createHarness, expectCode, makeFounder, signIn, stepUp, type Harness, type Session } from './harness';

let h: Harness;
let founder: Session;
const fake = new FakeProviders();
const started: SubscriptionStartedEvent[] = [];
const paid: InvoiceEvent[] = [];
const ended: SubscriptionEndedEvent[] = [];
let solo: { id: string };
let clinic: { id: string };

type Sub = { id: string; status: string; nextChargeCents: number; unitPriceCents: number; discountCyclesRemaining: number | null; promoCode: string | null; cancelAtPeriodEnd: boolean; checkoutUrl: string | null; provider: string; currency: string; canManagePaymentMethod: boolean };
type Invoice = { id: string; number: string; status: string; totalCents: number; discountCents: number; receiptNumber: string | null; hostedUrl: string | null };

async function makeOrg(name: string, email: string, extra: Record<string, unknown> = {}): Promise<{ orgId: string; owner: Session }> {
  const o = await call<{ organizationId: string; ownerInvitationLink: string }>(h, 'platform.organization.create', { name, clinics: [{ name: `${name} Centro` }], owner: { email, displayName: 'Dono' }, ...extra }, { session: founder });
  await call(h, 'auth.invitation.accept', { token: /convite\/([\w-]+)/.exec(o.ownerInvitationLink)![1]!, displayName: 'Dono', password: STRONG_PASSWORD });
  const owner = await signIn(h, email);
  await stepUp(h, owner);
  return { orgId: o.organizationId, owner };
}

/** Moves a subscription's or invoice's dates into the past (instead of moving the clock: sessions and signatures stay valid). */
const age = (statement: ReturnType<typeof sql>) => withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute(statement));

const asaasEvent = async (event: string, payment: Record<string, unknown>) => {
  const body = JSON.stringify({ id: `evt_${event}_${Math.random().toString(36).slice(2)}`, event, payment });
  const r = await receiveWebhook(h.services, 'asaas', Buffer.from(body), { 'asaas-access-token': SECRETS.asaas.webhookToken });
  return processPaymentEvent(h.services, r.eventId);
};
const stripeHook = async (type: string, object: Record<string, unknown>) => {
  const body = stripeEvent(type, object);
  const r = await receiveWebhook(h.services, 'stripe', Buffer.from(body), { 'stripe-signature': stripeSignature(body) });
  return processPaymentEvent(h.services, r.eventId);
};

beforeAll(async () => {
  h = await createHarness('billing');
  Object.assign(h.services, { payments: new PaymentsRouter({ ...SECRETS, publicUrl: 'https://app.test' }, fake.fetch) });
  billingHooks.onSubscriptionStarted((_tx, _s, e) => Promise.resolve(void started.push(e)));
  billingHooks.onInvoicePaid((_tx, _s, e) => Promise.resolve(void paid.push(e)));
  billingHooks.onSubscriptionEnded((_tx, _s, e) => Promise.resolve(void ended.push(e)));
  founder = await makeFounder(h);
  solo = await call<{ id: string }>(h, 'platform.plan.create', {
    code: 'solo',
    name: 'Solo',
    priceMonthlyCents: 29_900,
    priceAnnualCents: 299_000,
    trialDays: 14,
    status: 'active',
    entitlements: [{ key: 'limit.units', enabled: true, limitValue: 1 }, { key: 'module.copilot', enabled: true }],
  }, { session: founder });
  clinic = await call<{ id: string }>(h, 'platform.plan.create', { code: 'clinica', name: 'Clínica', priceMonthlyCents: 89_900, priceAnnualCents: 899_000, status: 'active', entitlements: [{ key: 'limit.units', enabled: true, limitValue: 5 }] }, { session: founder });
  await call(h, 'platform.promo_code.create', { code: 'FUNDADOR30', discountKind: 'percent', percentBp: 3_000, durationCycles: 1 }, { session: founder });
});
afterAll(() => h.close());

describe('checkout with Asaas (Brazil): promotion, trial, invoices from the provider', () => {
  let orgId: string;
  let owner: Session;
  let sub: Sub;
  let providerSub: string;

  it('requires the CNPJ that Asaas needs, and points to the exact field', async () => {
    ({ orgId, owner } = await makeOrg('Clínica Sem CNPJ', 'semcnpj@x.com.br'));
    const e = await expectCode(call(h, 'billing.checkout.create', { planId: solo.id, billingCycle: 'monthly' }, { session: owner, tenant: { orgId } }), 'validation_failed');
    expect(e.details).toMatchObject({ fields: { 'organization.taxId': 'validation.required' }, href: '/conta/organizacao#taxId' });
  });

  it('lists the plans priced in the clinic’s country and previews the promotion', async () => {
    ({ orgId, owner } = await makeOrg('Clínica Aurora', 'aurora@x.com.br', { cnpj: '11.222.333/0001-81' }));
    const offers = await call<{ currency: string; providers: string[]; items: { planId: string; priceMonthlyCents: number }[] }>(h, 'billing.plan.catalog', {}, { session: owner, tenant: { orgId } });
    expect(offers).toMatchObject({ currency: 'BRL', providers: ['asaas', 'stripe'] });
    expect(offers.items.map((i) => i.planId)).toEqual(expect.arrayContaining([solo.id, clinic.id]));
    const preview = await call<{ firstChargeCents: number; discountCents: number; trialDays: number }>(h, 'billing.checkout.preview', { planId: solo.id, billingCycle: 'monthly', promoCode: 'fundador30' }, { session: owner, tenant: { orgId } });
    expect(preview).toMatchObject({ firstChargeCents: 20_930, discountCents: 8_970, trialDays: 14 });
    await expectCode(call(h, 'billing.checkout.preview', { planId: solo.id, billingCycle: 'monthly', promoCode: 'NOPE' }, { session: owner, tenant: { orgId } }), 'promo_invalid');
  });

  it('subscribes with the trial, the discounted provider price and the referral', async () => {
    const r = await call<{ subscription: Sub; checkoutUrl: string | null }>(h, 'billing.checkout.create', { planId: solo.id, billingCycle: 'monthly', promoCode: 'FUNDADOR30', referralCode: 'PARCEIRO-ANA' }, { session: owner, tenant: { orgId } });
    sub = r.subscription;
    expect(sub).toMatchObject({ status: 'trialing', provider: 'asaas', unitPriceCents: 29_900, nextChargeCents: 20_930, discountCyclesRemaining: 1, promoCode: 'FUNDADOR30' });
    expect(r.checkoutUrl).toBeNull();
    const sent = JSON.parse(fake.last('POST', /asaas\.com\/v3\/subscriptions$/)!.body!) as { value: number; cycle: string; externalReference: string };
    expect(sent).toMatchObject({ value: 209.3, cycle: 'MONTHLY', externalReference: sub.id });
    providerSub = (await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ r: string }>(sql`select provider_ref as r from subscriptions where id = ${sub.id}`))).rows[0]!.r;
    expect(started.at(-1)).toMatchObject({ organizationId: orgId, subscriptionId: sub.id, trial: true, referralCode: 'PARCEIRO-ANA', promoCode: 'FUNDADOR30' });
    await expectCode(call(h, 'billing.checkout.create', { planId: solo.id, billingCycle: 'monthly' }, { session: owner, tenant: { orgId } }), 'conflict');
    const ents = await withContext(h.services.db, { scope: 'system' }, (tx) => resolveEntitlements(tx, orgId));
    expect(ents.enabled['module.copilot']).toBe(true);
  });

  it('mirrors the provider’s invoices: created open, then paid with a receipt; the promotion ends', async () => {
    const payment = { id: 'pay_sub_1', subscription: providerSub, value: 209.3, status: 'PENDING', dueDate: '2026-12-14', invoiceUrl: 'https://sandbox.asaas.com/i/sub1', billingType: 'PIX' };
    expect(await asaasEvent('PAYMENT_CREATED', payment)).toBe('processed');
    let list = await call<{ items: Invoice[] }>(h, 'billing.invoice.list', {}, { session: owner, tenant: { orgId } });
    expect(list.items[0]).toMatchObject({ status: 'open', totalCents: 20_930, discountCents: 8_970, hostedUrl: 'https://sandbox.asaas.com/i/sub1' });
    expect(list.items[0]!.number).toMatch(/^\d{4}-\d{6}$/);
    await asaasEvent('PAYMENT_RECEIVED', { ...payment, status: 'RECEIVED', paymentDate: '2026-12-14' });
    list = await call<{ items: Invoice[] }>(h, 'billing.invoice.list', {}, { session: owner, tenant: { orgId } });
    expect(list.items[0]).toMatchObject({ status: 'paid', receiptNumber: `R-${list.items[0]!.number}` });
    const detail = await call<{ customer: { name: string; taxId: string }; lines: { amountCents: number }[] }>(h, 'billing.invoice.get', { invoiceId: list.items[0]!.id }, { session: owner, tenant: { orgId } });
    expect(detail.customer).toMatchObject({ name: 'Clínica Aurora', taxId: '11.222.333/0001-81' });
    expect(detail.lines.map((l) => l.amountCents)).toEqual([29_900, -8_970]);
    const status = await call<{ subscription: Sub }>(h, 'billing.subscription.status', {}, { session: owner, tenant: { orgId } });
    expect(status.subscription).toMatchObject({ status: 'active', discountCyclesRemaining: 0, nextChargeCents: 29_900 });
    // The promotion ended: Asaas charges the full price from the next cycle.
    expect(JSON.parse(fake.last('POST', /subscriptions\/sub_/)!.body!)).toMatchObject({ value: 299 });
    expect(paid.at(-1)).toMatchObject({ organizationId: orgId, amountCents: 20_930, sequence: 1, currency: 'BRL' });
  });

  it('dunning: overdue → past due with grace (still entitled) → suspended (nothing enabled) → paid → reactivated', async () => {
    const payment = { id: 'pay_sub_2', subscription: providerSub, value: 299, status: 'PENDING', dueDate: new Date(h.services.now().getTime() + 86_400_000).toISOString().slice(0, 10), invoiceUrl: 'https://sandbox.asaas.com/i/sub2' };
    await asaasEvent('PAYMENT_CREATED', payment);
    await asaasEvent('PAYMENT_OVERDUE', { ...payment, status: 'OVERDUE' });
    let s: Sub = (await call<{ subscription: Sub }>(h, 'billing.subscription.status', {}, { session: owner, tenant: { orgId } })).subscription;
    expect(s.status).toBe('past_due');
    expect((await withContext(h.services.db, { scope: 'system' }, (tx) => resolveEntitlements(tx, orgId))).enabled['module.copilot']).toBe(true);
    await age(sql`update subscriptions set grace_until = now() - interval '1 minute' where organization_id = ${orgId} and status = 'past_due'`);
    const run = await runDunning(h.services);
    expect(run.suspended).toBe(1);
    s = (await call<{ subscription: Sub }>(h, 'billing.subscription.status', {}, { session: owner, tenant: { orgId } })).subscription;
    expect(s.status).toBe('suspended');
    expect((await withContext(h.services.db, { scope: 'system' }, (tx) => resolveEntitlements(tx, orgId))).enabled['module.copilot']).toBe(false);
    // Running again the same day does nothing twice.
    expect((await runDunning(h.services)).suspended).toBe(0);
    await asaasEvent('PAYMENT_RECEIVED', { ...payment, status: 'RECEIVED' });
    s = (await call<{ subscription: Sub }>(h, 'billing.subscription.status', {}, { session: owner, tenant: { orgId } })).subscription;
    expect(s.status).toBe('active');
    expect(paid.at(-1)?.sequence).toBe(2);
  });

  it('changes plan (provider price follows) and refuses a downgrade above the new limits', async () => {
    const up = await call<Sub>(h, 'billing.subscription.change_plan', { planId: clinic.id }, { session: owner, tenant: { orgId } });
    expect(up).toMatchObject({ unitPriceCents: 89_900, nextChargeCents: 89_900 });
    expect(JSON.parse(fake.last('POST', /subscriptions\/sub_/)!.body!)).toMatchObject({ value: 899 });
    await call(h, 'org.clinic.create', { name: 'Segunda unidade' }, { session: owner, tenant: { orgId } });
    const e = await expectCode(call(h, 'billing.subscription.change_plan', { planId: solo.id }, { session: owner, tenant: { orgId } }), 'conflict');
    expect(e.details).toMatchObject({ reason: 'limits_exceeded', entitlement: 'limit.units', used: 2, limit: 1 });
  });

  it('cancels at the period end, can resume, and ends when the period is over', async () => {
    const c = await call<Sub>(h, 'billing.subscription.cancel', { reason: 'vamos pausar a clínica' }, { session: owner, tenant: { orgId } });
    expect(c.cancelAtPeriodEnd).toBe(true);
    expect(fake.last('DELETE', /asaas\.com\/v3\/subscriptions\//)).toBeTruthy();
    const resumed = await call<Sub>(h, 'billing.subscription.resume', {}, { session: owner, tenant: { orgId } });
    expect(resumed.cancelAtPeriodEnd).toBe(false);
    await call(h, 'billing.subscription.cancel', { reason: 'agora sim' }, { session: owner, tenant: { orgId } });
    await age(sql`update subscriptions set current_period_start = now() - interval '31 days', current_period_end = now() - interval '1 minute' where organization_id = ${orgId} and status <> 'canceled'`);
    const run = await runDunning(h.services);
    expect(run.endedAtPeriodEnd).toBe(1);
    expect(ended.at(-1)).toMatchObject({ organizationId: orgId, reason: 'canceled' });
    const s = await call<{ subscription: Sub | null }>(h, 'billing.subscription.status', {}, { session: owner, tenant: { orgId } });
    expect(s.subscription).toBeNull();
  });
});

describe('checkout with Stripe Billing (Portugal)', () => {
  let orgId: string;
  let owner: Session;
  let sub: Sub;

  it('refuses countries not on sale, then subscribes through Stripe Checkout once launched', async () => {
    ({ orgId, owner } = await makeOrg('Clínica Lisboa', 'lisboa@x.pt', { countryCode: 'PT', taxId: { type: 'pt.nipc', value: '501442600' } }));
    await expectCode(call(h, 'billing.checkout.create', { planId: solo.id, billingCycle: 'monthly' }, { session: owner, tenant: { orgId } }), 'country_not_for_sale');
    await call(h, 'platform.country.set_plan_prices', { countryCode: 'PT', prices: [{ planId: solo.id, priceMonthlyCents: 4_900, priceAnnualCents: 49_000 }] }, { session: founder });
    await call(h, 'platform.country.set_sale', { countryCode: 'PT', enabled: true, reason: 'lançamento em Portugal' }, { session: founder });
    const r = await call<{ subscription: Sub; checkoutUrl: string }>(h, 'billing.checkout.create', { planId: solo.id, billingCycle: 'monthly' }, { session: owner, tenant: { orgId } });
    sub = r.subscription;
    expect(sub).toMatchObject({ status: 'incomplete', provider: 'stripe', currency: 'EUR', unitPriceCents: 4_900 });
    expect(r.checkoutUrl).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    expect((await withContext(h.services.db, { scope: 'system' }, (tx) => resolveEntitlements(tx, orgId))).subscription).toBeNull();
  });

  it('becomes trialing when the checkout completes, active when the first invoice is paid', async () => {
    await stripeHook('checkout.session.completed', { id: 'cs_sub', mode: 'subscription', client_reference_id: sub.id, subscription: 'sub_stripe_1', customer: 'cus_pt_1' });
    let s = (await call<{ subscription: Sub }>(h, 'billing.subscription.status', {}, { session: owner, tenant: { orgId } })).subscription;
    expect(s).toMatchObject({ status: 'trialing', canManagePaymentMethod: true });
    const portal = await call<{ url: string }>(h, 'billing.subscription.payment_method', {}, { session: owner, tenant: { orgId } });
    expect(portal.url).toContain('billing.stripe.com');
    const now = Math.floor(h.services.now().getTime() / 1000);
    await stripeHook('invoice.paid', { id: 'in_1', subscription: 'sub_stripe_1', amount_due: 4_900, currency: 'eur', status: 'paid', created: now, status_transitions: { paid_at: now } });
    s = (await call<{ subscription: Sub }>(h, 'billing.subscription.status', {}, { session: owner, tenant: { orgId } })).subscription!;
    expect(s.status).toBe('active');
  });

  it('retries a failed card payment in dunning and recovers', async () => {
    const now = Math.floor(h.services.now().getTime() / 1000);
    await stripeHook('invoice.payment_failed', { id: 'in_2', subscription: 'sub_stripe_1', amount_due: 4_900, currency: 'eur', status: 'open', created: now, due_date: now, attempt_count: 1 });
    let s = (await call<{ subscription: Sub; openInvoices: Invoice[] }>(h, 'billing.subscription.status', {}, { session: owner, tenant: { orgId } }));
    expect(s.subscription.status).toBe('past_due');
    expect(s.openInvoices).toHaveLength(1);
    await age(sql`update invoices set next_attempt_at = now() - interval '1 minute', due_at = now() - interval '2 days' where provider_invoice_ref = 'in_2'`);
    const run = await runDunning(h.services);
    expect(run.paidOnRetry).toBe(1);
    s = await call<{ subscription: Sub; openInvoices: Invoice[] }>(h, 'billing.subscription.status', {}, { session: owner, tenant: { orgId } });
    expect(s.subscription.status).toBe('active');
    expect(s.openInvoices).toHaveLength(0);
  });
});

describe('the Founder: invoices, dunning rules, abandoned checkouts', () => {
  it('sets dunning rules per country and lists every clinic’s invoices', async () => {
    const def = await call<{ default: { graceDays: number; updatedAt: string | null } }>(h, 'platform.dunning.list', {}, { session: founder });
    expect(def.default).toMatchObject({ graceDays: 7, updatedAt: null });
    await call(h, 'platform.dunning.set', { countryCode: null, retryDays: [2, 1], reminderDaysBefore: [0, 5], graceDays: 10, cancelAfterDays: 30, reactivateOnPayment: true }, { session: founder });
    await call(h, 'platform.dunning.set', { countryCode: 'PT', retryDays: [1], reminderDaysBefore: [], graceDays: 3, cancelAfterDays: 20, reactivateOnPayment: false }, { session: founder });
    const after = await call<{ default: { retryDays: number[]; reminderDaysBefore: number[] }; countries: { countryCode: string; graceDays: number }[] }>(h, 'platform.dunning.list', {}, { session: founder });
    expect(after.default).toMatchObject({ retryDays: [1, 2], reminderDaysBefore: [5, 0] });
    expect(after.countries).toEqual([expect.objectContaining({ countryCode: 'PT', graceDays: 3 })]);
    await call(h, 'platform.dunning.remove', { countryCode: 'PT', reason: 'volta ao padrão' }, { session: founder });
    // Soft-deleted with the reason, audited with the rules it had (laws 3 and 16); a reason is required.
    const gone = await age(sql`select deleted_at, deletion_reason from dunning_policies where country_code = 'PT'`);
    expect(gone.rows[0]).toMatchObject({ deletion_reason: 'volta ao padrão', deleted_at: expect.any(String) as string });
    const audit = await age(sql`select before, after, reason from audit_events where action = 'platform.dunning.remove' order by occurred_at desc limit 1`);
    expect(audit.rows[0]).toMatchObject({ before: expect.objectContaining({ graceDays: 3, reactivateOnPayment: false }) as unknown, after: null, reason: 'volta ao padrão' });
    await call(h, 'platform.dunning.set', { countryCode: 'PT', retryDays: [1], reminderDaysBefore: [], graceDays: 3, cancelAfterDays: 20, reactivateOnPayment: false }, { session: founder });
    await expectCode(call(h, 'platform.dunning.remove', { countryCode: 'PT' }, { session: founder }), 'validation_failed');
    await call(h, 'platform.dunning.remove', { countryCode: 'PT', reason: 'volta ao padrão' }, { session: founder });
    await expectCode(call(h, 'platform.dunning.remove', { countryCode: 'PT', reason: 'volta ao padrão' }, { session: founder }), 'not_found');
    const inv = await call<{ items: (Invoice & { organizationName: string; countryCode: string })[] }>(h, 'platform.invoice.list', { limit: 50 }, { session: founder });
    expect(inv.items.length).toBeGreaterThanOrEqual(4);
    expect(new Set(inv.items.map((i) => i.countryCode))).toEqual(new Set(['BR', 'PT']));
  });

  it('voids and settles invoices manually, with reasons', async () => {
    const { orgId, owner } = await makeOrg('Clínica Manual', 'manual@x.com.br', { cnpj: '11.444.777/0001-61' });
    await call(h, 'billing.checkout.create', { planId: clinic.id, billingCycle: 'monthly' }, { session: owner, tenant: { orgId } });
    const ref = (await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ r: string }>(sql`select provider_ref as r from subscriptions where organization_id = ${orgId}`))).rows[0]!.r;
    await asaasEvent('PAYMENT_CREATED', { id: 'pay_m1', subscription: ref, value: 899, status: 'PENDING', dueDate: '2026-12-20' });
    await asaasEvent('PAYMENT_CREATED', { id: 'pay_m2', subscription: ref, value: 899, status: 'PENDING', dueDate: '2027-01-20' });
    const open = await call<{ items: Invoice[] }>(h, 'platform.invoice.list', { organizationId: orgId, status: 'open' }, { session: founder });
    expect(open.items).toHaveLength(2);
    const settled = await call<Invoice>(h, 'platform.invoice.mark_paid', { invoiceId: open.items[0]!.id, reason: 'pago por transferência' }, { session: founder });
    expect(settled.status).toBe('paid');
    const voided = await call<Invoice>(h, 'platform.invoice.void', { invoiceId: open.items[1]!.id, reason: 'cobrança duplicada' }, { session: founder });
    expect(voided.status).toBe('void');
    await expectCode(call(h, 'platform.invoice.void', { invoiceId: open.items[1]!.id, reason: 'de novo' }, { session: founder }), 'invalid_state');
    const sub = (await call<{ subscription: { id: string } }>(h, 'billing.subscription.status', {}, { session: owner, tenant: { orgId } })).subscription;
    await call(h, 'platform.subscription.end_now', { subscriptionId: sub.id, reason: 'pedido da clínica' }, { session: founder });
    expect(ended.at(-1)).toMatchObject({ organizationId: orgId, reason: 'canceled' });
  });

  it('closes checkouts that were never completed', async () => {
    const { orgId, owner } = await makeOrg('Clínica Porto', 'porto@x.pt', { countryCode: 'PT', taxId: { type: 'pt.nipc', value: '501442600' } });
    await call(h, 'billing.checkout.create', { planId: solo.id, billingCycle: 'annual' }, { session: owner, tenant: { orgId } });
    await age(sql`update subscriptions set started_at = now() - interval '25 hours' where organization_id = ${orgId}`);
    expect((await runDunning(h.services)).checkoutsExpired).toBeGreaterThanOrEqual(1);
    const s = await call<{ subscription: unknown }>(h, 'billing.subscription.status', {}, { session: owner, tenant: { orgId } });
    expect(s.subscription).toBeNull();
    await expectCode(call(h, 'platform.invoice.list', {}, { session: owner }), 'permission_denied');
  });
});
