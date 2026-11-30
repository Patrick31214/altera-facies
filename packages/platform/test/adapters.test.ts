import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startRedis, testClamavUrl, testS3, type RedisHandle } from '@af/testing';
import { Redis } from 'ioredis';
import { ClamdScanner, DevelopmentScanner, hasExif, processImage, S3ObjectStorage, stripJpegMetadata, ValkeyRealtimePublisher, ValkeyRealtimeSubscriber, WebPushSender, DisabledPushSender } from '../src/index';

const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

describe('S3-compatible storage (MinIO)', () => {
  const cfg = testS3();
  const storage = new S3ObjectStorage({ ...cfg, sse: 'none' });
  beforeAll(() => storage.ensureBucket());
  afterAll(() => storage.destroy());

  it('puts, streams, heads and removes transient objects in a private bucket', async () => {
    const key = `test/${randomBytes(6).toString('hex')}`;
    const body = randomBytes(50_000);
    const { etag } = await storage.put(key, body, { contentType: 'application/octet-stream' });
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
    expect((await storage.getBuffer(key)).equals(body)).toBe(true);
    expect(await storage.head(key)).toMatchObject({ byteSize: 50_000 });
    const big = randomBytes(20 * 1024 * 1024);
    const r = await storage.putStream(`${key}-big`, Readable.from([big.subarray(0, 7e6), big.subarray(7e6)]), { contentType: 'application/zip' });
    expect(r.byteSize).toBe(big.length);
    const back = await storage.getBuffer(`${key}-big`);
    expect(createHash('sha256').update(back).digest('hex')).toBe(createHash('sha256').update(big).digest('hex'));
    await storage.deleteTransient(key);
    await storage.deleteTransient(`${key}-big`);
    expect(await storage.head(key)).toBeNull();
    expect(await storage.ping()).toBe(true);
    // Nothing is public: an anonymous request is refused.
    const res = await fetch(`${cfg.endpoint}/${cfg.bucket}/${key}`);
    expect([403, 404]).toContain(res.status);
  });
});

describe('ClamAV', () => {
  const scanner = ClamdScanner.fromUrl(testClamavUrl());
  it('passes clean files and finds the EICAR test signature', async () => {
    expect(await scanner.ping()).toBe(true);
    expect(await scanner.scan(Readable.from([randomBytes(200_000)]))).toEqual({ clean: true, signature: null, engine: 'clamav' });
    const infected = await scanner.scan(Readable.from([Buffer.from(EICAR)]));
    expect(infected.clean).toBe(false);
    expect(infected.signature).toMatch(/Eicar/i);
  });
  it('fails closed when clamd is unreachable or answers nonsense', async () => {
    await expect(new ClamdScanner('127.0.0.1', 1).scan(Readable.from([Buffer.from('x')]))).rejects.toThrow();
    const srv = createServer((s) => s.end('garbage\0'));
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as { port: number }).port;
    await expect(new ClamdScanner('127.0.0.1', port).scan(Readable.from([Buffer.from('x')]))).rejects.toThrow('clamd: garbage');
    expect(await new ClamdScanner('127.0.0.1', port).ping()).toBe(false);
    srv.close();
    expect(() => ClamdScanner.fromUrl('http://x')).toThrow();
  });
  it('the development scanner only knows EICAR and says so', async () => {
    const d = new DevelopmentScanner();
    expect(await d.scan(Readable.from([Buffer.from('ok')]))).toEqual({ clean: true, signature: null, engine: 'development-eicar-only' });
    expect((await d.scan(Readable.from([Buffer.from(EICAR.slice(0, 20)), Buffer.from(EICAR.slice(20))]))).clean).toBe(false);
  });
});

describe('images', () => {
  it('strips EXIF/GPS, applies orientation and builds AVIF/WebP derivatives', async () => {
    const withGps = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: '#c9b8f5' } })
      .jpeg({ quality: 90 })
      .withExif({ IFD0: { Make: 'TestCam', Orientation: '1' }, IFD3: { GPSLatitudeRef: 'S', GPSLatitude: '23/1 33/1 0/1' } })
      .toBuffer();
    expect(await hasExif(withGps)).toBe(true);
    const out = await processImage(withGps, [320, 1280, 2048]);
    expect(await hasExif(out.original)).toBe(false);
    expect(out.original.includes(Buffer.from('TestCam'))).toBe(false);
    expect(out.contentType).toBe('image/jpeg');
    expect(out.derivatives.map((d) => d.variant)).toEqual(['w320.avif', 'w320.webp', 'w1280.avif', 'w1280.webp']); // no upscaling to 2048
    expect(out.derivatives[0]).toMatchObject({ width: 320, contentType: 'image/avif' });
    for (const d of out.derivatives) expect(await hasExif(d.body)).toBe(false);

    const rotated = await sharp({ create: { width: 400, height: 200, channels: 3, background: '#fff' } }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    const r = await processImage(rotated, [320]);
    expect([r.width, r.height]).toEqual([200, 400]);
    expect(await hasExif(r.original)).toBe(false);

    const png = await sharp({ create: { width: 64, height: 64, channels: 4, background: '#0000' } }).png().toBuffer();
    expect((await processImage(png, [128])).contentType).toBe('image/png');
    await expect(processImage(Buffer.from('not an image'), [])).rejects.toThrow();
    expect(() => stripJpegMetadata(Buffer.from([0, 1, 2]))).toThrow();
  });
});

describe('realtime bus (Valkey)', () => {
  let redis: RedisHandle;
  beforeAll(async () => {
    redis = await startRedis();
  });
  afterAll(() => redis.stop());
  it('fans out published events to subscribers of that channel only', async () => {
    const client = new Redis(redis.url);
    const pub = new ValkeyRealtimePublisher(client);
    const sub = new ValkeyRealtimeSubscriber(redis.url);
    const got: unknown[] = [];
    const off = await sub.subscribe('user:a', (e) => got.push(e));
    await sub.subscribe('user:b', () => got.push('wrong'));
    await pub.publish('user:a', { type: 'x', data: { n: 1 } });
    await new Promise((r) => setTimeout(r, 100));
    expect(got).toEqual([{ type: 'x', data: { n: 1 }, at: expect.any(String) as string }]);
    await off();
    expect(sub.channelCount).toBe(1);
    await sub.close();
    client.disconnect();
  });
});

describe('Web Push', () => {
  it('validates VAPID settings and reports gone subscriptions', async () => {
    const keys = WebPushSender.generateKeys();
    expect(() => new WebPushSender({ ...keys, subject: 'nope' })).toThrow();
    const sender = new WebPushSender({ ...keys, subject: 'mailto:ops@example.com' });
    const r = await sender.send({ endpoint: 'https://127.0.0.1:1/push', keys: { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' } }, '{}', { ttlSeconds: 60, urgency: 'normal' });
    expect(r.ok).toBe(false);
    expect(await new DisabledPushSender().send()).toEqual({ ok: false, gone: false, error: 'push_not_configured' });
  });
});
