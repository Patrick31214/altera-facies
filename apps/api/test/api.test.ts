import { bootstrapFounder, createUser, currentTotp } from '@af/core';
import { withContext } from '@af/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Browser, ORIGIN, browserSignIn, createTestApi, type TestApi } from './setup';

const PASSWORD = 'correct horse battery staple 42';
let api: TestApi;
let founder: Browser;

beforeAll(async () => {
  api = await createTestApi('api');
  await bootstrapFounder(api.runtime.services, { email: 'founder@example.com', displayName: 'Founder', password: PASSWORD });
  founder = new Browser(api);
  await browserSignIn(founder, 'founder@example.com', PASSWORD);
});
afterAll(() => api.close());

describe('operational endpoints', () => {
  it('health, readiness, OpenAPI and protected metrics', async () => {
    expect((await api.app.inject('/health')).json()).toEqual({ status: 'ok', version: 'test' });
    const ready = await api.app.inject('/ready');
    expect(ready.statusCode).toBe(200);
    expect(ready.json()).toEqual({ status: 'ready', checks: { database: 'ok', valkey: 'ok' } });
    const doc = (await api.app.inject('/v1/openapi.json')).json<{ openapi: string; paths: Record<string, unknown> }>();
    expect(doc.openapi).toBe('3.1.0');
    expect(Object.keys(doc.paths)).toContain('/founder/plans');
    expect((await api.app.inject('/metrics')).statusCode).toBe(404);
    const m = await api.app.inject({ url: '/metrics', headers: { authorization: 'Bearer metrics-secret' } });
    expect(m.body).toContain('af_api_request_duration_seconds');
  });

  it('uses the contract error format, with request ids, security headers and localized messages', async () => {
    const r = await api.app.inject({ url: '/v1/nope', headers: { 'x-request-id': 'req-abcdef-123456' } });
    expect(r.statusCode).toBe(404);
    expect(r.json()).toEqual({ error: { code: 'not_found', message: 'Não encontrado.', details: { route: 'GET /v1/nope' }, requestId: 'req-abcdef-123456' } });
    expect(r.headers['x-request-id']).toBe('req-abcdef-123456');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['content-security-policy']).toContain("default-src 'none'");
    const en = await api.app.inject({ url: '/v1/account/profile', headers: { 'accept-language': 'en-US' } });
    expect(en.statusCode).toBe(401);
    expect(en.json().error).toMatchObject({ code: 'unauthenticated', message: 'Sign in to continue.' });
    const bad = await api.app.inject({ method: 'POST', url: '/v1/auth/sign-in', payload: { email: 1 }, headers: { origin: ORIGIN } });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().error.details.fields).toHaveProperty('email');
    const malformed = await api.app.inject({ method: 'POST', url: '/v1/auth/sign-in', payload: '{oops', headers: { 'content-type': 'application/json', origin: ORIGIN } });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json().error.code).toBe('bad_request');
  });
});

