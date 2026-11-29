import { describe, expect, it } from 'vitest';
import { ApiError, createApiClient, unwrap } from './client';

describe('API client', () => {
  it('sends tenant, CSRF and device headers and unwraps errors', async () => {
    const seen: Request[] = [];
    const fetchMock = (req: Request) => {
      seen.push(req);
      if (req.url.endsWith('/founder/plans') && req.method === 'POST') {
        return Promise.resolve(new Response(JSON.stringify({ error: { code: 'permission_denied', message: 'Você não tem permissão.', details: { permission: 'platform.plan.manage' }, requestId: 'r1' } }), { status: 403, headers: { 'content-type': 'application/json' } }));
      }
      return Promise.resolve(new Response(JSON.stringify({ items: [], totals: { plans: 0, liveSubscriptions: 0 } }), { status: 200, headers: { 'content-type': 'application/json' } }));
    };
    const api = createApiClient({
      baseUrl: 'http://api.test/v1',
      fetch: fetchMock as unknown as typeof fetch,
      csrfToken: () => 'csrf-1',
      orgId: () => '01900000-0000-7000-8000-000000000001',
      deviceId: () => 'device-1',
    });
    const list = await unwrap(api.GET('/founder/plans', { params: { query: { view: 'current' } } }));
    expect(list.items).toEqual([]);
    expect(seen[0]?.headers.get('x-org-id')).toBe('01900000-0000-7000-8000-000000000001');
    expect(seen[0]?.headers.get('x-csrf-token')).toBeNull();
    const err = await unwrap(api.POST('/founder/plans', { body: { code: 'x', name: 'X', priceMonthlyCents: 1, priceAnnualCents: 1 } })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe('permission_denied');
    expect((err as ApiError).requestId).toBe('r1');
    expect(seen[1]?.headers.get('x-csrf-token')).toBe('csrf-1');
    expect(seen[1]?.headers.get('x-device-id')).toBe('device-1');
    expect(new ApiError(500, null).code).toBe('internal_error');
    expect(new ApiError(422, { error: { code: 'validation_failed', message: 'm', details: { fields: { a: 'b' } }, requestId: '' } }).fields).toEqual({ a: 'b' });
  });
});
