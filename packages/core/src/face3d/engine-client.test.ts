import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { FaceEngineClient, FaceEngineError, multipartBody, signRequest } from './engine-client';

const KEY = 'test-key-0123456789abcdef0123456789abcdef';

interface Seen {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Uint8Array;
}

function stub(respond: (req: Seen) => Response) {
  const seen: Seen[] = [];
  const fetchImpl = ((url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    const body = init.body ? new Uint8Array(init.body as Buffer) : new Uint8Array(0);
    const req = { url, method: init.method ?? 'GET', headers, body };
    seen.push(req);
    return Promise.resolve(respond(req));
  }) as unknown as typeof fetch;
  return { seen, fetchImpl };
}

const json = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', ...headers } });

describe('face engine signature (contracts §4)', () => {
  it('matches the engine reference implementation byte for byte', () => {
    // Vectors computed with services/face-engine face_engine.api.auth.signature.
    expect(signRequest(KEY, '1700000000', 'POST', '/v1/reconstructions', new TextEncoder().encode('hello'))).toBe(
      'f49963b190e6a17bc4f47636a48e5742b4cd4a6ba20b89a81cc637c0beb99288',
    );
    expect(signRequest(KEY, '1700000000', 'get', '/v1/engine', new Uint8Array(0))).toBe('a117286c984748f7a6cef26a84c6841f5f21652829d41e7b2e4bc26802dc1f25');
  });

  it('signs every request with the exact body bytes and the path only', async () => {
    let now = 1_700_000_000_250;
    const { seen, fetchImpl } = stub(() => json({ paused: true }));
    const client = new FaceEngineClient({ baseUrl: 'http://engine:8080/', hmacKey: KEY, fetch: fetchImpl, now: () => now });
    await client.setIntake(true);
    const req = seen[0]!;
    expect(req.url).toBe('http://engine:8080/v1/admin/intake');
    expect(req.headers['x-af-timestamp']).toBe('1700000000');
    expect(req.headers['x-af-signature']).toBe(signRequest(KEY, '1700000000', 'POST', '/v1/admin/intake', req.body));
    expect(new TextDecoder().decode(req.body)).toBe('{"paused":true}');
    now += 1;
  });

  it('never repeats a signature: an identical request in the same second waits for the next one', async () => {
    let now = 1_700_000_000_100;
    const waits: number[] = [];
    const { seen, fetchImpl } = stub(() => json({ jobId: 'j', status: 'running' }));
    const client = new FaceEngineClient({
      baseUrl: 'http://engine',
      hmacKey: KEY,
      fetch: fetchImpl,
      now: () => now,
      sleep: (ms) => {
        waits.push(ms);
        now += ms;
        return Promise.resolve();
      },
    });
    await client.status('j', '0193a5f2-0000-7000-8000-000000000001');
    await client.status('j', '0193a5f2-0000-7000-8000-000000000001');
    expect(waits).toHaveLength(1);
    expect(seen[0]!.headers['x-af-signature']).not.toBe(seen[1]!.headers['x-af-signature']);
    expect(Number(seen[1]!.headers['x-af-timestamp'])).toBe(Number(seen[0]!.headers['x-af-timestamp']) + 1);
    expect(seen[1]!.headers['x-org-id']).toBe('0193a5f2-0000-7000-8000-000000000001');
  });

  it('refuses weak keys and query strings', async () => {
    expect(() => new FaceEngineClient({ baseUrl: 'http://e', hmacKey: 'short' })).toThrow(/32 bytes/);
    const { seen, fetchImpl } = stub(() => json({}));
    const client = new FaceEngineClient({ baseUrl: 'http://e', hmacKey: KEY, fetch: fetchImpl });
    // Ids are path-encoded, so nothing a caller passes can add an unsigned query string.
    await client.status('a?b=1', 'o');
    expect(seen[0]!.url).toBe('http://e/v1/reconstructions/a%3Fb%3D1');
    await client.file('j', 'o', 'x?y');
    expect(seen[1]!.url).toBe('http://e/v1/reconstructions/j/files/x%3Fy');
  });
});

