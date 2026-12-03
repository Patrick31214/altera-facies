import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApi, type TestApi } from './setup';

/** Build 4 — the payment webhook endpoint: raw body, signature verification, inbox dedupe. */
let api: TestApi;
const SECRET = 'whsec_api_test';

beforeAll(async () => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_api';
  process.env.STRIPE_WEBHOOK_SECRET = SECRET;
  api = await createTestApi('payments');
});
afterAll(async () => {
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_WEBHOOK_SECRET;
  await api.close();
});

const sign = (body: string, secret = SECRET) => {
  const t = Math.floor(Date.now() / 1000);
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
};

describe('POST /v1/webhooks/payments/:provider', () => {
  it('verifies the signature over the exact bytes, stores the event once and answers 200', async () => {
    // Spacing that a JSON re-serialization would change: the signature must still match.
    const body = '{ "id": "evt_api_1", "type": "customer.created",  "data": { "object": { "id": "cus_1" } } }';
    const ok = await api.app.inject({ method: 'POST', url: '/v1/webhooks/payments/stripe', payload: body, headers: { 'content-type': 'application/json', 'stripe-signature': sign(body) } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ received: true, duplicate: false });
    const again = await api.app.inject({ method: 'POST', url: '/v1/webhooks/payments/stripe', payload: body, headers: { 'content-type': 'application/json', 'stripe-signature': sign(body) } });
    expect(again.json()).toEqual({ received: true, duplicate: true });
  });

  it('refuses forged deliveries, unknown providers and providers without credentials', async () => {
    const body = '{"id":"evt_api_2","type":"customer.created","data":{"object":{}}}';
    const forged = await api.app.inject({ method: 'POST', url: '/v1/webhooks/payments/stripe', payload: body, headers: { 'content-type': 'application/json', 'stripe-signature': sign(body, 'whsec_other') } });
    expect(forged.statusCode).toBe(401);
    expect(forged.json().error.code).toBe('webhook_invalid');
    const unknown = await api.app.inject({ method: 'POST', url: '/v1/webhooks/payments/paypal', payload: body, headers: { 'content-type': 'application/json' } });
    expect(unknown.statusCode).toBe(404);
    const off = await api.app.inject({ method: 'POST', url: '/v1/webhooks/payments/asaas', payload: body, headers: { 'content-type': 'application/json' } });
    expect(off.statusCode).toBe(409);
    expect(off.json().error.code).toBe('payment_provider_not_connected');
  });

  it('serves the public payment page route and reports providers to the Founder console', async () => {
    const missing = await api.app.inject({ method: 'GET', url: `/v1/public/pay/${'a'.repeat(24)}` });
    expect(missing.statusCode).toBe(404);
    const countries = await api.app.inject({ method: 'GET', url: '/v1/public/countries?locale=en' });
    expect(countries.statusCode).toBe(200);
    expect(countries.json<{ items: { code: string; available: boolean }[] }>().items.find((c) => c.code === 'BR')?.available).toBe(true);
  });
});
