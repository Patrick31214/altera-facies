import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../errors';
import { SECRETS, mercadoPagoSignature, pagarmeSignature, stripeSignature } from '../../test/fake-providers';
import { AsaasGateway } from './asaas';
import { PROVIDERS, maxInstallmentsOf, methodsListed, methodsOf, providerDefinition, providerOperatesIn, providersFor } from './catalog';
import { formEncode, fromDecimal, providerRequest, text, type FetchLike } from './http';
import { MercadoPagoGateway } from './mercadopago';
import { PagarmeGateway } from './pagarme';
import { PaymentsRouter, paymentsConfigFromEnv } from './router';
import { StripeGateway } from './stripe';
import type { CreateChargeInput, VerifiedEvent } from './types';

/**
 * Provider adapters, path by path: every status mapping, every optional field, every failure.
 * Responses are scripted (recorded shapes from the providers' documentation); nothing leaves the
 * process. Each request the adapter makes is checked, not only what it returns.
 */

type Reply = { status?: number; body?: unknown; raw?: string };
interface Sent {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | undefined;
}

/** A fetch that answers the scripted replies in order and records every request. */
function scripted(...replies: Reply[]) {
  const sent: Sent[] = [];
  const fetch: FetchLike = (url, init) => {
    sent.push({ method: init.method, url, headers: init.headers, body: init.body });
    const r = replies.shift();
    if (!r) return Promise.reject(new Error(`unexpected request ${init.method} ${url}`));
    const raw = r.raw ?? (r.body === undefined ? '' : JSON.stringify(r.body));
    return Promise.resolve({ status: r.status ?? 200, headers: { get: () => null }, text: () => Promise.resolve(raw) });
  };
  const json = (i: number) => JSON.parse(sent[i]!.body ?? 'null') as Record<string, unknown>;
  const form = (i: number) => Object.fromEntries((sent[i]!.body ?? '').split('&').filter(Boolean).map((p) => p.split('=').map(decodeURIComponent) as [string, string]));
  return { fetch, sent, json, form, left: () => replies.length };
}

const ev = (provider: VerifiedEvent['provider'], type: string, payload: unknown, accountRef: string | null = null): VerifiedEvent => ({ provider, eventRef: 'e', type, accountRef, payload });
const URLS = { successUrl: 'https://app/ok', cancelUrl: 'https://app/cancel', notificationUrl: 'https://api/hook' };
const charge = (over: Partial<CreateChargeInput>): CreateChargeInput => ({
  account: { kind: 'platform' },
  countryCode: 'BR',
  amountCents: 10_000,
  currency: 'BRL',
  description: 'Toxina botulínica',
  methods: ['card'],
  maxInstallments: 1,
  payer: null,
  reference: 'chg-1',
  idempotencyKey: 'idem-1',
  expiresAt: new Date(Date.now() + 3 * 86_400_000),
  urls: URLS,
  ...over,
});
const platform = { kind: 'platform' as const };

afterEach(() => {
  vi.unstubAllGlobals();
});

// ── Transport, catalog and router ─────────────────────────────────────────────────
describe('transport helpers', () => {
  it('encodes non-scalar leaves as empty values and parses every decimal shape', () => {
    expect(formEncode({ f: () => 1 })).toEqual(['f=']);
    expect(fromDecimal('.5', 'BRL')).toBe(50);
    expect(fromDecimal('12', 'BRL')).toBe(1200);
    expect(fromDecimal('0.004', 'BRL')).toBe(0);
    expect(fromDecimal('0.005', 'BRL')).toBe(1);
    expect(text('a')).toBe('a');
    expect(text(5)).toBe('5');
    expect(text({}, 'x')).toBe('x');
    expect(text(null)).toBe('');
  });

  it('aborts a provider that does not answer in time (retryable network failure)', async () => {
    let aborted = false;
    const hanging: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          aborted = true;
          reject(new Error('aborted'));
        });
      });
    await expect(providerRequest(hanging, 'x', { method: 'GET', url: 'u', timeoutMs: 5 })).rejects.toMatchObject({ code: 'payment_provider_error', details: { provider: 'x', reason: 'network' } });
    expect(aborted).toBe(true);
  });
});

describe('provider catalog', () => {
  it('answers countries, methods and installments from the table', () => {
    expect(methodsOf('mercadopago', 'AR')).toEqual(['card', 'debit']);
    expect(methodsOf('mercadopago', 'CL')).toEqual(['card']);
    expect(methodsOf('stripe', 'PT')).toEqual(['card']);
    expect(methodsOf('asaas', 'PT')).toEqual([]);
    expect(methodsListed(providerDefinition('asaas'), 'PT')).toEqual([]);
    expect(methodsListed(providerDefinition('stripe'), 'ZZ')).toEqual(['card']);
    expect(maxInstallmentsOf('stripe', 'US')).toBe(1);
    expect(maxInstallmentsOf('stripe', 'BR')).toBe(12);
    expect(maxInstallmentsOf('asaas', 'US')).toBe(1);
    expect(providerOperatesIn('pagarme', 'BR')).toBe(true);
    expect(providerOperatesIn('pagarme', 'PT')).toBe(false);
    expect(providersFor('BR', 'clinic')).toEqual(['stripe', 'asaas', 'pagarme', 'mercadopago']);
    expect(providersFor('PT', 'payouts')).toEqual(['stripe']);
    expect(PROVIDERS.map((p) => p.id)).toEqual(['stripe', 'asaas', 'pagarme', 'mercadopago']);
  });
});

describe('payments router', () => {
  it('uses the global fetch by default and the sandbox for Asaas unless production is set', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', (url: string) => {
      calls.push(url);
      return Promise.resolve({ status: 200, headers: { get: () => null }, text: () => Promise.resolve('{"id":"pi_1","status":"processing","amount":100,"currency":"brl"}') });
    });
    const cfg = paymentsConfigFromEnv({ STRIPE_SECRET_KEY: ' sk ', STRIPE_WEBHOOK_SECRET: 'wh', ASAAS_API_KEY: 'k', ASAAS_WEBHOOK_TOKEN: 't', PAGARME_SECRET_KEY: '   ', PAYMENTS_PUBLIC_URL: 'https://pay.example.com//' });
    expect(cfg).toMatchObject({ publicUrl: 'https://pay.example.com', stripe: { secretKey: 'sk' }, asaas: { environment: 'sandbox' }, pagarme: null, mercadopago: null });
    const router = new PaymentsRouter(cfg);
    expect(router.configuredProviders()).toEqual(['stripe', 'asaas']);
    expect(router.gateway('pagarme')?.configured()).toBe(false);
    expect(() => router.require('pagarme')).toThrow(expect.objectContaining({ code: 'payment_provider_not_connected' }) as Error);
    expect(() => router.require('paypal')).toThrow(expect.objectContaining({ code: 'payment_provider_not_connected' }) as Error);
    expect(await router.require('stripe').getCharge(platform, 'pi_1')).toMatchObject({ status: 'processing', amountCents: 100, currency: 'BRL' });
    expect(calls).toEqual(['https://api.stripe.com/v1/payment_intents/pi_1?expand[]=latest_charge']);
    expect(await router.status()).toMatchObject({ connected: true, provider: 'stripe,asaas', capabilities: ['webhooks', 'invoices', 'card', 'pix', 'boleto'] });
  });

  it('registers the Asaas webhook on sub-accounts at the configured URL, or the API’s own', async () => {
    const reply = () => scripted({ body: { id: 'acc_1', walletId: 'w', apiKey: 'sub-key' } }, { body: { data: [] } });
    const own = reply();
    await new PaymentsRouter({ publicUrl: 'https://api.example.com', asaas: SECRETS.asaas }, own.fetch).require('asaas').createConnectedAccount!({
      countryCode: 'BR',
      business: { name: 'Clínica', email: 'c@x.br', taxId: '11222333000181', countryCode: 'BR' },
      urls: { returnUrl: 'r', refreshUrl: 'f' },
      idempotencyKey: 'i',
      reference: 'acc',
    });
    expect((own.json(0).webhooks as { url: string }[])[0]!.url).toBe('https://api.example.com/v1/webhooks/payments/asaas');
    const set = reply();
    await new PaymentsRouter({ publicUrl: 'https://api.example.com', asaas: { ...SECRETS.asaas, webhookUrl: 'https://hooks.example.com/asaas' } }, set.fetch).require('asaas').createConnectedAccount!({
      countryCode: 'BR',
      business: { name: 'Clínica', email: 'c@x.br', taxId: '11222333000181', countryCode: 'BR' },
      urls: { returnUrl: 'r', refreshUrl: 'f' },
      idempotencyKey: 'i',
      reference: 'acc',
    });
    expect((set.json(0).webhooks as { url: string }[])[0]!.url).toBe('https://hooks.example.com/asaas');
  });
});

