import { createHash, randomBytes } from 'node:crypto';
import { bootstrapFounder } from '@af/core';
import { withContext } from '@af/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { Browser, ORIGIN, browserSignIn, createTestApi, type TestApi } from './setup';

const PASSWORD = 'correct horse battery staple 42';
let api: TestApi;
let owner: Browser;
let orgId: string;
let clinicId: string;
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

beforeAll(async () => {
  api = await createTestApi('apiplatform');
  await bootstrapFounder(api.runtime.services, { email: 'founder@example.com', displayName: 'Founder', password: PASSWORD });
  const founder = new Browser(api);
  await browserSignIn(founder, 'founder@example.com', PASSWORD);
  const created = await founder.req('POST', '/v1/founder/organizations', { name: 'Clínica Luz', clinics: [{ name: 'Centro' }], owner: { email: 'owner@luz.com.br', displayName: 'Dra. Luz' } });
  if (created.statusCode !== 201) throw new Error(created.body);
  const o = created.json<{ organizationId: string; clinicIds: string[]; ownerInvitationLink: string }>();
  orgId = o.organizationId;
  clinicId = o.clinicIds[0]!;
  const accept = await new Browser(api).req('POST', '/v1/auth/invitations/accept', { token: /convite\/([\w-]+)/.exec(o.ownerInvitationLink)![1], displayName: 'Dra. Luz', password: PASSWORD });
  if (accept.statusCode >= 300) throw new Error(accept.body);
  owner = new Browser(api);
  await browserSignIn(owner, 'owner@luz.com.br', PASSWORD);
}, 120_000);
afterAll(() => api.close());

const tenant = () => ({ 'x-org-id': orgId, 'x-clinic-id': clinicId });

describe('uploads over HTTP (binary parts)', () => {
  it('PUT parts as application/octet-stream with X-Content-SHA256, then complete', async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(2000)]);
    const c = await owner.req('POST', '/v1/uploads', { kind: 'clinic_asset', contentType: 'image/png', byteSize: png.length, sha256: sha(png) }, { ...tenant(), 'idempotency-key': 'up-1' });
    expect(c.statusCode).toBe(201);
    const { uploadId, partCount } = c.json<{ uploadId: string; partCount: number }>();
    expect(partCount).toBe(1);
    const json = await owner.req('PUT', `/v1/uploads/${uploadId}/parts/1`, { not: 'binary' }, { ...tenant(), 'x-content-sha256': sha(png) });
    expect(json.json<{ error: { code: string } }>().error.code).toBe('bad_request');
    const bad = await owner.req('PUT', `/v1/uploads/${uploadId}/parts/1`, png, { ...tenant(), 'x-content-sha256': sha(Buffer.from('x')) });
    expect(bad.statusCode).toBe(400);
    expect(bad.json<{ error: { code: string } }>().error.code).toBe('checksum_mismatch');
    const part = await owner.req('PUT', `/v1/uploads/${uploadId}/parts/1`, png, { ...tenant(), 'x-content-sha256': sha(png) });
    expect(part.statusCode).toBe(200);
    const receipt = part.json<{ partNumber: number; etag: string; sha256: string }>();
    const done = await owner.req('POST', `/v1/uploads/${uploadId}/complete`, { parts: [receipt] }, { ...tenant(), 'idempotency-key': `complete-${uploadId}` });
    expect(done.statusCode).toBe(200);
    const { objectId } = done.json<{ objectId: string }>();

    // The worker would scan and store it; here: make it available as the pipeline does.
    await api.runtime.services.storage.put(`objects/${orgId}/clinic_asset/${objectId}`, png, { contentType: 'image/png' });
    await withContext(api.runtime.services.db, { scope: 'system' }, (tx) => tx.execute(sql`update stored_objects set status = 'available', content_type = 'image/png' where id = ${objectId}`));
    const link = await owner.req('POST', `/v1/files/${objectId}/link`, {}, tenant());
    expect(link.statusCode).toBe(200);
    const { url } = link.json<{ url: string }>();
    const file = await api.app.inject({ url });
    expect(file.statusCode).toBe(200);
    expect(file.headers['content-type']).toBe('image/png');
    expect(file.headers['cache-control']).toBe('private, max-age=300');
    expect(file.rawPayload.equals(png)).toBe(true);
    const tampered = await api.app.inject({ url: url.replace(/sig=[0-9a-f]{4}/, 'sig=0000') });
    expect(tampered.statusCode).toBe(404);
    const expired = await api.app.inject({ url: url.replace(/exp=\d+/, 'exp=1') });
    expect(expired.statusCode).toBe(404);
    expect((await api.app.inject({ url: `/v1/files/${objectId}/content?v=../../x&exp=1&sig=x` })).statusCode).toBe(404);
  });
});

