import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ORIGIN, SITE_ORIGIN, createTestApi, type TestApi } from './setup';

/** Build 4 — the public endpoints the pre-marketing site (apps/site) uses, exactly as contracted. */
let api: TestApi;

beforeAll(async () => {
  api = await createTestApi('growth');
});
afterAll(() => api.close());

const post = (url: string, payload: unknown, ip = '10.9.0.1') =>
  api.app.inject({ method: 'POST', url, payload: payload as Record<string, unknown>, remoteAddress: ip, headers: { origin: ORIGIN, 'content-type': 'application/json' } });

describe('public growth endpoints', () => {
  it('GET /v1/public/site returns the contracted shape', async () => {
    const r = await api.app.inject({ url: '/v1/public/site?country=BR&locale=pt-BR' });
    expect(r.statusCode).toBe(200);
    const body = r.json<Record<string, unknown> & { content: Record<string, unknown> }>();
    expect(Object.keys(body).sort()).toEqual(['available', 'content', 'country', 'locale', 'plans']);
    expect(Object.keys(body.content).sort()).toEqual(['audiences', 'countdown', 'features', 'founderOffer', 'hero', 'legal', 'referral', 'videos']);
    expect(body).toMatchObject({ country: 'BR', locale: 'pt-BR', available: true, content: { countdown: { launchAt: null, waitlistCount: 0 }, referral: { bonusPositions: 3 } } });
    expect((await api.app.inject({ url: '/v1/public/site?country=ZZ&locale=pt-BR' })).statusCode).toBe(422);
  });

  it('POST /v1/public/waitlist answers 202 { status: pending_confirmation } whatever happens', async () => {
    const entry = { email: 'ana@example.com', name: 'Ana Souza', countryCode: 'BR', locale: 'pt-BR', consent: { privacy: true, marketing: false, version: '2026-11' }, utm: { source: 'google' } };
    const a = await post('/v1/public/waitlist', entry);
    expect(a.statusCode).toBe(202);
    expect(a.json()).toEqual({ status: 'pending_confirmation' });
    const b = await post('/v1/public/waitlist', entry);
    expect(b.statusCode).toBe(202);
    expect(b.json()).toEqual({ status: 'pending_confirmation' });
    expect((await post('/v1/public/waitlist', { ...entry, website: 'x' })).json()).toEqual({ status: 'pending_confirmation' });
    const bad = await post('/v1/public/waitlist', { ...entry, email: 'nope' });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().error.details.fields).toHaveProperty('email');
  });

  it('confirm, status and unsubscribe refuse unknown tokens and codes', async () => {
    const c = await post('/v1/public/waitlist/confirm', { token: 'x'.repeat(43) });
    expect(c.statusCode).toBe(410);
    expect(c.json().error.code).toBe('token_invalid');
    expect((await api.app.inject({ url: '/v1/public/waitlist/status?code=ABCDEFGH' })).statusCode).toBe(404);
    expect((await post('/v1/public/waitlist/unsubscribe', { token: 'y'.repeat(43) })).statusCode).toBe(410);
  });

  it('POST /v1/public/analytics answers 204 with no body and caps the batch', async () => {
    const ok = await post('/v1/public/analytics', { events: [{ type: 'pageview', path: '/pt-br', country: 'BR', locale: 'pt-BR', sessionId: 'abcdefgh12' }] });
    expect(ok.statusCode).toBe(204);
    expect(ok.body).toBe('');
    const many = Array.from({ length: 21 }, () => ({ type: 'pageview', path: '/', sessionId: 'abcdefgh12' }));
    expect((await post('/v1/public/analytics', { events: many })).statusCode).toBe(422);
  });
});

describe('the public site posts from its own origin', () => {
  it('accepts the site origin on public routes only, and never another origin', async () => {
    const entry = { email: 'site@example.com', name: 'Bia Lima', countryCode: 'BR', locale: 'pt-BR', consent: { privacy: true, marketing: false, version: '2026-11' } };
    const ok = await api.app.inject({ method: 'POST', url: '/v1/public/waitlist', payload: entry, remoteAddress: '10.9.1.1', headers: { origin: SITE_ORIGIN, 'content-type': 'application/json' } });
    expect(ok.statusCode).toBe(202);
    const evil = await api.app.inject({ method: 'POST', url: '/v1/public/waitlist', payload: entry, remoteAddress: '10.9.1.2', headers: { origin: 'https://evil.example', 'content-type': 'application/json' } });
    expect(evil.statusCode).toBe(403);
    expect(evil.json().error.code).toBe('csrf_invalid');
    const signIn = await api.app.inject({ method: 'POST', url: '/v1/auth/sign-in', payload: { email: 'x@example.com', password: 'whatever whatever', client: 'web' }, remoteAddress: '10.9.1.3', headers: { origin: SITE_ORIGIN, 'content-type': 'application/json' } });
    expect(signIn.statusCode).toBe(403);
    expect(signIn.json().error.code).toBe('csrf_invalid');
  });
});