// ── Stripe ────────────────────────────────────────────────────────────────────────
describe('Stripe adapter', () => {
  const gw = (s: ReturnType<typeof scripted>, cfg = SECRETS.stripe) => new StripeGateway(cfg, s.fetch);

  it('refuses to call the API without credentials', async () => {
    const s = scripted();
    await expect(new StripeGateway(null, s.fetch).getCharge(platform, 'pi_1')).rejects.toThrow('stripe is not configured');
    await expect(new StripeGateway(null, s.fetch).retryInvoice(platform, 'in_1')).rejects.toThrow('stripe is not configured');
    expect(() => new StripeGateway(null, s.fetch).verifyWebhook(Buffer.from('{}'), { 'stripe-signature': 't=1,v1=x' }, new Date())).toThrow(expect.objectContaining({ code: 'webhook_invalid' }) as Error);
    expect(s.sent).toHaveLength(0);
  });

  it('opens a Checkout session with every method, installments, fee and payer, on the connected account', async () => {
    const s = scripted({ body: { id: 'cs_1', url: 'https://checkout.stripe.com/cs_1' } });
    const r = await gw(s).createCharge(
      charge({
        account: { kind: 'connected', accountRef: 'acct_1' },
        methods: ['card', 'pix', 'boleto', 'bank_transfer', 'debit'],
        maxInstallments: 6,
        payer: { name: 'Ana', email: 'ana@x.br', customerRef: 'cus_9', countryCode: 'BR' },
        applicationFeeCents: 500,
      }),
    );
    expect(r).toEqual({ providerChargeRef: 'cs_1', providerCheckoutRef: 'cs_1', status: 'pending', checkoutUrl: 'https://checkout.stripe.com/cs_1' });
    expect(s.sent[0]!.headers).toMatchObject({ 'stripe-account': 'acct_1', 'idempotency-key': 'idem-1', 'stripe-version': '2024-06-20', authorization: 'Bearer sk_test_fake' });
    const f = s.form(0);
    expect(f).toMatchObject({
      'payment_method_types[0]': 'card',
      'payment_method_types[1]': 'pix',
      'payment_method_types[2]': 'boleto',
      'payment_intent_data[application_fee_amount]': '500',
      customer_email: 'ana@x.br',
      customer: 'cus_9',
      'payment_method_options[boleto][expires_after_days]': '3',
      'payment_method_options[card][installments][enabled]': 'true',
    });
    // The session lives at most 23.5 hours, and the Pix code expires with it.
    expect(Number(f['payment_method_options[pix][expires_after_seconds]'])).toBe(84_600);
    expect(f['payment_method_types[3]']).toBeUndefined();
  });

  it('falls back to card, and offers installments only in Brazil and Mexico', async () => {
    const s = scripted({ body: { id: 'cs_2' } }, { body: { id: 'cs_3' } }, { body: { id: 'cs_4' } });
    expect(await gw(s).createCharge(charge({ methods: ['debit'], countryCode: 'PT', currency: 'EUR', maxInstallments: 6 }))).toMatchObject({ checkoutUrl: null });
    expect(s.form(0)).toMatchObject({ 'payment_method_types[0]': 'card' });
    expect(Object.keys(s.form(0)).some((k) => k.startsWith('payment_method_options'))).toBe(false);
    expect(s.sent[0]!.headers['stripe-account']).toBeUndefined();
    await gw(s).createCharge(charge({ countryCode: 'MX', currency: 'MXN', maxInstallments: 3, account: { kind: 'connected', accountRef: 'acct_2' }, applicationFeeCents: 0 }));
    expect(s.form(1)).toMatchObject({ 'payment_method_options[card][installments][enabled]': 'true' });
    expect(s.form(1)['payment_intent_data[application_fee_amount]']).toBeUndefined();
    await gw(s).createCharge(charge({ maxInstallments: 1 }));
    expect(s.form(2)['payment_method_options[card][installments][enabled]']).toBeUndefined();
  });

  it('reads Checkout sessions with and without their payment, and payment intents', async () => {
    const s = scripted(
      { body: { id: 'cs_1', payment_intent: { id: 'pi_1', status: 'succeeded', amount: 1000, currency: 'brl', application_fee_amount: 100, latest_charge: { created: 1_700_000_000, payment_method_details: { type: 'boleto' } } } } },
      { body: { id: 'cs_2', status: 'expired', amount_total: 500, currency: 'brl', client_reference_id: 'ref-2' } },
      { body: { id: 'cs_3', status: 'complete', payment_status: 'paid', currency: 'eur' } },
      { body: { id: 'cs_4', status: 'open', payment_status: 'unpaid' } },
      { body: { id: 'pi_5', status: 'succeeded', currency: 'brl' } },
    );
    expect(await gw(s).getCharge(platform, 'cs_1')).toMatchObject({ providerChargeRef: 'pi_1', status: 'paid', method: 'boleto', feeCents: 100, paidAt: new Date(1_700_000_000_000) });
    expect(s.sent[0]!.url).toBe('https://api.stripe.com/v1/checkout/sessions/cs_1?expand[]=payment_intent.latest_charge');
    expect(await gw(s).getCharge(platform, 'cs_2')).toEqual({ providerChargeRef: 'cs_2', status: 'expired', amountCents: 500, refundedCents: 0, currency: 'BRL', reference: 'ref-2' });
    expect(await gw(s).getCharge(platform, 'cs_3')).toMatchObject({ status: 'paid', amountCents: 0, currency: 'EUR', reference: null });
    expect(await gw(s).getCharge(platform, 'cs_4')).toMatchObject({ status: 'pending', currency: '' });
    // A succeeded intent without an amount: nothing to compare refunds with.
    expect(await gw(s).getCharge(platform, 'pi_5')).toMatchObject({ status: 'paid', amountCents: 0, refundedCents: 0, method: null, installments: null });
  });

  it('cancels sessions by expiring them and intents by canceling them', async () => {
    const s = scripted({ body: {} }, { body: {} });
    await gw(s).cancelCharge({ kind: 'connected', accountRef: 'acct_1' }, 'cs_9');
    await gw(s).cancelCharge(platform, 'pi_9');
    expect(s.sent.map((r) => `${r.method} ${r.url}`)).toEqual(['POST https://api.stripe.com/v1/checkout/sessions/cs_9/expire', 'POST https://api.stripe.com/v1/payment_intents/pi_9/cancel']);
    expect(s.sent[0]!.headers['stripe-account']).toBe('acct_1');
    // A connected context without an account id runs on the platform account.
    const t = scripted({ body: {} });
    await gw(t).cancelCharge({ kind: 'connected' }, 'pi_1');
    expect(t.sent[0]!.headers['stripe-account']).toBeUndefined();
  });

  it('refunds, returning the application fee on connected accounts, in every refund state', async () => {
    const s = scripted({ body: { id: 're_1', status: 'succeeded' } }, { body: { id: 're_2', status: 'failed' } }, { body: { id: 're_3', status: 'canceled' } }, { body: { id: 're_4', status: 'requires_action' } });
    const refund = (account: { kind: 'platform' | 'connected'; accountRef?: string }) => gw(s).refund({ account, providerChargeRef: 'pi_1', amountCents: 250, currency: 'BRL', reason: 'Pedido da paciente', idempotencyKey: 'r1' });
    expect(await refund({ kind: 'connected', accountRef: 'acct_1' })).toEqual({ providerRefundRef: 're_1', status: 'succeeded' });
    expect(s.form(0)).toMatchObject({ payment_intent: 'pi_1', amount: '250', refund_application_fee: 'true', 'metadata[af_reason]': 'Pedido da paciente' });
    expect(s.sent[0]!.headers['idempotency-key']).toBe('r1');
    expect(await refund(platform)).toEqual({ providerRefundRef: 're_2', status: 'failed' });
    expect(s.form(1).refund_application_fee).toBeUndefined();
    expect((await refund(platform)).status).toBe('canceled');
    expect((await refund(platform)).status).toBe('pending');
  });

  it('subscribes an existing customer without a trial when the first charge is today', async () => {
    const s = scripted({ body: { id: 'cs_s', url: 'https://checkout.stripe.com/cs_s' } });
    const r = await gw(s).createSubscription({
      account: platform,
      countryCode: 'PT',
      customer: { name: 'Clínica', countryCode: 'PT', customerRef: 'cus_known' },
      amountCents: 9_900,
      currency: 'EUR',
      interval: 'month',
      description: 'Pro',
      reference: 'sub-1',
      idempotencyKey: 'k',
      methods: ['card'],
      firstChargeAt: new Date(),
      urls: URLS,
    });
    expect(r).toEqual({ providerSubscriptionRef: null, providerCustomerRef: 'cus_known', checkoutUrl: 'https://checkout.stripe.com/cs_s', providerCheckoutRef: 'cs_s' });
    expect(s.sent).toHaveLength(1);
    expect(s.form(0)['subscription_data[trial_end]']).toBeUndefined();
    const t = scripted({ body: { id: 'cus_new' } }, { body: { id: 'cs_t' } });
    await gw(t).createSubscription({
      account: platform,
      countryCode: 'PT',
      customer: { name: 'Sem email', countryCode: 'PT' },
      amountCents: 9_900,
      currency: 'EUR',
      interval: 'year',
      description: 'Pro',
      reference: 'sub-2',
      idempotencyKey: 'k2',
      methods: ['card'],
      firstChargeAt: new Date(),
      urls: URLS,
    });
    expect(t.form(0)).toEqual({ name: 'Sem email', 'metadata[af_reference]': 'sub-2' });
    expect(t.sent[0]!.headers['idempotency-key']).toBe('k2:customer');
  });

  it('changes amounts only on subscriptions with an item, and manages cancellation, portal and retries', async () => {
    const s = scripted(
      { body: { id: 'sub_1', items: { data: [] } } },
      { body: { id: 'sub_1', items: { data: [{ id: 'si_1', price: { product: { id: 'prod_obj' } } }] } } },
      { body: {} },
      { body: {} },
      { body: { url: 'https://billing.stripe.com/p/1' } },
      { body: { id: 'in_1', status: 'open' } },
      { status: 402, body: { error: { code: 'card_declined' } } },
      { status: 400, body: { error: { code: 'invoice_not_open' } } },
    );
    await expect(gw(s).updateSubscriptionAmount(platform, 'sub_1', 100, 'EUR', 'month')).rejects.toThrow('stripe subscription without item');
    await gw(s).updateSubscriptionAmount(platform, 'sub_1', 12_900, 'EUR', 'month');
    expect(s.form(2)).toMatchObject({ proration_behavior: 'none', 'items[0][id]': 'si_1', 'items[0][price_data][product]': 'prod_obj', 'items[0][price_data][unit_amount]': '12900' });
    await gw(s).setCancelAtPeriodEnd(platform, 'sub_1', true);
    expect(s.form(3)).toEqual({ cancel_at_period_end: 'true' });
    expect(await gw(s).billingPortal('cus_1', 'https://app/assinatura')).toEqual({ url: 'https://billing.stripe.com/p/1' });
    expect(s.form(4)).toEqual({ customer: 'cus_1', return_url: 'https://app/assinatura' });
    expect(await gw(s).retryInvoice(platform, 'in_1')).toEqual({ status: 'open' });
    expect(await gw(s).retryInvoice(platform, 'in_1')).toEqual({ status: 'failed' });
    await expect(gw(s).retryInvoice(platform, 'in_1')).rejects.toMatchObject({ code: 'payment_provider_error', details: { status: 400 } });
  });

  it('opens Express accounts (Pix and boleto in Brazil) and reads their status', async () => {
    const s = scripted({ body: { id: 'acct_br' } }, { body: { url: 'https://connect.stripe.com/br' } }, { body: { id: 'acct_pt' } }, { body: { url: 'https://connect.stripe.com/pt' } });
    const open = (countryCode: string, email: string | null) =>
      gw(s).createConnectedAccount({ countryCode, business: { name: 'Clínica', legalName: null, email, countryCode }, urls: { returnUrl: 'r', refreshUrl: 'f' }, idempotencyKey: `acc-${countryCode}`, reference: 'pa-1' });
    expect(await open('BR', 'c@x.br')).toEqual({ accountRef: 'acct_br', status: 'onboarding', onboardingUrl: 'https://connect.stripe.com/br' });
    expect(s.form(0)).toMatchObject({ country: 'BR', email: 'c@x.br', 'business_profile[name]': 'Clínica', 'capabilities[pix_payments][requested]': 'true', 'capabilities[boleto_payments][requested]': 'true' });
    expect(s.form(1)).toMatchObject({ account: 'acct_br', type: 'account_onboarding', return_url: 'r', refresh_url: 'f' });
    await open('PT', null);
    expect(s.form(2).email).toBeUndefined();
    expect(s.form(2)['capabilities[pix_payments][requested]']).toBeUndefined();

    const read = async (a: Record<string, unknown>) => gw(scripted({ body: a })).getConnectedAccount({ kind: 'connected', accountRef: 'acct_1' });
    expect(await read({ requirements: { disabled_reason: 'rejected.fraud' } })).toEqual({ status: 'rejected', chargesEnabled: false, payoutsEnabled: false, requirements: [] });
    expect(await read({ charges_enabled: true, payouts_enabled: true, details_submitted: true, requirements: { currently_due: [], past_due: [] } })).toMatchObject({ status: 'active', payoutsEnabled: true });
    expect(await read({ charges_enabled: true, details_submitted: true, requirements: { currently_due: ['external_account'], past_due: ['external_account', 'tos'] } })).toEqual({
      status: 'restricted',
      chargesEnabled: true,
      payoutsEnabled: false,
      requirements: ['external_account', 'tos'],
    });
    expect(await read({ details_submitted: true })).toMatchObject({ status: 'restricted', requirements: [] });
    expect(await read({})).toMatchObject({ status: 'onboarding' });
  });

  it('reports reversed transfers as failed payouts and submits dispute evidence', async () => {
    const s = scripted({ body: { id: 'tr_1', reversed: true } }, { body: { id: 'dp_1' } });
    expect(await gw(s).createPayout({ account: platform, destination: { kind: 'connected_account', accountRef: 'acct_9' }, amountCents: 700, currency: 'BRL', description: 'Comissões', reference: 'po-1', idempotencyKey: 'po' })).toEqual({ providerPayoutRef: 'tr_1', status: 'failed' });
    expect(s.form(0)).toMatchObject({ amount: '700', currency: 'brl', destination: 'acct_9', transfer_group: 'po-1' });
    await gw(s).submitDisputeEvidence({ kind: 'connected', accountRef: 'acct_1' }, 'dp_1', 'Termo assinado e fotos do procedimento.');
    expect(s.form(1)).toEqual({ 'evidence[uncategorized_text]': 'Termo assinado e fotos do procedimento.', submit: 'true' });
  });

  it('verifies signatures: tolerance, both secrets, stray segments and missing versions', () => {
    const body = JSON.stringify({ id: 'evt_1', type: 'account.updated', account: 'acct_1', data: { object: { id: 'acct_1' } } });
    const now = new Date();
    const g = gw(scripted());
    expect(g.verifyWebhook(Buffer.from(body), { 'stripe-signature': `${stripeSignature(body)},garbage, v0 = x` }, now)).toMatchObject({ eventRef: 'evt_1', accountRef: 'acct_1' });
    const old = Math.floor(now.getTime() / 1000) - 301;
    expect(() => g.verifyWebhook(Buffer.from(body), { 'stripe-signature': stripeSignature(body, SECRETS.stripe.webhookSecret, old) }, now)).toThrow(expect.objectContaining({ details: { provider: 'stripe', reason: 'timestamp' } }) as Error);
    expect(() => g.verifyWebhook(Buffer.from(body), { 'stripe-signature': 'v1=abc' }, now)).toThrow(expect.objectContaining({ details: { provider: 'stripe', reason: 'timestamp' } }) as Error);
    expect(() => g.verifyWebhook(Buffer.from(body), { 'stripe-signature': `t=${Math.floor(now.getTime() / 1000)}` }, now)).toThrow(expect.objectContaining({ details: { provider: 'stripe', reason: 'signature' } }) as Error);
    // Without a Connect secret, Connect-signed deliveries are refused.
    const single = gw(scripted(), { ...SECRETS.stripe, connectWebhookSecret: null as unknown as string });
    expect(() => single.verifyWebhook(Buffer.from(body), { 'stripe-signature': stripeSignature(body, SECRETS.stripe.connectWebhookSecret) }, now)).toThrow(AppError);
    expect(single.verifyWebhook(Buffer.from(body), { 'stripe-signature': stripeSignature(body) }, now).type).toBe('account.updated');
  });

  it('normalizes the remaining event shapes', () => {
    const g = gw(scripted());
    const n = (type: string, object: Record<string, unknown>, extra: Record<string, unknown> = {}) => g.normalizeEvent(ev('stripe', type, { created: 1_700_000_000, data: { object }, ...extra }));
    expect(n('checkout.session.completed', { id: 'cs_1', mode: 'payment', payment_status: 'no_payment_required', payment_intent: 'pi_1', metadata: { af_reference: 'r-meta' } })[0]).toEqual({
      kind: 'charge',
      providerChargeRef: 'pi_1',
      providerCheckoutRef: 'cs_1',
      reference: 'r-meta',
      snapshot: { providerChargeRef: 'pi_1', status: 'paid', amountCents: 0, refundedCents: 0, currency: '', paidAt: new Date(1_700_000_000_000) },
    });
    expect(n('checkout.session.completed', { id: 'cs_2', mode: 'subscription' })[0]).toMatchObject({ kind: 'checkout_completed', reference: null, providerSubscriptionRef: null, providerCustomerRef: null });
    expect(n('payment_intent.processing', { id: 'pi_2', status: 'processing', amount: 100 })[0]).toMatchObject({ kind: 'charge', reference: null, snapshot: { status: 'processing', paidAt: null } });
    expect(n('charge.refunded', { object: 'charge', payment_intent: { id: 'pi_3' }, refunded: false, metadata: { af_reference: 'r3' } })).toEqual([
      { kind: 'refund', providerChargeRef: 'pi_3', providerRefundRef: null, status: 'succeeded', amountCents: null },
      { kind: 'charge', providerChargeRef: 'pi_3', reference: 'r3', snapshot: { providerChargeRef: 'pi_3', status: 'partially_refunded', amountCents: 0, refundedCents: 0, currency: '' } },
    ]);
    expect(n('refund.created', { object: 'refund', id: 're_1', payment_intent: 'pi_3', amount: 40, status: 'succeeded' })).toEqual([{ kind: 'refund', providerChargeRef: 'pi_3', providerRefundRef: 're_1', status: 'succeeded', amountCents: 40 }]);
    expect(n('charge.refund.updated', { object: 'refund', id: 're_2', payment_intent: 'pi_3', status: 'canceled' })[0]).toMatchObject({ status: 'canceled', amountCents: null });
    expect(n('charge.refund.updated', { object: 'refund', id: 're_3', payment_intent: 'pi_3', status: 'pending' })[0]).toMatchObject({ status: 'pending' });
    expect(n('charge.dispute.closed', { id: 'dp_1', payment_intent: 'pi_3', status: 'won', amount: 900, currency: 'eur', reason: 'fraudulent', evidence_details: { due_by: 1_700_000_000 } })[0]).toEqual({
      kind: 'dispute',
      providerChargeRef: 'pi_3',
      providerDisputeRef: 'dp_1',
      status: 'won',
      amountCents: 900,
      currency: 'EUR',
      reason: 'fraudulent',
      evidenceDueBy: new Date(1_700_000_000_000),
    });
    expect(n('charge.dispute.created', { id: 'dp_2', payment_intent: 'pi_3', status: 'needs_response' })[0]).toMatchObject({ status: 'needs_response', currency: null, amountCents: null, evidenceDueBy: null });
    expect(n('charge.dispute.updated', { id: 'dp_3', payment_intent: 'pi_3', status: 'under_review' })[0]).toMatchObject({ status: 'under_review' });
    expect(n('account.updated', { id: 'acct_7' })).toEqual([{ kind: 'account', accountRef: 'acct_7' }]);
    expect(n('payout.paid', { id: 'po_1', amount: 1000, currency: 'brl' })[0]).toEqual({ kind: 'payout', providerPayoutRef: 'po_1', status: 'paid', amountCents: 1000, currency: 'BRL', failureReason: null, incoming: true });
    expect(n('payout.paid', { id: 'po_2' })[0]).toMatchObject({ amountCents: null, currency: null });
    expect(n('transfer.reversed', { id: 'tr_1' })[0]).toMatchObject({ currency: null, amountCents: null });
    const inv = (type: string, o: Record<string, unknown>) => n(type, { id: 'in_1', subscription: { id: 'sub_1' }, ...o })[0];
    expect(inv('invoice.updated', { status: 'paid', currency: 'eur', next_payment_attempt: 1_700_000_000 })).toMatchObject({ status: 'paid', amountCents: 0, currency: 'EUR', dueAt: new Date(1_700_000_000_000), hostedUrl: null, attempt: null });
    expect(inv('invoice.updated', { status: 'void', created: 1_600_000_000 })).toMatchObject({ status: 'void', dueAt: new Date(1_600_000_000_000), paidAt: null });
    expect(inv('invoice.marked_uncollectible', { status: 'uncollectible' })).toMatchObject({ status: 'void', dueAt: null });
    expect(inv('invoice.finalization_failed', { status: 'draft', last_finalization_error: { code: 'tax_id_invalid' } })).toMatchObject({ status: 'open', failureReason: 'tax_id_invalid' });
    expect(n('customer.subscription.updated', { id: 'sub_1', status: 'incomplete_expired' })[0]).toEqual({ kind: 'subscription', providerSubscriptionRef: 'sub_1', status: 'canceled' });
    expect(n('customer.subscription.updated', { id: 'sub_1', status: 'paused' })[0]).toMatchObject({ status: 'active' });
  });
});

