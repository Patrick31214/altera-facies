import { describe, expect, it } from 'vitest';
import { AppError } from '../errors';
import { FakeProviders, SECRETS, mercadoPagoSignature, stripeEvent, stripeSignature } from '../../test/fake-providers';
import { AsaasGateway } from './asaas';
import { formEncode, fromDecimal, header, providerFailure, providerRequest, ProviderHttpError, safeEqual, toDecimal, toDecimalNumber } from './http';
import { MercadoPagoGateway } from './mercadopago';
import { PagarmeGateway } from './pagarme';
import { PaymentsRouter, paymentsConfigFromEnv, paymentsRouterOf } from './router';
import { StripeGateway } from './stripe';
import type { VerifiedEvent } from './types';
import { NotConnectedPaymentProvider } from '../billing/provider';

const fake = new FakeProviders();
const stripe = new StripeGateway(SECRETS.stripe, fake.fetch);
const asaas = new AsaasGateway(SECRETS.asaas, fake.fetch);
const pagarme = new PagarmeGateway(SECRETS.pagarme, fake.fetch);
const mp = new MercadoPagoGateway(SECRETS.mercadopago, fake.fetch);
const ev = (provider: VerifiedEvent['provider'], type: string, payload: unknown, accountRef: string | null = null): VerifiedEvent => ({ provider, eventRef: 'e1', type, accountRef, payload });

describe('amounts and transport', () => {
  it('converts minor units to provider decimals exactly, in every exponent', () => {
    expect(toDecimal(123_456, 'BRL')).toBe('1234.56');
    expect(toDecimal(5, 'BRL')).toBe('0.05');
    expect(toDecimal(-5, 'BRL')).toBe('-0.05');
    expect(toDecimal(1500, 'JPY')).toBe('1500');
    expect(toDecimal(1_234_567, 'KWD')).toBe('1234.567');
    expect(toDecimalNumber(15_050, 'BRL')).toBe(150.5);
    expect(() => toDecimal(1.5, 'BRL')).toThrow();
    expect(() => toDecimal(1, 'ZZZ')).toThrow();
    expect(fromDecimal(150.5, 'BRL')).toBe(15_050);
    expect(fromDecimal('0.1', 'BRL')).toBe(10);
    expect(fromDecimal(0.1 + 0.2, 'BRL')).toBe(30);
    expect(fromDecimal('2.345', 'BRL')).toBe(235);
    expect(fromDecimal('-1.20', 'BRL')).toBe(-120);
    expect(fromDecimal(null, 'BRL')).toBe(0);
    expect(fromDecimal('', 'BRL')).toBe(0);
    expect(fromDecimal(1500, 'JPY')).toBe(1500);
    expect(() => fromDecimal('abc', 'BRL')).toThrow();
  });

  it('form-encodes nested objects and arrays like Stripe expects', () => {
    expect(formEncode({ a: 1, b: { c: 'x y', d: [1, 2] }, e: [{ f: true }], g: null, h: undefined }).map(decodeURIComponent)).toEqual(['a=1', 'b[c]=x y', 'b[d][0]=1', 'b[d][1]=2', 'e[0][f]=true']);
  });

  it('maps HTTP failures: 5xx/429/network are retryable, 402 is a decline, other 4xx keep the body', async () => {
    const reply = (status: number, text = '{}') => () => Promise.resolve({ status, headers: { get: () => null }, text: () => Promise.resolve(text) });
    await expect(providerRequest(reply(503), 'x', { method: 'GET', url: 'u' })).rejects.toMatchObject({ code: 'payment_provider_error' });
    await expect(providerRequest(reply(429), 'x', { method: 'GET', url: 'u' })).rejects.toMatchObject({ code: 'payment_provider_error' });
    await expect(providerRequest(() => Promise.reject(new Error('down')), 'x', { method: 'GET', url: 'u' })).rejects.toMatchObject({ code: 'payment_provider_error' });
    await expect(providerRequest(reply(400, 'not json'), 'x', { method: 'GET', url: 'u' })).rejects.toBeInstanceOf(ProviderHttpError);
    expect(await providerRequest(reply(200, ''), 'x', { method: 'GET', url: 'u' })).toBeNull();
    expect(() => providerFailure(new ProviderHttpError('x', 402, {}), 'x')).toThrow(expect.objectContaining({ code: 'payment_failed' }) as Error);
    expect(() => providerFailure(new ProviderHttpError('x', 400, {}), 'x')).toThrow(expect.objectContaining({ code: 'payment_provider_error' }) as Error);
    expect(() => providerFailure(new Error('other'), 'x')).toThrow('other');
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'ab')).toBe(false);
    expect(header({ 'X-Foo': 'bar' }, 'x-foo')).toBe('bar');
    expect(header({}, 'x-foo')).toBeUndefined();
  });
});