describe('web sessions', () => {
  it('sets httpOnly session and readable CSRF cookies; mutations need the CSRF header', async () => {
    const s = await founder.req('GET', '/v1/auth/session');
    expect(s.statusCode).toBe(200);
    expect(s.json()).toMatchObject({ state: 'active', user: { isFounder: true } });
    // No CSRF header → refused.
    const noCsrf = await api.app.inject({
      method: 'PATCH',
      url: '/v1/account/profile',
      payload: { displayName: 'Patrick' },
      headers: { cookie: [...founder.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; '), origin: ORIGIN },
    });
    expect(noCsrf.statusCode).toBe(403);
    expect(noCsrf.json().error.code).toBe('csrf_invalid');
    // Another site → refused.
    const foreign = await founder.req('PATCH', '/v1/account/profile', { displayName: 'Patrick' }, { origin: 'https://evil.example' });
    expect(foreign.json().error.code).toBe('csrf_invalid');
    const ok = await founder.req('PATCH', '/v1/account/profile', { displayName: 'Patrick' });
    expect(ok.statusCode).toBe(200);
  });

  it('a new browser gets a device cookie and pending sessions cannot reach the app', async () => {
    await withContext(api.runtime.services.db, { scope: 'system' }, (tx) => createUser(tx, api.runtime.services.crypto, { email: 'new@x.com', displayName: 'New Person', password: PASSWORD }));
    const b = new Browser(api);
    const r = await b.req('POST', '/v1/auth/sign-in', { email: 'new@x.com', password: PASSWORD });
    expect(r.json()).toMatchObject({ state: 'mfa_setup_required' });
    expect(b.cookies.has('af_device')).toBe(true);
    expect(b.cookies.has('af_session')).toBe(true);
    const blocked = await b.req('GET', '/v1/account/profile');
    expect(blocked.json().error.code).toBe('mfa_setup_required');
    const out = await b.req('POST', '/v1/auth/sign-out', {});
    expect(out.statusCode).toBe(200);
    expect(b.cookies.has('af_session')).toBe(false);
  });
});

describe('authorization, tenants and idempotency', () => {
  it('permission denied and invalid tenant headers use stable codes', async () => {
    await withContext(api.runtime.services.db, { scope: 'system' }, (tx) => createUser(tx, api.runtime.services.crypto, { email: 'staff@x.com', displayName: 'Staff Person', password: PASSWORD }));
    const staff = new Browser(api);
    await browserSignIn(staff, 'staff@x.com', PASSWORD);
    const denied = await staff.req('GET', '/v1/founder/plans');
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error.code).toBe('permission_denied');
    const org = await founder.req('POST', '/v1/founder/organizations', { name: 'Clínica Aurora', clinics: [{ name: 'Centro' }], owner: { email: 'o@aurora.com', displayName: 'Owner' } });
    expect(org.statusCode).toBe(201);
    const orgId = org.json<{ organizationId: string }>().organizationId;
    const tenant = await staff.req('GET', '/v1/team/members', undefined, { 'x-org-id': orgId });
    expect(tenant.statusCode).toBe(403);
    expect(tenant.json().error.code).toBe('tenant_invalid');
    const asFounder = await founder.req('GET', '/v1/team/members', undefined, { 'x-org-id': orgId });
    expect(asFounder.statusCode).toBe(200);
  });

  it('replays mutations with the same Idempotency-Key and refuses a reused key', async () => {
    const body = { code: 'idem-plan', name: 'Idem', priceMonthlyCents: 100, priceAnnualCents: 1000 };
    const a = await founder.req('POST', '/v1/founder/plans', body, { 'idempotency-key': 'key-1' });
    expect(a.statusCode).toBe(201);
    const b = await founder.req('POST', '/v1/founder/plans', body, { 'idempotency-key': 'key-1' });
    expect(b.statusCode).toBe(201);
    expect(b.headers['idempotent-replayed']).toBe('true');
    expect(b.json().id).toBe(a.json().id);
    const c = await founder.req('POST', '/v1/founder/plans', { ...body, name: 'Other' }, { 'idempotency-key': 'key-1' });
    expect(c.statusCode).toBe(409);
    expect(c.json().error.code).toBe('idempotency_key_reused');
    // Without a key, a duplicate is refused by the unique code.
    const d = await founder.req('POST', '/v1/founder/plans', body);
    expect(d.json().error.code).toBe('already_exists');
  });
});

describe('mobile bearer tokens', () => {
  it('binds tokens to the device id', async () => {
    const device = crypto.randomUUID();
    await withContext(api.runtime.services.db, { scope: 'system' }, (tx) => createUser(tx, api.runtime.services.crypto, { email: 'mob@x.com', displayName: 'Mobile Person', password: PASSWORD }));
    const web = new Browser(api);
    const secret = await browserSignIn(web, 'mob@x.com', PASSWORD);
    const r = await api.app.inject({ method: 'POST', url: '/v1/auth/sign-in', payload: { email: 'mob@x.com', password: PASSWORD, client: 'mobile' }, headers: { 'x-device-id': device } });
    const pending = r.json<{ accessToken: string }>();
    expect(r.cookies).toHaveLength(0);
    await new Promise((res) => setTimeout(res, 30_000 - (Date.now() % 30_000) + 50));
    const done = await api.app.inject({ method: 'POST', url: '/v1/auth/mfa/verify', payload: { method: 'totp', code: currentTotp(secret) }, headers: { authorization: `Bearer ${pending.accessToken}`, 'x-device-id': device } });
    expect(done.statusCode).toBe(200);
    const tokens = done.json<{ accessToken: string; refreshToken: string }>();
    const ok = await api.app.inject({ url: '/v1/account/profile', headers: { authorization: `Bearer ${tokens.accessToken}`, 'x-device-id': device } });
    expect(ok.statusCode).toBe(200);
    const wrong = await api.app.inject({ url: '/v1/account/profile', headers: { authorization: `Bearer ${tokens.accessToken}`, 'x-device-id': crypto.randomUUID() } });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json().error.code).toBe('device_mismatch');
    const refreshed = await api.app.inject({ method: 'POST', url: '/v1/auth/token/refresh', payload: { refreshToken: tokens.refreshToken }, headers: { 'x-device-id': device } });
    expect(refreshed.statusCode).toBe(200);
  }, 70_000);
});

describe('rate limiting', () => {
  it('limits sign-in attempts per IP', async () => {
    const b = new Browser(api, '10.200.0.1');
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await b.req('POST', '/v1/auth/sign-in', { email: 'x@y.com', password: 'nope nope nope' })).statusCode;
    expect(last).toBe(429);
    const r = await b.req('POST', '/v1/auth/sign-in', { email: 'x@y.com', password: 'nope nope nope' });
    expect(r.json().error.code).toBe('rate_limited');
    expect(Number(r.headers['retry-after'])).toBeGreaterThan(0);
  });
});