// ── Asaas ─────────────────────────────────────────────────────────────────────────
describe('Asaas adapter', () => {
  const gw = (s: ReturnType<typeof scripted>, cfg: ConstructorParameters<typeof AsaasGateway>[0] = SECRETS.asaas) => new AsaasGateway(cfg, s.fetch);
  const SANDBOX = 'https://api-sandbox.asaas.com/v3';

  it('needs credentials for the platform account and a key for each sub-account', async () => {
    const s = scripted();
    await expect(gw(s, null).getCharge(platform, 'pay_1')).rejects.toThrow('asaas is not configured');
    await expect(gw(s).getCharge({ kind: 'connected', accountRef: 'acc_1' }, 'pay_1')).rejects.toThrow('asaas sub-account without API key');
    expect(s.sent).toHaveLength(0);
    const prod = scripted({ body: { id: 'pay_1', status: 'RECEIVED', value: 10 } });
    await gw(prod, { ...SECRETS.asaas, environment: 'production' }).getCharge({ kind: 'connected', accountRef: 'acc_1', credentials: { apiKey: 'sub-key' } }, 'pay_1');
    expect(prod.sent[0]).toMatchObject({ url: 'https://api.asaas.com/v3/payments/pay_1', headers: { access_token: 'sub-key' } });
  });

  it('turns a 402 into a decline and other errors into provider errors', async () => {
    await expect(gw(scripted({ status: 402, body: { errors: [{ code: 'invalid_creditCard' }] } })).getCharge(platform, 'pay_1')).rejects.toMatchObject({ code: 'payment_failed' });
    await expect(gw(scripted({ status: 404, body: {} })).getCharge(platform, 'pay_1')).rejects.toMatchObject({ code: 'payment_provider_error', details: { provider: 'asaas', status: 404 } });
  });

  it('charges without the payer’s tax ID through a payment link (installments when allowed)', async () => {
    const s = scripted({ body: { id: 'lnk_1', url: 'https://asaas.com/c/1' } }, { body: { id: 'lnk_2' } }, { body: { id: 'lnk_3' } });
    expect(await gw(s).createCharge(charge({ methods: ['pix'] }))).toEqual({ providerChargeRef: 'lnk_1', providerCheckoutRef: 'lnk_1', status: 'pending', checkoutUrl: 'https://asaas.com/c/1' });
    expect(s.json(0)).toMatchObject({ billingType: 'PIX', chargeType: 'DETACHED', value: 100, externalReference: 'chg-1', notificationEnabled: false });
    expect(s.json(0).maxInstallmentCount).toBeUndefined();
    expect(await gw(s).createCharge(charge({ methods: ['card'], maxInstallments: 10 }))).toMatchObject({ checkoutUrl: null });
    expect(s.json(1)).toMatchObject({ billingType: 'CREDIT_CARD', chargeType: 'INSTALLMENT', maxInstallmentCount: 10 });
    await gw(s).createCharge(charge({ methods: ['debit'] }));
    expect(s.json(2).billingType).toBe('UNDEFINED');
    await expect(gw(s).createCharge(charge({ currency: 'EUR' }))).rejects.toThrow('asaas charges in BRL only');
  });

  it('charges a known customer by card in installments, with no Pix QR code or boleto', async () => {
    const s = scripted({ body: { id: 'pay_1', invoiceUrl: 'https://asaas.com/i/1' } });
    const r = await gw(s).createCharge(charge({ methods: ['card'], maxInstallments: 3, payer: { name: 'Ana', taxId: '12345678909', customerRef: 'cus_known', countryCode: 'BR' } }));
    expect(r).toEqual({ providerChargeRef: 'pay_1', status: 'pending', checkoutUrl: 'https://asaas.com/i/1', pix: null, boleto: null });
    expect(s.json(0)).toMatchObject({ customer: 'cus_known', billingType: 'CREDIT_CARD', installmentCount: 3, totalValue: 100 });
  });

  it('finds the customer by CPF before creating one, and reads the Pix code', async () => {
    const s = scripted(
      { body: { data: [{ id: 'cus_found' }] } },
      { body: { id: 'pay_2', bankSlipUrl: 'https://asaas.com/b/2' } },
      { body: { payload: '000201pix' } },
      { body: { data: [] } },
      { body: { id: 'cus_new' } },
      { body: { id: 'pay_3' } },
      { body: { encodedImage: 'x' } },
    );
    const payer = { name: 'Ana', taxId: '12345678909', email: 'ana@x.br', phone: '+351912345678', countryCode: 'BR' };
    const r = await gw(s).createCharge(charge({ methods: ['pix', 'boleto'], maxInstallments: 3, payer }));
    expect(r).toMatchObject({ pix: { copyPaste: '000201pix', qrImageUrl: null, expiresAt: null }, boleto: { url: 'https://asaas.com/b/2', barcode: null } });
    expect(s.sent[0]!.url).toBe(`${SANDBOX}/customers?cpfCnpj=12345678909&limit=1`);
    expect(s.json(1)).toMatchObject({ customer: 'cus_found', billingType: 'UNDEFINED' });
    expect(s.json(1).installmentCount).toBeUndefined();
    const r2 = await gw(s).createCharge(charge({ methods: ['pix'], payer }));
    expect(r2.pix).toBeNull();
    expect(s.json(4)).toEqual({ name: 'Ana', cpfCnpj: '12345678909', email: 'ana@x.br', externalReference: 'chg-1', notificationDisabled: true });
  });

  it('reads payment links through their first payment, or the link itself', async () => {
    const s = scripted(
      { body: { data: [{ id: 'pay_9', status: 'RECEIVED', value: 50, billingType: 'PIX', paymentDate: '2026-11-20' }] } },
      { body: { data: [] } },
      { body: { id: 'lnk_2', value: 80, deleted: true, externalReference: 'r2' } },
      { body: {} },
      { body: { id: 'lnk_3', value: 80, active: false } },
      { body: { data: [] } },
      { body: { id: 'lnk_4', value: 80, active: true } },
    );
    expect(await gw(s).getCharge(platform, 'lnk_1')).toMatchObject({ providerChargeRef: 'pay_9', status: 'paid', method: 'pix', amountCents: 5000, paidAt: new Date('2026-11-20T15:00:00Z') });
    expect(s.sent[0]!.url).toBe(`${SANDBOX}/payments?paymentLink=lnk_1&limit=1`);
    expect(await gw(s).getCharge(platform, 'lnk_2')).toEqual({ providerChargeRef: 'lnk_2', status: 'canceled', amountCents: 8000, refundedCents: 0, currency: 'BRL', reference: 'r2' });
    expect(await gw(s).getCharge(platform, 'lnk_3')).toMatchObject({ status: 'canceled', reference: null });
    expect(await gw(s).getCharge(platform, 'lnk_4')).toMatchObject({ status: 'pending' });
  });

  it('cancels payments and links at their own endpoints', async () => {
    const s = scripted({ body: {} }, { body: {} });
    await gw(s).cancelCharge(platform, 'pay_1');
    await gw(s).cancelCharge(platform, 'lnk_1');
    expect(s.sent.map((r) => `${r.method} ${r.url}`)).toEqual([`DELETE ${SANDBOX}/payments/pay_1`, `DELETE ${SANDBOX}/paymentLinks/lnk_1`]);
  });

  it('reports refunds from the last refund entry', async () => {
    const s = scripted(
      { body: { status: 'RECEIVED' } },
      { body: { status: 'RECEIVED', refunds: [{ id: 'r1', status: 'DONE' }, { id: 'r2', status: 'CANCELLED' }] } },
      { body: { status: 'RECEIVED', refunds: [{ id: 'r3', status: 'FAILED' }] } },
      { body: { status: 'REFUNDED', refunds: [{ status: 'PENDING' }] } },
      { body: { status: 'RECEIVED', refunds: [{ id: 'r5', status: 'PENDING' }] } },
    );
    const refund = () => gw(s).refund({ account: platform, providerChargeRef: 'pay_1', amountCents: 1_050, currency: 'BRL', reason: 'Desistência', idempotencyKey: 'rf' });
    expect(await refund()).toEqual({ providerRefundRef: 'pay_1:rf', status: 'pending' });
    expect(s.json(0)).toEqual({ value: 10.5, description: 'Desistência' });
    expect(await refund()).toEqual({ providerRefundRef: 'r2', status: 'canceled' });
    expect(await refund()).toEqual({ providerRefundRef: 'r3', status: 'failed' });
    expect(await refund()).toEqual({ providerRefundRef: 'pay_1:rf', status: 'succeeded' });
    expect(await refund()).toEqual({ providerRefundRef: 'r5', status: 'pending' });
  });

  it('subscribes customers without a tax ID and changes the yearly amount', async () => {
    const s = scripted({ body: { id: 'cus_1' } }, { body: { id: 'sub_1' } }, { body: {} });
    const r = await gw(s).createSubscription({
      account: platform,
      countryCode: 'BR',
      customer: { name: 'Clínica', countryCode: 'BR' },
      amountCents: 29_900,
      currency: 'BRL',
      interval: 'month',
      description: 'Solo',
      reference: 'sub-ref',
      idempotencyKey: 'k',
      methods: ['pix'],
      firstChargeAt: new Date('2026-12-01T12:00:00Z'),
      urls: URLS,
    });
    expect(r).toEqual({ providerSubscriptionRef: 'sub_1', providerCustomerRef: 'cus_1', checkoutUrl: null });
    expect(s.json(0)).toEqual({ name: 'Clínica', externalReference: 'sub-ref', notificationDisabled: true });
    expect(s.json(1)).toMatchObject({ cycle: 'MONTHLY', nextDueDate: '2026-12-01', billingType: 'UNDEFINED' });
    await gw(s).updateSubscriptionAmount(platform, 'sub_1', 299_000, 'BRL', 'year');
    expect(s.json(2)).toEqual({ value: 2990, cycle: 'YEARLY', updatePendingPayments: true });
  });

  it('opens sub-accounts for a person or company, with or without a pending document link', async () => {
    const s = scripted({ body: { id: 'acc_1', walletId: 'wal_1', apiKey: 'k1' } }, { body: { data: [{ status: 'APPROVED', onboardingUrl: 'https://x/1' }, { status: 'PENDING' }] } });
    const r = await gw(s).createConnectedAccount({
      countryCode: 'BR',
      business: {
        name: 'Dra. Ana',
        email: 'ana@x.br',
        taxId: '12345678909',
        taxIdType: 'br.cpf',
        phone: '+5511912345678',
        countryCode: 'BR',
        address: { line1: 'Rua das Flores, 120', line2: 'Sala 3', district: 'Centro', city: 'São Paulo', region: 'SP', postalCode: '01001-000', sortingCode: null },
      },
      urls: { returnUrl: 'r', refreshUrl: 'f' },
      idempotencyKey: 'i',
      reference: 'pa',
    });
    expect(r).toEqual({ accountRef: 'acc_1', walletRef: 'wal_1', credentials: { apiKey: 'k1' }, status: 'onboarding', onboardingUrl: null });
    expect(s.json(0)).toMatchObject({ name: 'Dra. Ana', mobilePhone: '11912345678', address: 'Rua das Flores, 120', addressNumber: '120', complement: 'Sala 3', province: 'Centro', postalCode: '01001000' });
    expect(s.json(0).companyType).toBeUndefined();
    expect(s.json(0).webhooks).toBeUndefined();
    expect(s.sent[1]!.headers.access_token).toBe('k1');
    const t = scripted({ body: { id: 'acc_2', apiKey: 'k2' } }, { body: { data: [{ status: 'NOT_SENT', onboardingUrl: 'https://asaas.com/onboarding/2' }] } });
    const r2 = await gw(t, { ...SECRETS.asaas, webhookUrl: 'https://api/hook' }).createConnectedAccount({
      countryCode: 'BR',
      business: { name: 'Clínica', legalName: 'Clínica LTDA', email: 'c@x.br', taxId: '11222333000181', taxIdType: 'br.cnpj', countryCode: 'BR', address: { line1: 'Avenida Sem Número', line2: null, district: null, city: null, region: null, postalCode: null, sortingCode: null } },
      urls: { returnUrl: 'r', refreshUrl: 'f' },
      idempotencyKey: 'i',
      reference: 'pa',
    });
    expect(r2).toMatchObject({ walletRef: null, onboardingUrl: 'https://asaas.com/onboarding/2' });
    expect(t.json(0)).toMatchObject({ name: 'Clínica LTDA', companyType: 'LIMITED', addressNumber: 'S/N', webhooks: [{ url: 'https://api/hook', authToken: SECRETS.asaas.webhookToken, sendType: 'SEQUENTIALLY' }] });
    await expect(gw(scripted({ body: {} })).onboardingLink({ kind: 'connected', accountRef: 'acc_1', credentials: { apiKey: 'k' } })).rejects.toThrow('no pending documents');
  });

  it('reads the sub-account status in every state', async () => {
    const read = (s: Record<string, unknown>) => gw(scripted({ body: s })).getConnectedAccount({ kind: 'connected', accountRef: 'acc_1', credentials: { apiKey: 'k' } });
    expect(await read({ general: 'APPROVED', commercialInfo: 'APPROVED', bankAccountInfo: 'APPROVED', documentation: 'APPROVED' })).toEqual({ status: 'active', chargesEnabled: true, payoutsEnabled: true, requirements: [] });
    expect(await read({ general: 'APPROVED', commercialInfo: 'APPROVED', bankAccountInfo: 'PENDING', documentation: 'APPROVED' })).toMatchObject({ status: 'active', payoutsEnabled: false, requirements: ['bankAccountInfo:pending'] });
    expect(await read({ general: 'REJECTED' })).toMatchObject({ status: 'rejected', chargesEnabled: false, requirements: ['commercialInfo:pending', 'bankAccountInfo:pending', 'documentation:pending', 'general:rejected'] });
    expect(await read({ general: 'AWAITING_APPROVAL' })).toMatchObject({ status: 'restricted' });
    expect(await read({})).toMatchObject({ status: 'onboarding' });
  });

  it('sends Pix payouts with each key type', async () => {
    const s = scripted({ body: { id: 'tra_1', status: 'DONE' } }, { body: { id: 'tra_2', status: 'BANK_PROCESSING', failReason: null } });
    expect(await gw(s).createPayout({ account: platform, destination: { kind: 'pix', key: 'f0e1d2c3-b4a5-4697-8879-6a5b4c3d2e1f', keyType: 'random' }, amountCents: 12_345, currency: 'BRL', description: 'Comissões', reference: 'po', idempotencyKey: 'i' })).toEqual({
      providerPayoutRef: 'tra_1',
      status: 'paid',
      failureReason: null,
    });
    expect(s.json(0)).toMatchObject({ value: 123.45, operationType: 'PIX', pixAddressKeyType: 'EVP', externalReference: 'po' });
    expect((await gw(s).createPayout({ account: platform, destination: { kind: 'pix', key: '+5511912345678', keyType: 'phone' }, amountCents: 1, currency: 'BRL', description: 'd', reference: 'r', idempotencyKey: 'i' })).status).toBe('processing');
    expect(s.json(1).pixAddressKeyType).toBe('PHONE');
  });

  it('verifies the access token, keeps the delivery id and the sub-account', () => {
    const g = gw(scripted());
    expect(() => g.verifyWebhook(Buffer.from('{}'), {})).toThrow(expect.objectContaining({ details: { provider: 'asaas', reason: 'token' } }) as Error);
    expect(() => g.verifyWebhook(Buffer.from('{}'), { 'asaas-access-token': 'wrong-token-1234' })).toThrow(AppError);
    expect(() => gw(scripted(), null).verifyWebhook(Buffer.from('{}'), { 'asaas-access-token': 'x' })).toThrow(AppError);
    expect(g.verifyWebhook(Buffer.from('{"id":"evt_1","event":"ACCOUNT_STATUS_UPDATED","accountStatus":{"id":"acc_1"}}'), { 'Asaas-Access-Token': SECRETS.asaas.webhookToken })).toMatchObject({ eventRef: 'evt_1', type: 'ACCOUNT_STATUS_UPDATED', accountRef: 'acc_1' });
  });

  it('normalizes deleted payments and refunds without amounts', () => {
    const g = gw(scripted());
    expect(g.normalizeEvent(ev('asaas', 'PAYMENT_UPDATED', { payment: { id: 'pay_1', value: 10, status: 'PENDING', deleted: true, paymentLink: 'lnk_1' } }))[0]).toMatchObject({ kind: 'charge', providerCheckoutRef: 'lnk_1', snapshot: { status: 'canceled', method: null, feeCents: null } });
    expect(g.normalizeEvent(ev('asaas', 'PAYMENT_PARTIALLY_REFUNDED', { payment: { id: 'pay_2', value: 10, status: 'RECEIVED' } }))).toEqual([
      expect.objectContaining({ kind: 'charge' }),
      { kind: 'refund', providerChargeRef: 'pay_2', providerRefundRef: null, status: 'succeeded', amountCents: null },
    ]);
    expect(g.normalizeEvent(ev('asaas', 'PAYMENT_RECEIVED', { payment: { id: 'pay_3', value: 10, status: 'RECEIVED', subscription: 'sub_1', confirmedDate: '2026-11-02' } }))[0]).toMatchObject({ kind: 'subscription_invoice', status: 'paid', paidAt: new Date('2026-11-02T15:00:00Z'), failureReason: null, hostedUrl: null, dueAt: null });
    expect(g.normalizeEvent(ev('asaas', 'PAYMENT_REPROVED_BY_RISK_ANALYSIS', { payment: { id: 'pay_4', value: 10, subscription: 'sub_1' } }))[0]).toMatchObject({ status: 'failed', failureReason: null });
  });
});

