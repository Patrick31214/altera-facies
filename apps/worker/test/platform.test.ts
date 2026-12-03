import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import pino from 'pino';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { newId, storedObjects, uploadParts, uploads, withContext } from '@af/db';
import { cloneTestDatabase } from '@af/db/test-clone';
import { mediaProcess, uploadsExpire } from '@af/jobs';
import { hasExif, openStoredFile } from '@af/platform';
import { eq } from 'drizzle-orm';
import { loadWorkerEnv } from '../src/env';
import { createWorkerRuntime, type WorkerRuntime } from '../src/runtime';
import { testPlatformEnv } from './platform-env';

const key = (n: number) => Buffer.alloc(32, n).toString('base64');
let rt: WorkerRuntime;
let orgId: string;
const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

async function until<T>(fn: () => Promise<T | null | undefined | false>, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 150));
  }
}

beforeAll(async () => {
  const { appUrl } = await cloneTestDatabase('workerplatform');
  const env = loadWorkerEnv({ NODE_ENV: 'test', DATABASE_URL: appUrl, REDIS_URL: inject('redisUrl'), ENCRYPTION_KEKS: `test:${key(7)}`, ENCRYPTION_ACTIVE_KEK: 'test', BLIND_INDEX_KEY: key(9), SECRET_KEY: key(3), WORKER_CONCURRENCY: '2', ...testPlatformEnv() });
  rt = await createWorkerRuntime(env, pino({ level: 'silent' }), { prefix: `p${Date.now()}` });
  await rt.platform.storage.ensureBucket();
  await rt.jobs.start();
  orgId = newId();
  const userId = newId();
  await withContext(rt.services.db, { scope: 'system' }, async (tx) => {
    await tx.execute(sql`insert into organizations (id, name, slug) values (${orgId}, 'Org', ${'o' + orgId.slice(-8)})`);
    await tx.execute(sql`insert into users (id, email_ciphertext, email_bidx, display_name) values (${userId}, 'x', ${randomBytes(32)}, 'U')`);
  });
  (globalThis as { userId?: string }).userId = userId;
});
afterAll(() => rt.close());

async function stage(kind: string, body: Buffer, clinical: boolean) {
  const uploadId = newId();
  const objectId = newId();
  const prefix = `staging/${orgId}/${uploadId}`;
  const partSize = 5 * 1024 * 1024;
  const partCount = Math.max(1, Math.ceil(body.length / partSize));
  const userId = (globalThis as { userId?: string }).userId!;
  await withContext(rt.services.db, { scope: 'system' }, async (tx) => {
    await tx.insert(uploads).values({ id: uploadId, organizationId: orgId, userId, kind, declaredContentType: 'image/jpeg', byteSize: body.length, sha256: createHash('sha256').update(body).digest('hex'), partSize, partCount, stagingPrefix: prefix, expiresAt: new Date(Date.now() + 3_600_000), state: 'completed' });
    for (let n = 1; n <= partCount; n++) {
      const part = body.subarray((n - 1) * partSize, n * partSize);
      const { etag } = await rt.services.storage.put(`${prefix}/${String(n).padStart(5, '0')}`, part, { contentType: 'application/octet-stream' });
      await tx.insert(uploadParts).values({ id: newId(), uploadId, organizationId: orgId, partNumber: n, byteSize: part.length, sha256: createHash('sha256').update(part).digest('hex'), etag });
    }
    await tx.insert(storedObjects).values({ id: objectId, organizationId: orgId, kind, clinical, objectKey: `objects/${orgId}/${kind}/${objectId}`, declaredContentType: 'image/jpeg', byteSize: body.length, sha256: createHash('sha256').update(body).digest('hex'), uploadId, createdBy: userId });
  });
  await rt.queues.enqueue(mediaProcess, { objectId });
  return objectId;
}

const statusOf = async (id: string) => (await withContext(rt.services.db, { scope: 'system' }, (tx) => tx.select().from(storedObjects).where(eq(storedObjects.id, id))))[0]!;

