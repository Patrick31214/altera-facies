import { describe, expect, it, vi } from 'vitest';
import { buildManifest, notificationUrl, parsePushPayload, pushReadiness, urlBase64ToUint8Array, isIos, type BrowserEnv } from '../src/index';
import { flushOutbox, listOutbox, queueRequest, sendOrQueue } from '../src/outbox';
import { compareOutbox, nextOutboxSeq, openOutbox, outboxAll, outboxDelete } from '../src/outbox-core';

async function clearOutbox(): Promise<void> {
  const db = await openOutbox();
  for (const e of await outboxAll(db)) await outboxDelete(db, e.id);
  db.close();
}

const env = (o: Partial<BrowserEnv>): BrowserEnv => ({ userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile', maxTouchPoints: 5, standalone: false, hasServiceWorker: true, hasPush: true, hasNotification: true, ...o });
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1';

describe('manifest', () => {
  it('is installable: brand name, standalone, porcelain theme, icons incl. maskable, share target', () => {
    const m = buildManifest({ app: 'web', lang: 'pt-BR', startUrl: '/inicio', description: 'Clínica', shareTarget: true, shortcuts: [{ name: 'Agenda', url: '/agenda' }] });
    expect(m.name).toBe('Altera Facies');
    expect(m.display).toBe('standalone');
    expect(m.theme_color).toBe('#F4F0EB');
    expect(m.icons.map((i) => i.purpose)).toEqual(['any', 'any', 'maskable', 'monochrome']);
    expect(m.share_target?.action).toBe('/compartilhar');
    expect(m.shortcuts?.[0]?.url).toBe('/agenda');
    expect(buildManifest({ app: 'portal', lang: 'pt-BR', startUrl: '/', description: 'x' }).name).toBe('Altera Facies · Paciente');
  });
});

describe('push readiness (iOS installs first)', () => {
  it('shows the install guide in iOS Safari, offers push when installed or on Android', () => {
    expect(pushReadiness(env({ userAgent: IPHONE, hasPush: false }))).toBe('install_first');
    expect(pushReadiness(env({ userAgent: IPHONE, standalone: true }))).toBe('ready');
    expect(isIos(env({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari', maxTouchPoints: 5 }))).toBe(true);
    expect(pushReadiness(env({}))).toBe('ready');
    expect(pushReadiness(env({ hasPush: false }))).toBe('unsupported');
    expect([...urlBase64ToUint8Array('AQID')]).toEqual([1, 2, 3]);
  });
  it('parses push payloads and opens the exact place, same origin only', () => {
    expect(parsePushPayload('{"title":"T","link":"/pacientes/1","id":"n1"}')).toMatchObject({ title: 'T', link: '/pacientes/1', urgent: false });
    expect(parsePushPayload('{"title":"T","link":"https://evil"}')).toBeNull();
    expect(parsePushPayload('nope')).toBeNull();
    expect(parsePushPayload(null)).toBeNull();
    expect(notificationUrl({ id: 'n1', link: '/pacientes/1?secao=alergias' }, 'https://app.example')).toBe('https://app.example/pacientes/1?secao=alergias&notificacao=n1');
    expect(notificationUrl({ id: '', link: '//evil.com/x' }, 'https://app.example')).toBe('https://app.example/');
  });
});

describe('outbox (offline actions)', () => {
  it('queues when offline, replays in order with the same Idempotency-Key, keeps failures for review', async () => {
    const offline = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    const r = await sendOrQueue({ method: 'POST', url: '/v1/incidents/1/events', headers: { 'x-csrf-token': 'c' }, body: { events: [1] }, label: 'Evento', link: '/emergencia' }, offline);
    expect(r.status).toBe('queued');
    await queueRequest({ method: 'POST', url: '/v1/second', headers: {}, body: {}, label: 'Segundo' });
    await queueRequest({ method: 'POST', url: '/v1/third', headers: {}, body: {}, label: 'Terceiro' });
    const queued = await listOutbox();
    expect(queued.map((e) => e.url)).toEqual(['/v1/incidents/1/events', '/v1/second', '/v1/third']);
    expect(queued[0]!.headers['idempotency-key']).toMatch(/.{8,}/);

    const seen: string[] = [];
    const online = vi.fn((url: string, init: RequestInit) => {
      seen.push(`${url} ${(init.headers as Record<string, string>)['idempotency-key']}`);
      if (url === '/v1/second') return Promise.resolve(new Response(JSON.stringify({ error: { code: 'validation_failed' } }), { status: 422 }));
      return Promise.resolve(new Response('{}', { status: 201 }));
    });
    const result = await flushOutbox(online as unknown as typeof fetch);
    expect(result).toEqual({ sent: 2, failed: 1, remaining: 1 });
    expect(seen[0]).toContain(queued[0]!.headers['idempotency-key']!);
    const left = await listOutbox();
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({ url: '/v1/second', state: 'failed', lastError: 'validation_failed' });

    // A server error keeps the entry pending and stops (order is preserved).
    await queueRequest({ method: 'POST', url: '/v1/fourth', headers: {}, body: {}, label: 'Quarto' });
    const busy = vi.fn().mockResolvedValue(new Response('{}', { status: 503 }));
    expect(await flushOutbox(busy as unknown as typeof fetch)).toMatchObject({ sent: 0, failed: 0 });
    expect((await listOutbox()).find((e) => e.url === '/v1/fourth')?.state).toBe('pending');
  });
  it('replays entries queued in the same millisecond in the order they were queued', async () => {
    await clearOutbox();
    vi.useFakeTimers({ now: new Date('2026-12-01T12:00:00.000Z'), toFake: ['Date'] });
    try {
      for (let n = 0; n < 12; n++) await queueRequest({ method: 'POST', url: `/v1/same-ms/${n}`, headers: {}, body: {}, label: `#${n}` });
    } finally {
      vi.useRealTimers();
    }
    const queued = await listOutbox();
    expect(new Set(queued.map((e) => e.createdAt)).size).toBe(1);
    expect(queued.map((e) => e.url)).toEqual(Array.from({ length: 12 }, (_, n) => `/v1/same-ms/${n}`));
    const seen: string[] = [];
    const ok = vi.fn((url: string) => {
      seen.push(url);
      return Promise.resolve(new Response('{}', { status: 201 }));
    });
    expect(await flushOutbox(ok as unknown as typeof fetch)).toEqual({ sent: 12, failed: 0, remaining: 0 });
    expect(seen).toEqual(Array.from({ length: 12 }, (_, n) => `/v1/same-ms/${n}`));
  });

  it('orders entries stored without a sequence (older versions) by their time, then their id', () => {
    const base = { method: 'POST' as const, url: '/v1/x', headers: {}, body: null, label: 'x', link: null, attempts: 0, state: 'pending' as const, lastError: null };
    const old = { ...base, id: 'b', createdAt: '2026-12-01T12:00:00.000Z' };
    const oldTwin = { ...base, id: 'a', createdAt: '2026-12-01T12:00:00.000Z' };
    const fresh = { ...base, id: 'c', createdAt: '2026-12-01T12:00:00.001Z', seq: Date.parse('2026-12-01T12:00:00.001Z') * 1000 };
    expect([fresh, old, oldTwin].sort(compareOutbox).map((e) => e.id)).toEqual(['a', 'b', 'c']);
    const a = nextOutboxSeq();
    expect(nextOutboxSeq()).toBeGreaterThan(a);
  });

  it('keeps an entry pending while the server is still processing the same request (idempotency_in_progress)', async () => {
    await clearOutbox();
    await queueRequest({ method: 'POST', url: '/v1/busy', headers: {}, body: {}, label: 'Busy' });
    const inProgress = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { code: 'idempotency_in_progress' } }), { status: 409 }));
    expect(await flushOutbox(inProgress as unknown as typeof fetch)).toEqual({ sent: 0, failed: 0, remaining: 1 });
    expect((await listOutbox())[0]).toMatchObject({ state: 'pending', lastError: 'idempotency_in_progress' });
    await clearOutbox();
  });

  it('runs one replay at a time across the page and the service worker, sending each entry once', async () => {
    await clearOutbox();
    for (const n of [1, 2, 3]) await queueRequest({ method: 'POST', url: `/v1/e${n}`, headers: {}, body: {}, label: `E${n}` });
    // A minimal Web Locks implementation (exclusive, FIFO), as browsers and service workers provide.
    let chain = Promise.resolve();
    const locks = {
      request: (_name: string, fn: () => Promise<unknown>) => {
        const run = chain.then(fn);
        chain = run.then(() => undefined, () => undefined);
        return run;
      },
    };
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator) as Navigator, { locks }));
    try {
      const sent: string[] = [];
      const slow = vi.fn(async (url: string) => {
        sent.push(url);
        await new Promise((r) => setTimeout(r, 5));
        return new Response('{}', { status: 201 });
      });
      const [a, b] = await Promise.all([flushOutbox(slow as unknown as typeof fetch), flushOutbox(slow as unknown as typeof fetch)]);
      expect(sent).toEqual(['/v1/e1', '/v1/e2', '/v1/e3']);
      expect(a.sent + b.sent).toBe(3);
      expect(await listOutbox()).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('sends directly when online', async () => {
    const ok = vi.fn().mockResolvedValue(new Response('{"id":"x"}', { status: 201 }));
    expect(await sendOrQueue({ method: 'POST', url: '/v1/x', headers: {}, body: {}, label: 'x' }, ok as unknown as typeof fetch)).toEqual({ status: 'sent', response: { id: 'x' } });
    const bad = vi.fn().mockResolvedValue(new Response('{}', { status: 403 }));
    await expect(sendOrQueue({ method: 'POST', url: '/v1/x', headers: {}, body: {}, label: 'x' }, bad as unknown as typeof fetch)).rejects.toThrow('HTTP 403');
  });
});