// ── Pagar.me ──────────────────────────────────────────────────────────────────────
describe('Pagar.me adapter', () => {
  const gw = (s: ReturnType<typeof scripted>, cfg: ConstructorParameters<typeof PagarmeGateway>[0] = SECRETS.pagarme) => new PagarmeGateway(cfg, s.fetch);
  const clinic = { kind: 'connected' as const, accountRef: 're_clinic' };

  it('refuses to call the API without credentials and maps declines', async () => {
    await expect(gw(scripted(), null).getCharge(platform, 'or_1')).rejects.toThrow('pagarme is not configured');
    await expect(gw(scripted({ status: 402, body: {} })).getCharge(platform, 'or_1')).rejects.toMatchObject({ code: 'payment_failed' });
    await expect(gw(scripted()).createCharge(charge({ account: { kind: 'connected' } }))).rejects.toThrow('pagarme charges go to a clinic recipient');
  });

  it('splits the platform fee to its recipient, with the payer’s company document and phone', async () => {
    const s = scripted({ body: { id: 'or_1', checkouts: [{ id: 'chk_1', payment_url: 'https://pagar.me/pay/1' }] } });
    const r = await gw(s).createCharge(
      charge({ account: clinic, methods: ['card', 'pix', 'boleto'], maxInstallments: 3, applicationFeeCents: 1_000, payer: { name: 'Clínica', email: 'c@x.br', taxId: '11222333000181', phone: '+5511912345678', countryCode: 'BR' } }),
    );
    expect(r).toEqual({ providerChargeRef: 'or_1', providerCheckoutRef: 'chk_1', status: 'pending', checkoutUrl: 'https://pagar.me/pay/1' });
    const body = s.json(0) as { customer: Record<string, unknown>; payments: { checkout: Record<string, unknown>; split: Record<string, unknown>[] }[] };
    expect(s.sent[0]!.headers).toMatchObject({ 'idempotency-key': 'idem-1', authorization: `Basic ${Buffer.from('sk_pagarme_fake:').toString('base64')}` });
    expect(body.customer).toEqual({ name: 'Clínica', email: 'c@x.br', document: '11222333000181', type: 'company', document_type: 'CNPJ', phones: { mobile_phone: { country_code: '55', area_code: '11', number: '912345678' } } });
    expect(body.payments[0]!.split).toEqual([
      expect.objectContaining({ amount: 9_000, recipient_id: 're_clinic', type: 'flat' }),
      expect.objectContaining({ amount: 1_000, recipient_id: 're_platform', type: 'flat' }),
    ]);
    expect(body.payments[0]!.checkout).toMatchObject({ accepted_payment_methods: ['credit_card', 'pix', 'boleto'], credit_card: { installments: [{ number: 1 }, { number: 2 }, { number: 3 }] } });
    expect(body.payments[0]!.checkout.pix).toBeDefined();
    expect(body.payments[0]!.checkout.boleto).toBeDefined();
  });

  it('pays the whole amount to the clinic without a platform recipient, and defaults the checkout to card', async () => {
    const s = scripted({ body: { id: 'or_2' } }, { body: { id: 'or_3' } }, { body: { id: 'or_4' } });
    expect(await gw(s, { secretKey: 'sk' }).createCharge(charge({ account: clinic, methods: ['debit'], applicationFeeCents: 500 }))).toEqual({ providerChargeRef: 'or_2', providerCheckoutRef: null, status: 'pending', checkoutUrl: null });
    const b = s.json(0) as { customer: Record<string, unknown>; payments: { checkout: Record<string, unknown>; split: Record<string, unknown>[] }[] };
    expect(b.payments[0]!.split).toEqual([expect.objectContaining({ amount: 100, type: 'percentage', recipient_id: 're_clinic' })]);
    expect(b.payments[0]!.checkout.accepted_payment_methods).toEqual(['credit_card']);
    expect(b.payments[0]!.checkout.credit_card).toBeUndefined();
    expect(b.customer).toEqual({ name: 'Toxina botulínica', type: 'individual' });
    await gw(s).createCharge(charge({ account: clinic, methods: ['pix'], payer: { name: 'Ana', taxId: '12345678909', phone: '123', countryCode: 'BR' } }));
    const c = s.json(1) as { customer: Record<string, unknown>; payments: { checkout: Record<string, unknown> }[] };
    expect(c.customer).toEqual({ name: 'Ana', document: '12345678909', type: 'individual', document_type: 'CPF' });
    expect(c.payments[0]!.checkout).toMatchObject({ accepted_payment_methods: ['pix'] });
    expect(c.payments[0]!.checkout.boleto).toBeUndefined();
    await gw(s).createCharge(charge({ account: clinic, methods: ['boleto'] }));
    expect((s.json(2) as { payments: { checkout: Record<string, unknown> }[] }).payments[0]!.checkout.pix).toBeUndefined();
  });

  it('cancels only what is still pending', async () => {
    const s = scripted({ body: { id: 'or_1', status: 'paid', charges: [{ id: 'ch_1', status: 'paid' }] } }, { body: { id: 'or_2', status: 'pending' } }, { body: {} });
    await gw(s).cancelCharge(platform, 'or_1');
    expect(s.sent).toHaveLength(1);
    await gw(s).cancelCharge(platform, 'or_2');
    expect(s.sent.map((r) => `${r.method} ${r.url}`).slice(1)).toEqual(['GET https://api.pagar.me/core/v5/orders/or_2', 'PATCH https://api.pagar.me/core/v5/orders/or_2/closed']);
  });

  it('refunds the paid charge of an order, in each answer the API gives', async () => {
    const order = { body: { id: 'or_1', charges: [{ id: 'ch_failed', status: 'failed' }, { id: 'ch_1', status: 'overpaid' }] } };
    const s = scripted(
      order,
      { body: { status: 'canceled', last_transaction: { id: 'tran_1' } } },
      order,
      { body: { status: 'paid', last_transaction: { status: 'refunded' } } },
      order,
      { body: { status: 'paid', last_transaction: { status: 'pending_refund' } } },
      { body: { id: 'or_2', charges: [{ id: 'ch_2', status: 'pending' }] } },
      { body: { id: 'or_3' } },
    );
    const refund = (ref = 'or_1') => gw(s).refund({ account: platform, providerChargeRef: ref, amountCents: 300, currency: 'BRL', reason: 'r', idempotencyKey: 'rf' });
    expect(await refund()).toEqual({ providerRefundRef: 'tran_1', status: 'succeeded' });
    expect(s.sent[1]).toMatchObject({ method: 'DELETE', url: 'https://api.pagar.me/core/v5/charges/ch_1', headers: { 'idempotency-key': 'rf' } });
    expect(s.json(1)).toEqual({ amount: 300 });
    expect(await refund()).toEqual({ providerRefundRef: 'ch_1:rf', status: 'succeeded' });
    expect(await refund()).toEqual({ providerRefundRef: 'ch_1:rf', status: 'pending' });
    await expect(refund('or_2')).rejects.toThrow('pagarme order has no paid charge');
    await expect(refund('or_3')).rejects.toThrow('pagarme order has no paid charge');
  });

  it('opens recipients with bank and representative data, even when the KYC link fails', async () => {
    const extra = {
      bankAccount: { holderName: 'Clínica LTDA', holderDocument: '11222333000181', bank: '341', branchNumber: '1234', accountNumber: '12345', accountCheckDigit: '6', type: 'checking' as const },
      representative: { name: 'Ana', document: '12345678909', email: 'ana@x.br', birthdate: '1985-04-02', monthlyIncome: 20_000, occupation: 'Dentista', phone: 'not-a-phone' },
      annualRevenue: 1_000_000,
    };
    const base = { countryCode: 'BR', urls: { returnUrl: 'r', refreshUrl: 'f' }, idempotencyKey: 'i', reference: 'pa' };
    await expect(gw(scripted()).createConnectedAccount({ ...base, business: { name: 'Clínica', countryCode: 'BR' } })).rejects.toThrow('pagarme recipients need bank account and representative data');
    const s = scripted({ body: { id: 're_1' } }, { status: 500, body: {} });
    expect(await gw(s).createConnectedAccount({ ...base, extra, business: { name: 'Clínica', taxId: '11222333000181', email: 'c@x.br', countryCode: 'BR' } })).toEqual({ accountRef: 're_1', status: 'onboarding', onboardingUrl: null });
    const b = s.json(0) as { register_information: Record<string, unknown> & { managing_partners: Record<string, unknown>[]; main_address: Record<string, unknown> }; default_bank_account: Record<string, unknown> };
    expect(b.register_information).toMatchObject({ company_name: 'Clínica', phone_numbers: [] });
    expect(b.register_information.main_address).toEqual({ street: '', complementary: 'N/A', street_number: 'S/N', neighborhood: '', city: '', state: '', zip_code: '', reference_point: 'N/A' });
    expect(b.register_information.managing_partners[0]).toMatchObject({ phone_numbers: [], self_declared_legal_representative: true });
    expect(b.default_bank_account.branch_check_digit).toBeUndefined();
    const t = scripted({ body: { id: 're_2' } }, { body: { url: 'https://pagar.me/kyc/2' } });
    const withPhones = { ...extra, representative: { ...extra.representative, phone: '+5521987654321' }, bankAccount: { ...extra.bankAccount, branchCheckDigit: '0' } };
    expect(
      await gw(t).createConnectedAccount({
        ...base,
        extra: withPhones,
        business: { name: 'Clínica', legalName: 'Clínica LTDA', phone: '+5511912345678', countryCode: 'BR', address: { line1: 'Rua A, 45', line2: 'Sala 2', district: 'Centro', city: 'Rio', region: 'RJ', postalCode: '20000-000', sortingCode: null } },
      }),
    ).toMatchObject({ onboardingUrl: 'https://pagar.me/kyc/2' });
    const c = t.json(0) as { register_information: Record<string, unknown> & { managing_partners: Record<string, unknown>[] }; default_bank_account: Record<string, unknown> };
    expect(c.register_information).toMatchObject({ company_name: 'Clínica LTDA', phone_numbers: [{ ddd: '11', number: '912345678', type: 'mobile' }], main_address: { street: 'Rua A, 45', street_number: '45', zip_code: '20000000', state: 'RJ' } });
    expect(c.register_information.managing_partners[0]!.phone_numbers).toEqual([{ ddd: '21', number: '987654321', type: 'mobile' }]);
    expect(c.default_bank_account.branch_check_digit).toBe('0');
  });

  it('reads recipients in every state', async () => {
    const read = (r: Record<string, unknown>) => gw(scripted({ body: r })).getConnectedAccount(clinic);
    expect(await read({ status: 'active', kyc_details: { status: 'approved' } })).toEqual({ status: 'active', chargesEnabled: true, payoutsEnabled: true, requirements: [] });
    expect(await read({ status: 'refused' })).toMatchObject({ status: 'rejected', requirements: ['recipient:refused', 'kyc:pending'] });
    expect(await read({ status: 'registration', kyc_details: { status: 'denied' } })).toMatchObject({ status: 'rejected' });
    for (const s of ['suspended', 'blocked', 'inactive']) expect(await read({ status: s })).toMatchObject({ status: 'restricted', chargesEnabled: false });
    expect(await read({ status: 'registration' })).toMatchObject({ status: 'onboarding' });
  });

  it('verifies X-Hub-Signature with the webhook secret or the secret key', () => {
    const body = '{"id":"hook_1","type":"order.paid","data":{"id":"or_1","code":"c1"}}';
    expect(gw(scripted()).verifyWebhook(Buffer.from(body), { 'X-Hub-Signature': ` ${pagarmeSignature(body)} ` })).toMatchObject({ eventRef: 'hook_1', type: 'order.paid', accountRef: null });
    const keyOnly = gw(scripted(), { secretKey: 'sk_key' });
    const sig = (b: string) => `sha1=${createHmac('sha1', 'sk_key').update(b).digest('hex')}`;
    expect(keyOnly.verifyWebhook(Buffer.from(body), { 'x-hub-signature': sig(body) }).type).toBe('order.paid');
    expect(() => keyOnly.verifyWebhook(Buffer.from(body), { 'x-hub-signature': pagarmeSignature(body) })).toThrow(expect.objectContaining({ details: { provider: 'pagarme', reason: 'signature' } }) as Error);
    expect(() => keyOnly.verifyWebhook(Buffer.from('not json'), { 'x-hub-signature': sig('not json') })).toThrow(expect.objectContaining({ details: { provider: 'pagarme', reason: 'body' } }) as Error);
    expect(() => keyOnly.verifyWebhook(Buffer.from('{"id":"x"}'), { 'x-hub-signature': sig('{"id":"x"}') })).toThrow(expect.objectContaining({ details: { provider: 'pagarme', reason: 'body' } }) as Error);
    expect(keyOnly.verifyWebhook(Buffer.from('{"type":"order.created"}'), { 'x-hub-signature': sig('{"type":"order.created"}') }).eventRef).toMatch(/^[0-9a-f]{64}$/);
    expect(() => gw(scripted(), null).verifyWebhook(Buffer.from(body), { 'x-hub-signature': 'sha1=x' })).toThrow(AppError);
    const g = gw(scripted());
    expect(g.normalizeEvent(ev('pagarme', 'order.paid', { data: { id: 'or_1', code: 'c1' } }))).toEqual([{ kind: 'charge', providerChargeRef: 'or_1', reference: 'c1', snapshot: null }]);
    expect(g.normalizeEvent(ev('pagarme', 'charge.refunded', { data: { id: 'ch', order: { id: 'or_1' }, last_transaction: { id: 'tran_9' } } }))[1]).toEqual({ kind: 'refund', providerChargeRef: 'or_1', providerRefundRef: 'tran_9', status: 'succeeded', amountCents: null });
    expect(g.normalizeEvent(ev('pagarme', 'order.paid', { data: {} }))[0]!.kind).toBe('ignored');
  });

  it('reads orders whatever their charges look like', async () => {
    const read = (o: Record<string, unknown>) => gw(scripted({ body: { id: 'or_x', ...o } })).getCharge(platform, 'or_x');
    expect(await read({ status: 'paid', currency: 'brl' })).toMatchObject({ status: 'paid', amountCents: 0, currency: 'BRL', method: null, paidAt: null, reference: null });
    expect(await read({ status: 'paid', charges: [{ id: 'c1', status: 'failed', amount: 300 }] })).toMatchObject({ status: 'failed', amountCents: 300 });
    expect(await read({ charges: [{ id: 'c1', status: 'paid', amount: 400, paid_at: '2026-11-20T10:00:00Z', payment_method: 'pix' }] })).toMatchObject({ status: 'paid', amountCents: 400, currency: 'BRL', method: 'pix', paidAt: new Date('2026-11-20T10:00:00Z') });
    expect(await read({ status: 'canceled', charges: [{ id: 'c1', status: 'waiting' }] })).toMatchObject({ status: 'canceled' });
    expect(await read({ status: 'failed', charges: [{ id: 'c1', status: 'waiting' }] })).toMatchObject({ status: 'failed' });
  });
});