describe('media pipeline (worker)', () => {
  it('scans, strips EXIF/GPS, builds AVIF/WebP derivatives and envelope-encrypts clinical photos', async () => {
    const photo = await sharp({ create: { width: 1500, height: 1000, channels: 3, background: '#e9dfcd' } }).jpeg({ quality: 92 }).withExif({ IFD0: { Make: 'GPS-Cam' }, IFD3: { GPSLatitudeRef: 'S' } }).toBuffer();
    const id = await stage('patient_photo', photo, true);
    const o = await until(async () => {
      const r = await statusOf(id);
      return r.status !== 'processing' ? r : null;
    });
    expect(o).toMatchObject({ status: 'available', contentType: 'image/jpeg', metadataStripped: true, scanEngine: 'clamav', scanResult: 'clean', width: 1500, height: 1000 });
    expect(o.derivatives.map((d) => d.variant)).toEqual(['w320.avif', 'w320.webp', 'w640.avif', 'w640.webp', 'w1280.avif', 'w1280.webp']);
    // At rest the bytes are ciphertext.
    const raw = await rt.services.storage.getBuffer(o.objectKey);
    expect(raw.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))).toBe(false);
    const { stream, contentType } = await openStoredFile(rt.services, id, 'original');
    const chunks: Buffer[] = [];
    for await (const c of stream) chunks.push(c as Buffer);
    const clear = Buffer.concat(chunks);
    expect(contentType).toBe('image/jpeg');
    expect(await hasExif(clear)).toBe(false);
    expect(clear.includes(Buffer.from('GPS-Cam'))).toBe(false);
    const v = await openStoredFile(rt.services, id, 'w640.webp');
    const vb: Buffer[] = [];
    for await (const c of v.stream) vb.push(c as Buffer);
    expect((await sharp(Buffer.concat(vb)).metadata()).format).toBe('webp');
    // Staging parts are gone.
    expect(await rt.services.storage.head(`staging/${orgId}/${o.uploadId!}/00001`)).toBeNull();
  });

  it('quarantines malware and rejects files whose real type is not allowed; never served', async () => {
    const bad = await stage('message_attachment', Buffer.from(EICAR), true);
    const q = await until(async () => {
      const r = await statusOf(bad);
      return r.status !== 'processing' ? r : null;
    });
    expect(q).toMatchObject({ status: 'quarantined', rejectionReason: 'malware' });
    await expect(openStoredFile(rt.services, bad, 'original')).rejects.toMatchObject({ code: 'file_rejected' });
    const exe = await stage('patient_photo', Buffer.concat([Buffer.from('MZ'), randomBytes(500)]), true);
    const r = await until(async () => {
      const x = await statusOf(exe);
      return x.status !== 'processing' ? x : null;
    });
    expect(r.status).toBe('rejected');
    const audits = await withContext(rt.services.db, { scope: 'system' }, (tx) => tx.execute(sql`select outcome from audit_events where action = 'files.object.processed' and target_id in (${bad}, ${exe})`));
    expect(audits.rows).toHaveLength(2);
  });

  it('non-clinical assets are stored without the envelope; uploads expire and lose their staging parts', async () => {
    const png = await sharp({ create: { width: 300, height: 300, channels: 4, background: '#f6c9d6' } }).png().toBuffer();
    const id = await stage('clinic_asset', png, false);
    const o = await until(async () => {
      const r = await statusOf(id);
      return r.status === 'available' ? r : null;
    });
    expect(o.dekCiphertext).toBeNull();
    expect((await rt.services.storage.getBuffer(o.objectKey)).subarray(1, 4).toString()).toBe('PNG');
    const uploadId = newId();
    const userId = (globalThis as { userId?: string }).userId!;
    await withContext(rt.services.db, { scope: 'system' }, async (tx) => {
      await tx.insert(uploads).values({ id: uploadId, organizationId: orgId, userId, kind: 'clinic_asset', declaredContentType: 'image/png', byteSize: 10, sha256: '0'.repeat(64), partSize: 10, partCount: 1, stagingPrefix: `staging/${orgId}/${uploadId}`, expiresAt: new Date(Date.now() - 1000) });
      await tx.insert(uploadParts).values({ id: newId(), uploadId, organizationId: orgId, partNumber: 1, byteSize: 10, sha256: '0'.repeat(64), etag: 'e' });
    });
    await rt.services.storage.put(`staging/${orgId}/${uploadId}/00001`, Buffer.alloc(10), { contentType: 'application/octet-stream' });
    await rt.queues.enqueue(uploadsExpire, { runAt: `t-${uploadId}` });
    await until(async () => (await rt.services.storage.head(`staging/${orgId}/${uploadId}/00001`)) === null);
    const [u] = await withContext(rt.services.db, { scope: 'system' }, (tx) => tx.select().from(uploads).where(eq(uploads.id, uploadId)));
    expect(u?.state).toBe('expired');
  });
});
