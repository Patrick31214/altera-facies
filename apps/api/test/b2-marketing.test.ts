import { unsubscribeToken } from '@af/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApi, type TestApi } from './setup';

/**
 * RFC 8058 one-click unsubscribe over HTTP. The opt-out itself (the audited action behind it) is
 * covered in packages/core/test/marketing-campaigns.test.ts; here: the transport rules a mail
 * provider relies on.
 */
let api: TestApi;
beforeAll(async () => {
  api = await createTestApi('apimkt');
}, 120_000);
afterAll(() => api.close());

const url = (token: string) => `/v1/public/marketing/one-click/${token}`;
const form = { 'content-type': 'application/x-www-form-urlencoded' };

describe('one-click unsubscribe', () => {
  it('a GET never unsubscribes: it sends the person to the page that asks for a click', async () => {
    const token = 'a'.repeat(43);
    const r = await api.app.inject({ method: 'GET', url: url(token) });
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(`/descadastro/${token}`);
    expect(r.headers['cache-control']).toBe('no-store');
    expect((await api.app.inject({ method: 'GET', url: url('short') })).statusCode).toBe(404);
  });

  it('the POST needs the RFC 8058 body, a well-formed token and an existing recipient', async () => {
    const token = unsubscribeToken(api.runtime.services.config.secretKey, '01900000-0000-7000-8000-000000000999');
    expect((await api.app.inject({ method: 'POST', url: url(token), headers: form, payload: 'foo=bar' })).statusCode).toBe(400);
    expect((await api.app.inject({ method: 'POST', url: url('bad'), headers: form, payload: 'List-Unsubscribe=One-Click' })).statusCode).toBe(404);
    // A signed token for a recipient that does not exist; a foreign Origin is not refused (providers post server to server).
    const r = await api.app.inject({ method: 'POST', url: url(token), headers: { ...form, origin: 'https://mail.example' }, payload: 'List-Unsubscribe=One-Click' });
    expect(r.statusCode).toBe(404);
    expect(r.headers['content-type']).toContain('text/plain');
  });
});