describe('face engine client', () => {
  it('builds multipart bodies the engine can parse', () => {
    const { body, contentType } = multipartBody({ orgId: 'o', source: 'patient_photos' }, { front: { name: 'front.jpg', contentType: 'image/jpeg', bytes: new Uint8Array([1, 2, 3]) } });
    const boundary = contentType.split('boundary=')[1]!;
    const text = Buffer.from(body).toString('latin1');
    expect(text.startsWith(`--${boundary}\r\nContent-Disposition: form-data; name="orgId"\r\n\r\no\r\n`)).toBe(true);
    expect(text).toContain('name="front"; filename="front.jpg"\r\nContent-Type: image/jpeg\r\n\r\n\u0001\u0002\u0003\r\n');
    expect(text.endsWith(`--${boundary}--\r\n`)).toBe(true);
  });

  it('submits with the idempotency key and returns the job', async () => {
    const { seen, fetchImpl } = stub(() => json({ jobId: 'job-1', status: 'queued' }, 202));
    const client = new FaceEngineClient({ baseUrl: 'http://e', hmacKey: KEY, fetch: fetchImpl });
    const job = await client.submit({
      orgId: 'o',
      source: 'patient_scan',
      files: { scan: { name: 'scan.afscan', contentType: 'application/zip', bytes: new Uint8Array([9]) }, front: undefined },
      idempotencyKey: 'recon-1',
      locale: 'en',
    });
    expect(job.jobId).toBe('job-1');
    expect(seen[0]!.headers['idempotency-key']).toBe('recon-1');
    expect(seen[0]!.headers['accept-language']).toBe('en');
    expect(seen[0]!.headers['content-type']).toMatch(/^multipart\/form-data; boundary=/);
    expect(Buffer.from(seen[0]!.body).toString('latin1')).not.toContain('name="front"');
  });

  it('maps engine errors to stable codes and flags what is retryable', async () => {
    const client = (status: number, body: unknown) =>
      new FaceEngineClient({ baseUrl: 'http://e', hmacKey: KEY, fetch: stub(() => (typeof body === 'string' ? new Response(body, { status }) : json(body, status))).fetchImpl });
    const paused = await client(503, { error: { code: 'engine_paused', message: 'pausado', details: { a: 1 } } }).info().catch((e: unknown) => e);
    expect(paused).toBeInstanceOf(FaceEngineError);
    expect(paused).toMatchObject({ status: 503, code: 'engine_paused', message: 'pausado', details: { a: 1 }, retryable: true });
    const rejected = await client(409, { error: { code: 'pack_invalid', message: 'x' } }).installAnatomyPack(new Uint8Array([1])).catch((e: unknown) => e);
    expect(rejected).toMatchObject({ code: 'pack_invalid', retryable: false });
    const html = await client(502, '<html>bad gateway</html>').layers().catch((e: unknown) => e);
    expect(html).toMatchObject({ status: 502, code: 'engine_error', retryable: true });
    const down = await new FaceEngineClient({
      baseUrl: 'http://e',
      hmacKey: KEY,
      fetch: () => Promise.reject(new Error('ECONNREFUSED')),
    })
      .builtinModels()
      .catch((e: unknown) => e);
    expect(down).toMatchObject({ status: 0, code: 'engine_unreachable', retryable: true });
  });

  it('verifies downloaded files against the engine checksum', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const sha = createHash('sha256').update(bytes).digest('hex');
    const good = new FaceEngineClient({ baseUrl: 'http://e', hmacKey: KEY, fetch: stub(() => new Response(bytes, { headers: { etag: `"${sha}"`, 'content-type': 'model/gltf-binary' } })).fetchImpl });
    await expect(good.file('j', 'o', 'anatomy/muscles.glb')).resolves.toMatchObject({ sha256: sha, contentType: 'model/gltf-binary' });
    const bad = new FaceEngineClient({ baseUrl: 'http://e', hmacKey: KEY, fetch: stub(() => new Response(bytes, { headers: { etag: `"${'0'.repeat(64)}"` } })).fetchImpl });
    await expect(bad.file('j', 'o', 'head.glb')).rejects.toMatchObject({ code: 'engine_file_corrupt' });
    const { seen, fetchImpl } = stub(() => new Response(bytes));
    await new FaceEngineClient({ baseUrl: 'http://e', hmacKey: KEY, fetch: fetchImpl }).file('j', 'o', 'anatomy/muscles.glb');
    expect(seen[0]!.url).toBe('http://e/v1/reconstructions/j/files/anatomy/muscles.glb');
  });

  it('calls every administrative and analysis endpoint on the documented path', async () => {
    const { seen, fetchImpl } = stub(() => json({ ok: true, items: [] }));
    const c = new FaceEngineClient({ baseUrl: 'http://e', hmacKey: KEY, fetch: fetchImpl });
    const photo = { name: 'p.jpg', contentType: 'image/jpeg', bytes: new Uint8Array([1]) };
    await c.result('j', 'o');
    await c.cancel('j', 'o');
    await c.cancelAll();
    await c.verifyPack('anatomy', new Uint8Array([1]));
    await c.installBuiltinHead('model_male', new Uint8Array([1]));
    await c.retireAnatomyPack();
    await c.retireBuiltinHead('model_female');
    await c.arPack('muscles');
    await c.photoAnalysis({ orgId: 'o', view: 'front', photo });
    await c.wrinkleAnalysis({ orgId: 'o', photos: { neutral: photo, frown: photo, smile: undefined } });
    expect(seen.map((s) => `${s.method} ${s.url.replace('http://e', '')}`)).toEqual([
      'GET /v1/reconstructions/j/result',
      'POST /v1/reconstructions/j/cancel',
      'POST /v1/admin/cancel-all',
      'POST /v1/admin/packs/verify',
      'PUT /v1/admin/builtin-heads/model_male',
      'POST /v1/admin/anatomy-pack/retire',
      'POST /v1/admin/builtin-heads/model_female/retire',
      'GET /v1/anatomy/ar-packs/mediapipe_face_v1/muscles',
      'POST /v1/photo-analysis',
      'POST /v1/wrinkle-analysis',
    ]);
    expect(seen[3]!.headers['x-pack-kind']).toBe('anatomy');
    expect(Buffer.from(seen[9]!.body).toString('latin1')).not.toContain('name="smile"');
  });
});