describe('router and configuration', () => {
  it('reads credentials from the environment only and reports what is connected', async () => {
    expect(paymentsConfigFromEnv({})).toMatchObject({ stripe: null, asaas: null, pagarme: null, mercadopago: null, publicUrl: 'http://localhost:3000' });
    const cfg = paymentsConfigFromEnv({
      PUBLIC_APP_URL: 'https://app.example.com/',
      STRIPE_SECRET_KEY: 'sk',
      STRIPE_WEBHOOK_SECRET: 'wh',
      ASAAS_API_KEY: 'k',
      ASAAS_WEBHOOK_TOKEN: 't',
      ASAAS_ENVIRONMENT: 'production',
      PAGARME_SECRET_KEY: 'p',
      MERCADOPAGO_CLIENT_ID: 'c',
      MERCADOPAGO_CLIENT_SECRET: 's',
      MERCADOPAGO_WEBHOOK_SECRET: 'w',
    });
    expect(cfg).toMatchObject({ publicUrl: 'https://app.example.com', stripe: { connectWebhookSecret: null }, asaas: { environment: 'production' }, pagarme: { webhookSecret: null } });
    const router = new PaymentsRouter(cfg, fake.fetch);
    expect(router.configuredProviders()).toEqual(['stripe', 'asaas', 'pagarme', 'mercadopago']);
    expect((await router.status()).connected).toBe(true);
    expect(router.notificationUrl('asaas')).toBe('https://app.example.com/v1/webhooks/payments/asaas');
    expect(router.gateway('nope')).toBeNull();
    await expect(router.charge({} as never)).rejects.toMatchObject({ code: 'unsupported' });
    const empty = new PaymentsRouter({ publicUrl: 'http://x' });
    expect((await empty.status()).connected).toBe(false);
    expect(() => empty.require('stripe')).toThrow(AppError);
    expect(paymentsRouterOf(router)).toBe(router);
    expect(paymentsRouterOf(new NotConnectedPaymentProvider())).toBeNull();
    expect(new StripeGateway(null, fake.fetch).configured()).toBe(false);
    expect(new AsaasGateway(null, fake.fetch).configured()).toBe(false);
    expect(new PagarmeGateway(null, fake.fetch).configured()).toBe(false);
    expect(new MercadoPagoGateway(null, fake.fetch).configured()).toBe(false);
  });
});