// ── Mercado Pago ──────────────────────────────────────────────────────────────────
describe('Mercado Pago adapter', () => {
  const gw = (s: ReturnType<typeof scripted>, cfg: ConstructorParameters<typeof MercadoPagoGateway>[0] = SECRETS.mercadopago) => new MercadoPagoGateway(cfg, s.fetch);
  const seller = { kind: 'connected' as const, accountRef: '987', credentials: { accessToken: 'APP_USR-seller', refreshToken: 'TG-1' } };

  it('needs the platform application for OAuth', async () => {
    const off = gw(scripted(), null);
    expect(() => off.authorizeUrl({ countryCode: 'BR', state: 's', redirectUri: 'r' })).toThrow('mercadopago is not configured');
    await expect(off.exchangeAuthorizationCode({ code: 'c', redirectUri: 'r' })).rejects.toThrow('mercadopago is not configured');
    await expect(off.refreshCredentials(seller)).rejects.toThrow('mercadopago is not configured');
    expect(gw(scripted()).authorizeUrl({ countryCode: 'MX', state: 'st', redirectUri: 'https://app/cb' })).toBe('https://auth.mercadopago.com.mx/authorization?client_id=mp-client&response_type=code&platform_id=mp&state=st&redirect_uri=https%3A%2F%2Fapp%2Fcb');
  });

  it('exchanges and refreshes tokens, with or without an expiry', async () => {
    const s = scripted({ body: { access_token: 'A', refresh_token: 'R', public_key: 'P', user_id: 42, expires_in: 100 } }, { body: { access_token: 'B', user_id: 42 } });
    const before = Date.now();
    const r = await gw(s).exchangeAuthorizationCode({ code: 'code-1', redirectUri: 'https://app/cb' });
    expect(r).toMatchObject({ accountRef: '42', credentials: { accessToken: 'A', refreshToken: 'R', publicKey: 'P' }, status: 'active' });
    expect(r.credentialsExpiresAt!.getTime()).toBeGreaterThanOrEqual(before + 100_000);
    expect(s.json(0)).toEqual({ client_id: 'mp-client', client_secret: 'mp-secret', grant_type: 'authorization_code', code: 'code-1', redirect_uri: 'https://app/cb' });
    expect(s.sent[0]!.headers.authorization).toBeUndefined();
    expect(await gw(s).refreshCredentials(seller)).toMatchObject({ credentials: { accessToken: 'B', refreshToken: '', publicKey: '' }, credentialsExpiresAt: null });
    expect(s.json(1)).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'TG-1' });
  });

  it('reads the seller status', async () => {
    expect(await gw(scripted({ body: { status: { site_status: 'deactive' } } })).getConnectedAccount(seller)).toEqual({ status: 'restricted', chargesEnabled: false, payoutsEnabled: false, requirements: ['seller:inactive'] });
    expect(await gw(scripted({ body: {} })).getConnectedAccount(seller)).toMatchObject({ status: 'active', requirements: [] });
  });

  it('builds Checkout Pro preferences excluding what is not offered, with the marketplace fee', async () => {
    const s = scripted({ body: { id: 'pref-1', init_point: 'https://mp/pay/1' } }, { body: { id: 'pref-2' } }, { body: { id: 'pref-3' } });
    expect(await gw(s).createCharge(charge({ account: seller, methods: ['debit'], applicationFeeCents: 250, payer: { name: 'Ana', email: 'ana@x.br', countryCode: 'BR' } }))).toEqual({
      providerChargeRef: 'pref:pref-1:chg-1',
      providerCheckoutRef: 'pref-1',
      status: 'pending',
      checkoutUrl: 'https://mp/pay/1',
    });
    expect(s.sent[0]!.headers).toMatchObject({ authorization: 'Bearer APP_USR-seller', 'x-idempotency-key': 'idem-1' });
    expect(s.json(0)).toMatchObject({
      marketplace_fee: 2.5,
      payer: { email: 'ana@x.br', name: 'Ana' },
      payment_methods: { installments: 1, excluded_payment_types: [{ id: 'credit_card' }, { id: 'ticket' }, { id: 'bank_transfer' }] },
    });
    await gw(s).createCharge(charge({ account: seller, methods: ['card', 'boleto', 'pix'], maxInstallments: 6 }));
    expect(s.json(1)).toMatchObject({ payment_methods: { installments: 6, excluded_payment_types: [{ id: 'debit_card' }] } });
    expect(s.json(1).marketplace_fee).toBeUndefined();
    expect(s.json(1).payer).toBeUndefined();
    await gw(s).createCharge(charge({ account: seller, currency: 'MXN', countryCode: 'MX', methods: ['bank_transfer'] }));
    expect((s.json(2).payment_methods as { excluded_payment_types: { id: string }[] }).excluded_payment_types.map((x) => x.id)).toEqual(['credit_card', 'ticket', 'debit_card']);
    await expect(gw(scripted()).createCharge(charge({ account: platform }))).rejects.toThrow(/seller/);
  });

  it('reads preferences through their latest payment and refunds in each state', async () => {
    const s = scripted(
      { body: { results: [{ id: 77, status: 'approved', transaction_amount: 100, transaction_amount_refunded: 30, currency_id: 'BRL', payment_type_id: 'credit_card', installments: 3, date_approved: '2026-11-20T10:00:00Z', external_reference: 'chg-1' }] } },
      { body: { id: 1, status: 'approved' } },
      { body: { id: 2, status: 'rejected' } },
      { body: { id: 3, status: 'in_process' } },
    );
    expect(await gw(s).getCharge(seller, 'pref:pref-1:chg-1')).toEqual({
      providerChargeRef: '77',
      status: 'partially_refunded',
      amountCents: 10_000,
      refundedCents: 3_000,
      currency: 'BRL',
      paidAt: new Date('2026-11-20T10:00:00Z'),
      method: 'card',
      installments: 3,
      feeCents: null,
      reference: 'chg-1',
    });
    expect(s.sent[0]!.url).toBe('https://api.mercadopago.com/v1/payments/search?external_reference=chg-1&sort=date_created&criteria=desc&limit=1');
    const refund = () => gw(s).refund({ account: seller, providerChargeRef: '77', amountCents: 1_000, currency: 'BRL', reason: 'r', idempotencyKey: 'rf' });
    expect(await refund()).toEqual({ providerRefundRef: '1', status: 'succeeded' });
    expect(s.json(1)).toEqual({ amount: 10 });
    expect(s.sent[1]!.headers['x-idempotency-key']).toBe('rf');
    expect(await refund()).toEqual({ providerRefundRef: '2', status: 'failed' });
    expect(await refund()).toEqual({ providerRefundRef: '3', status: 'pending' });
  });

  it('maps mediation and authorization states', async () => {
    const read = (p: Record<string, unknown>) => gw(scripted({ body: { id: 5, transaction_amount: 1, ...p } })).getCharge(seller, '5');
    expect(await read({ status: 'in_mediation' })).toMatchObject({ status: 'disputed', currency: 'BRL' });
    expect(await read({ status: 'authorized', currency_id: 'ARS' })).toMatchObject({ status: 'processing', currency: 'ARS', amountCents: 100 });
    expect(await read({ status: 'approved', payment_type_id: 'account_money' })).toMatchObject({ status: 'paid', method: null });
  });

  it('verifies x-signature: millisecond timestamps, ids as given, topic events and missing ids', () => {
    const g = gw(scripted());
    const now = new Date();
    const ms = String(now.getTime());
    const body = JSON.stringify({ topic: 'payment', data: { id: 'abc-123' } });
    const sig = (id: string, ts: string) => `ts=${ts},v1=${createHmac('sha256', SECRETS.mercadopago.webhookSecret).update(`id:${id};request-id:;ts:${ts};`).digest('hex')}`;
    expect(g.verifyWebhook(Buffer.from(body), { 'x-signature': sig('abc-123', ms) }, now)).toEqual({ provider: 'mercadopago', eventRef: `payment:abc-123:${ms}`, type: 'payment', accountRef: null, payload: JSON.parse(body) as unknown });
    const odd = JSON.stringify({ action: 'payment.updated', user_id: 987, data: { id: 'ABC' } });
    const ts = String(Math.floor(now.getTime() / 1000));
    expect(g.verifyWebhook(Buffer.from(odd), { 'x-signature': mercadoPagoSignature('ABC', 'req-1', undefined, Number(ts)), 'x-request-id': 'req-1' }, now)).toMatchObject({ type: 'payment.updated', accountRef: '987', eventRef: `unknown:ABC:${ts}` });
    expect(() => g.verifyWebhook(Buffer.from(odd), { 'x-signature': `ts=${ts},v1=${'0'.repeat(64)}`, 'x-request-id': 'req-1' }, now)).toThrow(expect.objectContaining({ details: { provider: 'mercadopago', reason: 'signature' } }) as Error);
    expect(() => g.verifyWebhook(Buffer.from(odd), { 'x-signature': 'ts=abc,v1=1' }, now)).toThrow(expect.objectContaining({ details: { provider: 'mercadopago', reason: 'timestamp' } }) as Error);
    expect(() => g.verifyWebhook(Buffer.from('{"data":{}}'), { 'x-signature': `ts=${ts},v1=1` }, now)).toThrow(expect.objectContaining({ details: { provider: 'mercadopago', reason: 'signature' } }) as Error);
    expect(() => g.verifyWebhook(Buffer.from(odd), {}, now)).toThrow(expect.objectContaining({ details: { provider: 'mercadopago', reason: 'missing_signature' } }) as Error);
    expect(() => gw(scripted(), null).verifyWebhook(Buffer.from(odd), { 'x-signature': 'ts=1,v1=1' }, now)).toThrow(AppError);
    expect(g.normalizeEvent(ev('mercadopago', 'payment.updated', { action: 'payment.updated', data: { id: 'x' } }))).toEqual([{ kind: 'ignored', reason: 'payment.updated' }]);
    expect(g.normalizeEvent(ev('mercadopago', 'payment', { type: 'payment', data: {} }))[0]!.kind).toBe('ignored');
    expect(g.normalizeEvent(ev('mercadopago', 'payment', { type: 'payment', data: { id: 99 } }))).toEqual([{ kind: 'charge', providerChargeRef: '99', reference: null, snapshot: null }]);
    expect(g.normalizeEvent(ev('mercadopago', 'mp-connect', { type: 'mp-connect' }))[0]!.kind).toBe('ignored');
  });
});