describe('realtime WebSocket', () => {
  const cookie = (b: Browser) => [...b.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  let base = '';
  beforeAll(async () => {
    await api.app.listen({ port: 0, host: '127.0.0.1' });
    base = `ws://127.0.0.1:${(api.app.server.address() as { port: number }).port}`;
  });
  const open = (headers: Record<string, string>) => new WebSocket(`${base}/v1/realtime`, { headers });

  it('authenticated, tenant-scoped subscriptions; events fan out from Valkey', async () => {
    const anon = open({ origin: ORIGIN });
    const closed = await new Promise<number>((r) => anon.on('close', (code) => r(code)));
    expect(closed).toBe(4401);

    const ws = open({ origin: ORIGIN, cookie: cookie(owner) });
    const inbox: { type: string; channel?: string; reason?: string; event?: { type: string } }[] = [];
    ws.on('message', (d: Buffer) => inbox.push(JSON.parse(d.toString()) as (typeof inbox)[number]));
    const waitFor = async (pred: (m: (typeof inbox)[number]) => boolean) => {
      for (let i = 0; i < 100; i++) {
        const m = inbox.find(pred);
        if (m) return m;
        await new Promise((r) => setTimeout(r, 30));
      }
      throw new Error(`timed out; got ${JSON.stringify(inbox)}`);
    };
    const session = (await owner.req('GET', '/v1/auth/session')).json<{ user: { id: string } }>();
    await waitFor((m) => m.type === 'ready');
    ws.send(JSON.stringify({ type: 'subscribe', channel: `user:${session.user.id}` }));
    await waitFor((m) => m.type === 'subscribed');
    ws.send(JSON.stringify({ type: 'subscribe', channel: 'user:01900000-0000-7000-8000-000000000001' }));
    expect((await waitFor((m) => m.type === 'error' && m.channel?.startsWith('user:0190') === true)).reason).toBe('permission_denied');
    ws.send(JSON.stringify({ type: 'subscribe', channel: `clinic:${orgId}:${clinicId}:nope` }));
    expect((await waitFor((m) => m.type === 'error' && m.channel?.endsWith(':nope') === true)).reason).toBe('unknown_topic');
    ws.send('not json');
    await waitFor((m) => m.reason === 'bad_message');
    await api.runtime.services.realtime.publish(`user:${session.user.id}`, { type: 'notification.created', data: { id: 'n1' } });
    expect((await waitFor((m) => m.type === 'event')).event?.type).toBe('notification.created');
    ws.send(JSON.stringify({ type: 'ping', id: 'p1' }));
    await waitFor((m) => m.type === 'pong');
    ws.terminate();

    const foreign = open({ origin: 'https://evil.example', cookie: cookie(owner) });
    expect(await new Promise<number>((r) => foreign.on('close', (code) => r(code)))).toBe(4401);
  });
});

describe('notifications over HTTP', () => {
  it('the device subscription uses the device cookie; one per device', async () => {
    const r = await owner.req('POST', '/v1/notifications/devices', { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) } }, { 'user-agent': 'Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile' });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ label: 'Chrome · Android', platform: 'android', current: true });
    const cfg = await owner.req('GET', '/v1/notifications/push/config');
    expect(cfg.json()).toEqual({ available: false, vapidPublicKey: null });
  });
});