describe('Stripe', () => {
  it('verifies signatures against both endpoint secrets and rejects malformed deliveries', () => {
    const body = stripeEvent('payment_intent.succeeded', { id: 'pi_1' });
    expect(stripe.verifyWebhook(Buffer.from(body), { 'Stripe-Signature': stripeSignature(body) }, new Date()).type).toBe('payment_intent.succeeded');
    expect(stripe.verifyWebhook(Buffer.from(body), { 'stripe-signature': stripeSignature(body, SECRETS.stripe.connectWebhookSecret) }, new Date()).eventRef).toMatch(/^evt_/);
    expect(() => stripe.verifyWebhook(Buffer.from(body), {}, new Date())).toThrow(AppError);
    expect(() => stripe.verifyWebhook(Buffer.from('nope'), { 'stripe-signature': stripeSignature('nope') }, new Date())).toThrow(AppError);
    expect(() => stripe.verifyWebhook(Buffer.from('{}'), { 'stripe-signature': stripeSignature('{}') }, new Date())).toThrow(AppError);
  });

  it('normalizes payment, refund, dispute, payout, invoice and subscription events', () => {
    const pi = (status: string, extra: Record<string, unknown> = {}) => stripe.normalizeEvent(ev('stripe', `payment_intent.${status}`, { data: { object: { id: 'pi_1', amount: 1000, currency: 'brl', status, metadata: { af_reference: 'r1' }, ...extra } } }))[0];
    expect(pi('succeeded', { latest_charge: { amount_refunded: 0, created: 1, payment_method_details: { type: 'pix' } } })).toMatchObject({ kind: 'charge', reference: 'r1', snapshot: { status: 'paid', method: 'pix' } });
    expect(pi('succeeded', { latest_charge: { amount_refunded: 1000 } })).toMatchObject({ snapshot: { status: 'refunded' } });
    expect(pi('succeeded', { latest_charge: { amount_refunded: 10 } })).toMatchObject({ snapshot: { status: 'partially_refunded' } });
    expect(pi('succeeded', { latest_charge: { disputed: true, payment_method_details: { type: 'card', card: { installments: { plan: { count: 3 } } } } } })).toMatchObject({ snapshot: { status: 'disputed', installments: 3 } });
    expect(pi('processing')).toMatchObject({ snapshot: { status: 'processing' } });
    expect(pi('requires_action')).toMatchObject({ snapshot: { status: 'requires_action' } });
    expect(pi('canceled')).toMatchObject({ snapshot: { status: 'canceled' } });
    expect(pi('requires_payment_method', { last_payment_error: { code: 'card_declined' } })).toMatchObject({ snapshot: { status: 'failed' } });
    expect(pi('requires_payment_method')).toMatchObject({ snapshot: { status: 'pending' } });
    const session = (type: string, extra: Record<string, unknown>) => stripe.normalizeEvent(ev('stripe', type, { created: 1, data: { object: { id: 'cs_1', mode: 'payment', amount_total: 100, currency: 'brl', client_reference_id: 'r', ...extra } } }))[0];
    expect(session('checkout.session.expired', {})).toMatchObject({ snapshot: { status: 'expired' } });
    expect(session('checkout.session.async_payment_failed', {})).toMatchObject({ snapshot: { status: 'failed' } });
    expect(session('checkout.session.completed', { payment_status: 'unpaid' })).toMatchObject({ providerChargeRef: 'cs_1', snapshot: { status: 'processing' } });
    expect(stripe.normalizeEvent(ev('stripe', 'checkout.session.completed', { data: { object: { id: 'cs_2', mode: 'subscription', subscription: 'sub_1', customer: { id: 'cus_1' }, metadata: { af_reference: 'r2' } } } }))[0]).toEqual({
      kind: 'checkout_completed',
      providerCheckoutRef: 'cs_2',
      reference: 'r2',
      providerChargeRef: null,
      providerSubscriptionRef: 'sub_1',
      providerCustomerRef: 'cus_1',
    });
    expect(stripe.normalizeEvent(ev('stripe', 'checkout.session.expired', { data: { object: { id: 'cs_3', mode: 'subscription' } } }))[0]!.kind).toBe('ignored');
    expect(stripe.normalizeEvent(ev('stripe', 'charge.refunded', { data: { object: { object: 'charge', payment_intent: 'pi_1', amount: 100, amount_refunded: 100, refunded: true, currency: 'brl' } } })).map((e) => e.kind)).toEqual(['refund', 'charge']);
    expect(stripe.normalizeEvent(ev('stripe', 'refund.updated', { data: { object: { object: 'refund', id: 're_1', payment_intent: 'pi_1', amount: 50, status: 'failed' } } }))[0]).toMatchObject({ kind: 'refund', status: 'failed' });
    expect(stripe.normalizeEvent(ev('stripe', 'refund.updated', { data: { object: { object: 'refund', id: 're_1' } } }))[0]!.kind).toBe('ignored');
    for (const [s, want] of [['warning_needs_response', 'needs_response'], ['warning_under_review', 'under_review'], ['lost', 'lost'], ['warning_closed', 'closed']]) {
      expect(stripe.normalizeEvent(ev('stripe', 'charge.dispute.updated', { data: { object: { id: 'dp', payment_intent: 'pi_1', status: s } } }))[0]).toMatchObject({ kind: 'dispute', status: want });
    }
    expect(stripe.normalizeEvent(ev('stripe', 'charge.dispute.created', { data: { object: { id: 'dp' } } }))[0]!.kind).toBe('ignored');
    expect(stripe.normalizeEvent(ev('stripe', 'payout.failed', { data: { object: { id: 'po', amount: 1, currency: 'brl', failure_code: 'account_closed' } } }))[0]).toMatchObject({ status: 'failed', failureReason: 'account_closed', incoming: true });
    expect(stripe.normalizeEvent(ev('stripe', 'payout.canceled', { data: { object: { id: 'po' } } }))[0]).toMatchObject({ status: 'canceled' });
    expect(stripe.normalizeEvent(ev('stripe', 'transfer.reversed', { data: { object: { id: 'tr', amount: 5, currency: 'eur' } } }))[0]).toMatchObject({ kind: 'payout', status: 'failed', incoming: false });
    const inv = (type: string, extra: Record<string, unknown> = {}) => stripe.normalizeEvent(ev('stripe', type, { data: { object: { id: 'in_1', subscription: 'sub_1', amount_due: 49_900, currency: 'brl', attempt_count: 2, hosted_invoice_url: 'https://inv', ...extra } } }))[0];
    expect(inv('invoice.paid', { status_transitions: { paid_at: 1 } })).toMatchObject({ kind: 'subscription_invoice', status: 'paid', amountCents: 49_900, attempt: 2 });
    expect(inv('invoice.payment_failed')).toMatchObject({ status: 'failed' });
    expect(inv('invoice.voided')).toMatchObject({ status: 'void' });
    expect(inv('invoice.finalized', { due_date: 2 })).toMatchObject({ status: 'open' });
    expect(stripe.normalizeEvent(ev('stripe', 'invoice.paid', { data: { object: { id: 'in_2' } } }))[0]!.kind).toBe('ignored');
    for (const [s, want] of [['active', 'active'], ['trialing', 'active'], ['past_due', 'past_due'], ['unpaid', 'past_due'], ['incomplete', 'incomplete'], ['canceled', 'canceled']]) {
      expect(stripe.normalizeEvent(ev('stripe', 'customer.subscription.updated', { data: { object: { id: 'sub_1', status: s } } }))[0]).toMatchObject({ status: want });
    }
    expect(stripe.normalizeEvent(ev('stripe', 'customer.subscription.deleted', { data: { object: { id: 'sub_1', status: 'active' } } }))[0]).toMatchObject({ status: 'canceled' });
    expect(stripe.normalizeEvent(ev('stripe', 'customer.created', { data: { object: {} } }))[0]!.kind).toBe('ignored');
  });

  it('runs subscriptions through Billing: checkout, amount changes, retries and cancellation', async () => {
    const r = await stripe.createSubscription({
      account: { kind: 'platform' },
      countryCode: 'PT',
      customer: { name: 'Clínica', email: 'c@x.pt', countryCode: 'PT' },
      amountCents: 9_900,
      currency: 'EUR',
      interval: 'month',
      description: 'Pro',
      reference: 'sub-ref',
      idempotencyKey: 'k1',
      methods: ['card'],
      firstChargeAt: new Date(Date.now() + 14 * 86_400_000),
      urls: { successUrl: 's', cancelUrl: 'c', notificationUrl: 'n' },
    });
    expect(r).toMatchObject({ providerSubscriptionRef: null, providerCustomerRef: expect.stringMatching(/^cus_/) as string });
    expect(decodeURIComponent(fake.last('POST', /checkout\/sessions$/)!.body!)).toContain('subscription_data[trial_end]=');
    await stripe.updateSubscriptionAmount({ kind: 'platform' }, 'sub_9', 12_900, 'EUR', 'year');
    expect(decodeURIComponent(fake.last('POST', /subscriptions\/sub_9$/)!.body!)).toContain('items[0][price_data][recurring][interval]=year');
    expect(await stripe.retryInvoice({ kind: 'platform' }, 'in_9')).toEqual({ status: 'paid' });
    await stripe.cancelSubscription({ kind: 'platform' }, 'sub_9');
    expect(fake.last('DELETE', /subscriptions\/sub_9$/)).toBeTruthy();
    await expect(stripe.createPayout({ account: { kind: 'platform' }, destination: { kind: 'pix', key: 'k', keyType: 'email' }, amountCents: 1, currency: 'EUR', description: 'd', reference: 'r', idempotencyKey: 'i' })).rejects.toThrow();
    const t = await stripe.createPayout({ account: { kind: 'platform' }, destination: { kind: 'connected_account', accountRef: 'acct_9' }, amountCents: 500, currency: 'EUR', description: 'd', reference: 'r', idempotencyKey: 'i' });
    expect(t.status).toBe('paid');
  });
});

describe('Asaas', () => {
  it('normalizes subscription payments, chargebacks, transfers and account status', () => {
    const p = (event: string, payment: Record<string, unknown>) => asaas.normalizeEvent(ev('asaas', event, { event, payment: { id: 'pay_1', value: 499, billingType: 'BOLETO', dueDate: '2026-12-10', ...payment } }));
    expect(p('PAYMENT_CONFIRMED', { subscription: 'sub_1', status: 'CONFIRMED', invoiceUrl: 'https://i' })[0]).toMatchObject({ kind: 'subscription_invoice', status: 'paid', amountCents: 49_900, hostedUrl: 'https://i' });
    expect(p('PAYMENT_OVERDUE', { subscription: 'sub_1', status: 'OVERDUE' })[0]).toMatchObject({ status: 'open', failureReason: 'overdue' });
    expect(p('PAYMENT_CREDIT_CARD_CAPTURE_REFUSED', { subscription: 'sub_1', status: 'PENDING' })[0]).toMatchObject({ status: 'failed', failureReason: 'card_refused' });
    expect(p('PAYMENT_DELETED', { subscription: 'sub_1' })[0]).toMatchObject({ status: 'void' });
    expect(p('PAYMENT_REFUNDED', { subscription: 'sub_1', status: 'REFUNDED' })[0]).toMatchObject({ status: 'refunded' });
    expect(p('PAYMENT_REFUNDED', { status: 'REFUNDED' }).map((e) => e.kind)).toEqual(['charge', 'refund']);
    expect(p('PAYMENT_PARTIALLY_REFUNDED', { status: 'RECEIVED', refunds: [{ value: 100, status: 'DONE' }] })[0]).toMatchObject({ snapshot: { status: 'partially_refunded', refundedCents: 10_000 } });
    expect(p('PAYMENT_CHARGEBACK_REQUESTED', { status: 'CHARGEBACK_REQUESTED', chargeback: { reason: 'fraud' } }).map((e) => (e.kind === 'dispute' ? e.status : e.kind))).toEqual(['charge', 'needs_response']);
    expect(p('PAYMENT_CHARGEBACK_DISPUTE', { status: 'CHARGEBACK_DISPUTE' })[1]).toMatchObject({ status: 'under_review' });
    expect(p('PAYMENT_AWAITING_CHARGEBACK_REVERSAL', { status: 'AWAITING_CHARGEBACK_REVERSAL' })[1]).toMatchObject({ status: 'won' });
    expect(p('PAYMENT_UPDATED', { status: 'AWAITING_RISK_ANALYSIS', netValue: 490, billingType: 'CREDIT_CARD', installmentNumber: 2 })[0]).toMatchObject({ snapshot: { status: 'processing', feeCents: 900, method: 'card', installments: 2 } });
    expect(p('PAYMENT_REPROVED_BY_RISK_ANALYSIS', { status: 'PENDING' })[0]).toMatchObject({ snapshot: { status: 'failed' } });
    expect(asaas.normalizeEvent(ev('asaas', 'PAYMENT_CREATED', { payment: {} }))[0]!.kind).toBe('ignored');
    expect(asaas.normalizeEvent(ev('asaas', 'TRANSFER_FAILED', { transfer: { id: 'tra_1', status: 'FAILED', value: 10, failReason: 'invalid key' } }))[0]).toMatchObject({ kind: 'payout', status: 'failed', failureReason: 'invalid key' });
    expect(asaas.normalizeEvent(ev('asaas', 'TRANSFER_CANCELLED', { transfer: { id: 'tra_1', status: 'CANCELLED' } }))[0]).toMatchObject({ status: 'canceled' });
    expect(asaas.normalizeEvent(ev('asaas', 'TRANSFER_DONE', { transfer: {} }))[0]!.kind).toBe('ignored');
    expect(asaas.normalizeEvent(ev('asaas', 'ACCOUNT_STATUS_GENERAL_APPROVAL_APPROVED', {}, 'acc_1'))[0]).toEqual({ kind: 'account', accountRef: 'acc_1' });
    expect(asaas.normalizeEvent(ev('asaas', 'ACCOUNT_STATUS_GENERAL_APPROVAL_APPROVED', {}))[0]!.kind).toBe('ignored');
    expect(asaas.normalizeEvent(ev('asaas', 'INVOICE_CREATED', {}))[0]!.kind).toBe('ignored');
    expect(() => asaas.verifyWebhook(Buffer.from('nope'), { 'asaas-access-token': SECRETS.asaas.webhookToken })).toThrow(AppError);
    expect(() => asaas.verifyWebhook(Buffer.from('{}'), { 'asaas-access-token': SECRETS.asaas.webhookToken })).toThrow(AppError);
    expect(asaas.verifyWebhook(Buffer.from('{"event":"PAYMENT_CREATED"}'), { 'asaas-access-token': SECRETS.asaas.webhookToken }).eventRef).toMatch(/^[0-9a-f]{64}$/);
  });

  it('creates, changes and cancels subscriptions; refuses other currencies', async () => {
    const r = await asaas.createSubscription({
      account: { kind: 'platform' },
      countryCode: 'BR',
      customer: { name: 'Clínica', taxId: '11222333000181', countryCode: 'BR', phone: '+5511912345678' },
      amountCents: 29_900,
      currency: 'BRL',
      interval: 'year',
      description: 'Solo',
      reference: 'sub-1',
      idempotencyKey: 'k',
      methods: ['pix', 'boleto'],
      firstChargeAt: new Date('2026-12-15T12:00:00Z'),
      urls: { successUrl: 's', cancelUrl: 'c', notificationUrl: 'n' },
    });
    expect(r.providerSubscriptionRef).toMatch(/^sub_/);
    expect(JSON.parse(fake.last('POST', /asaas\.com\/v3\/subscriptions$/)!.body!)).toMatchObject({ value: 299, cycle: 'YEARLY', nextDueDate: '2026-12-15' });
    await asaas.updateSubscriptionAmount({ kind: 'platform' }, r.providerSubscriptionRef!, 34_900, 'BRL', 'month');
    expect(JSON.parse(fake.last('POST', /subscriptions\/sub_/)!.body!)).toMatchObject({ value: 349, cycle: 'MONTHLY', updatePendingPayments: true });
    await asaas.cancelSubscription({ kind: 'platform' }, r.providerSubscriptionRef!);
    await expect(asaas.createCharge({ currency: 'USD' } as never)).rejects.toThrow();
    await expect(asaas.createCharge({ currency: 'BRL', account: { kind: 'connected', accountRef: 'x' }, amountCents: 1, methods: ['pix'], payer: { name: 'x', taxId: '1' } } as never)).rejects.toThrow(/API key/);
    await expect(asaas.createPayout({ account: { kind: 'platform' }, destination: { kind: 'connected_account', accountRef: 'a' } } as never)).rejects.toThrow();
  });
});

describe('Pagar.me and Mercado Pago', () => {
  it('Pagar.me: normalizes recipient, order, refund and chargeback events', () => {
    expect(pagarme.normalizeEvent(ev('pagarme', 'recipient.updated', { data: { id: 're_1' } }))[0]).toEqual({ kind: 'account', accountRef: 're_1' });
    expect(pagarme.normalizeEvent(ev('pagarme', 'recipient.updated', { data: {} }))[0]!.kind).toBe('ignored');
    expect(pagarme.normalizeEvent(ev('pagarme', 'charge.paid', { data: { id: 'ch', order: { id: 'or_1', code: 'r' } } }))[0]).toMatchObject({ providerChargeRef: 'or_1', reference: 'r', snapshot: null });
    expect(pagarme.normalizeEvent(ev('pagarme', 'charge.chargedback', { data: { id: 'ch', amount: 100, order: { id: 'or_1' } } })).map((e) => e.kind)).toEqual(['charge', 'dispute']);
    expect(pagarme.normalizeEvent(ev('pagarme', 'charge.partial_canceled', { data: { id: 'ch', canceled_amount: 50, order: { id: 'or_1' } } })).map((e) => e.kind)).toEqual(['charge', 'refund']);
    expect(pagarme.normalizeEvent(ev('pagarme', 'charge.paid', { data: { id: 'ch' } }))[0]!.kind).toBe('ignored');
    expect(() => pagarme.verifyWebhook(Buffer.from('{}'), {})).toThrow(AppError);
  });

  it('Pagar.me: reads orders in every state', async () => {
    const order = (charge: Record<string, unknown>, status = 'paid') => {
      fake.state.pagarmeOrders.set('or_t', { id: 'or_t', code: 'c', amount: 1000, currency: 'BRL', status, charges: [{ id: 'ch_t', amount: 1000, ...charge }] });
      return pagarme.getCharge({ kind: 'platform' }, 'or_t');
    };
    expect(await order({ status: 'paid', canceled_amount: 1000 })).toMatchObject({ status: 'refunded', refundedCents: 1000 });
    expect(await order({ status: 'paid', canceled_amount: 100, payment_method: 'credit_card', last_transaction: { installments: 4 } })).toMatchObject({ status: 'partially_refunded', method: 'card', installments: 4 });
    expect(await order({ status: 'canceled', paid_amount: 1000 })).toMatchObject({ status: 'refunded' });
    expect(await order({ status: 'canceled' })).toMatchObject({ status: 'canceled' });
    expect(await order({ status: 'failed' })).toMatchObject({ status: 'failed' });
    expect(await order({ status: 'chargedback', payment_method: 'boleto' })).toMatchObject({ status: 'disputed', method: 'boleto' });
    expect(await order({ status: 'processing' })).toMatchObject({ status: 'processing' });
    expect(await order({ status: 'pending' }, 'pending')).toMatchObject({ status: 'pending' });
    await pagarme.cancelCharge({ kind: 'platform' }, 'or_t');
    expect(fake.state.pagarmeOrders.get('or_t')!.status).toBe('canceled');
    await expect(pagarme.createCharge({ currency: 'USD' } as never)).rejects.toThrow();
    await expect(pagarme.createCharge({ currency: 'BRL', account: { kind: 'platform' } } as never)).rejects.toThrow();
  });

  it('Mercado Pago: verifies signatures with timestamps and reads payments in every state', async () => {
    const body = JSON.stringify({ id: 1, type: 'payment', data: { id: 'ABC' } });
    expect(mp.verifyWebhook(Buffer.from(body), { 'x-signature': mercadoPagoSignature('ABC', 'r'), 'x-request-id': 'r' }, new Date()).eventRef).toBe('1');
    expect(() => mp.verifyWebhook(Buffer.from(body), { 'x-signature': mercadoPagoSignature('ABC', 'r', undefined, 1), 'x-request-id': 'r' }, new Date())).toThrow(AppError);
    expect(() => mp.verifyWebhook(Buffer.from('x'), { 'x-signature': 'ts=1,v1=2' }, new Date())).toThrow(AppError);
    expect(() => mp.verifyWebhook(Buffer.from('{}'), { 'x-signature': 'ts=1,v1=2' }, new Date())).toThrow(AppError);
    expect(mp.normalizeEvent(ev('mercadopago', 'mp-connect', { type: 'mp-connect' }, '1'))[0]).toEqual({ kind: 'account', accountRef: '1' });
    expect(mp.normalizeEvent(ev('mercadopago', 'merchant_order', { type: 'merchant_order', data: { id: '1' } }))[0]!.kind).toBe('ignored');
    const seller = { kind: 'connected' as const, accountRef: '1', credentials: { accessToken: 'tok' } };
    const read = async (p: Record<string, unknown>) => {
      fake.state.mpPayments.set('42', { id: 42, transaction_amount: 10, currency_id: 'BRL', ...p });
      return mp.getCharge(seller, '42');
    };
    expect(await read({ status: 'refunded' })).toMatchObject({ status: 'refunded' });
    expect(await read({ status: 'charged_back' })).toMatchObject({ status: 'disputed' });
    expect(await read({ status: 'rejected' })).toMatchObject({ status: 'failed' });
    expect(await read({ status: 'cancelled' })).toMatchObject({ status: 'canceled' });
    expect(await read({ status: 'in_process', payment_type_id: 'ticket' })).toMatchObject({ status: 'processing', method: 'boleto' });
    expect(await read({ status: 'pending', payment_type_id: 'bank_transfer', payment_method_id: 'pix', fee_details: [{ amount: 0.5 }] })).toMatchObject({ status: 'pending', method: 'pix', feeCents: 50 });
    expect(await read({ status: 'approved', payment_type_id: 'debit_card' })).toMatchObject({ method: 'debit' });
    expect(await read({ status: 'approved', payment_type_id: 'bank_transfer' })).toMatchObject({ method: 'bank_transfer' });
    expect(await mp.getCharge(seller, 'pref:p1:no-such-ref')).toMatchObject({ status: 'pending', reference: 'no-such-ref' });
    await mp.cancelCharge(seller, 'pref:p1:ref');
    expect(fake.last('PUT', /checkout\/preferences\/p1$/)).toBeTruthy();
    await mp.cancelCharge(seller, '42');
    expect(JSON.parse(fake.last('PUT', /payments\/42$/)!.body!)).toEqual({ status: 'cancelled' });
    await expect(mp.getCharge({ kind: 'platform' }, '42')).rejects.toThrow(/seller/);
    expect(new MercadoPagoGateway(SECRETS.mercadopago, fake.fetch).authorizeUrl({ countryCode: 'ZZ', state: 's', redirectUri: 'r' })).toMatch(/^https:\/\/auth\.mercadopago\.com\//);
  });
});
