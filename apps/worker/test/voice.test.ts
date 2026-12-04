import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq, sql } from 'drizzle-orm';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { newId, storedObjects, uploadParts, uploads, voiceDictationSegments, voiceDictations, withContext } from '@af/db';
import { cloneTestDatabase } from '@af/db/test-clone';
import { HttpSpeechClient, SpeechServiceError, speechConfigFromEnv, speechSignature } from '@af/core';
import { mediaProcess } from '@af/jobs';
import { loadWorkerEnv } from '../src/env';
import { speechClientFromEnv } from '../src/handlers/build2/voice';
import { emergencyEscalateHandler } from '../src/handlers/build2/emergency';
import { createWorkerRuntime, type WorkerRuntime } from '../src/runtime';
import { testPlatformEnv } from './platform-env';

const KEY = 'worker-test-speech-key-0123456789abcdef0123';
const key32 = (n: number) => Buffer.alloc(32, n).toString('base64');

/**
 * A fake speech service that verifies the service signature exactly as services/speech does
 * (contracts §4 with SPEECH_HMAC_KEY): timestamp window, lowercase hex HMAC over
 * timestamp, method, path and the body's SHA-256, and replay protection.
 */
class FakeSpeechService {
  server!: Server;
  readonly received: { path: string; bytes: number; sha: string; contentType: string }[] = [];
  readonly seen = new Set<string>();
  answer: { status: number; body: unknown } = { status: 200, body: null };

  async start(): Promise<string> {
    this.server = createServer((req, res) => void this.handle(req).then(({ status, body }) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))));
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  private async handle(req: IncomingMessage): Promise<{ status: number; body: unknown }> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url ?? '/', 'http://x');
    const fail = (code: string) => ({ status: 401, body: { error: { code, message: code, details: {}, requestId: 'fake' } } });
    if (url.search) return { status: 400, body: { error: { code: 'query_not_allowed' } } };
    const ts = String(req.headers['x-af-timestamp'] ?? '');
    const sig = String(req.headers['x-af-signature'] ?? '');
    if (!ts || !sig) return fail('missing_signature');
    if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return fail('signature_expired');
    const expected = speechSignature(KEY, ts, req.method ?? '', url.pathname, body);
    if (sig !== sig.toLowerCase() || sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return fail('invalid_signature');
    if (this.seen.has(sig)) return fail('replay_detected');
    this.seen.add(sig);
    this.received.push({ path: url.pathname, bytes: body.length, sha: createHash('sha256').update(body).digest('hex'), contentType: String(req.headers['content-type']) });
    return this.answer;
  }

  close() {
    return new Promise<void>((r) => this.server.close(() => r()));
  }
}

const speech = new FakeSpeechService();
let rt: WorkerRuntime;
let orgId: string;
let clinicId: string;
let userId: string;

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
  const url = await speech.start();
  process.env.SPEECH_URL = url;
  process.env.SPEECH_HMAC_KEY = KEY;
  const { appUrl } = await cloneTestDatabase('workervoice');
  const env = loadWorkerEnv({ NODE_ENV: 'test', DATABASE_URL: appUrl, REDIS_URL: inject('redisUrl'), ENCRYPTION_KEKS: `test:${key32(7)}`, ENCRYPTION_ACTIVE_KEK: 'test', BLIND_INDEX_KEY: key32(9), SECRET_KEY: key32(3), WORKER_CONCURRENCY: '2', ...testPlatformEnv() });
  rt = await createWorkerRuntime(env, pino({ level: 'silent' }), { prefix: `v${Date.now()}` });
  await rt.platform.storage.ensureBucket();
  await rt.jobs.start();
  orgId = newId();
  clinicId = newId();
  userId = newId();
  await withContext(rt.services.db, { scope: 'system' }, async (tx) => {
    await tx.execute(sql`insert into organizations (id, name, slug) values (${orgId}, 'Org', ${'v' + orgId.slice(-8)})`);
    await tx.execute(sql`insert into clinics (id, organization_id, name, slug) values (${clinicId}, ${orgId}, 'Centro', 'centro')`);
    await tx.execute(sql`insert into users (id, email_ciphertext, email_bidx, display_name) values (${userId}, 'x', ${randomBytes(32)}, 'Dra. Paula')`);
  });
}, 120_000);

afterAll(async () => {
  await rt.close();
  await speech.close();
  delete process.env.SPEECH_URL;
  delete process.env.SPEECH_HMAC_KEY;
});

/** A completed voice_audio upload with its dictation segment, as the API leaves them. */
async function stageDictation(body: Buffer) {
  const uploadId = newId();
  const objectId = newId();
  const dictationId = newId();
  const segmentId = newId();
  const prefix = `staging/${orgId}/${uploadId}`;
  const hash = createHash('sha256').update(body).digest('hex');
  await withContext(rt.services.db, { scope: 'system' }, async (tx) => {
    await tx.insert(uploads).values({ id: uploadId, organizationId: orgId, clinicId, userId, kind: 'voice_audio', declaredContentType: 'audio/webm', byteSize: body.length, sha256: hash, partSize: 5 * 1024 * 1024, partCount: 1, stagingPrefix: prefix, expiresAt: new Date(Date.now() + 3_600_000), state: 'completed' });
    const { etag } = await rt.services.storage.put(`${prefix}/00001`, body, { contentType: 'application/octet-stream' });
    await tx.insert(uploadParts).values({ id: newId(), uploadId, organizationId: orgId, partNumber: 1, byteSize: body.length, sha256: hash, etag });
    await tx.insert(storedObjects).values({ id: objectId, organizationId: orgId, clinicId, kind: 'voice_audio', clinical: true, objectKey: `objects/${orgId}/voice_audio/${objectId}`, declaredContentType: 'audio/webm', byteSize: body.length, sha256: hash, uploadId, createdBy: userId });
    await tx.insert(voiceDictations).values({ id: dictationId, organizationId: orgId, clinicId, userId, locale: 'pt-BR', segmentCount: 1 });
    await tx.insert(voiceDictationSegments).values({ id: segmentId, dictationId, organizationId: orgId, position: 0, objectId });
  });
  await rt.queues.enqueue(mediaProcess, { objectId });
  return { objectId, dictationId, segmentId, hash };
}

const segment = async (id: string) => (await withContext(rt.services.db, { scope: 'system' }, (tx) => tx.select().from(voiceDictationSegments).where(eq(voiceDictationSegments.id, id))))[0]!;
const object = async (id: string) => (await withContext(rt.services.db, { scope: 'system' }, (tx) => tx.select().from(storedObjects).where(eq(storedObjects.id, id))))[0]!;
const webm = (tag: string) => Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from(`${tag}-opus-frames-`.repeat(200))]);

describe('voice transcription in the worker (HMAC speech service)', () => {
  it('scan → encrypted → ready hook → signed call → encrypted transcript, metered, audio deleted', async () => {
    speech.answer = { status: 200, body: { text: 'Aplicado toxina A, quatro unidades na glabela.', language: 'pt', languageProbability: 0.98, durationSeconds: 12.4, speechSeconds: 11, segments: [{ id: 0, start: 0, end: 12.4, text: 'Aplicado toxina A, quatro unidades na glabela.' }], model: 'whisper-small', processingMs: 900 } };
    const audio = webm('one');
    const s = await stageDictation(audio);
    const done = await until(async () => {
      const x = await segment(s.segmentId);
      return x.status === 'transcribed' && x.audioDeletedAt ? x : null;
    });
    // The speech service received the plaintext audio, signed, on the language path.
    expect(speech.received.at(-1)).toEqual({ path: '/v1/transcriptions/pt-BR', bytes: audio.length, sha: s.hash, contentType: 'audio/webm' });
    expect(done).toMatchObject({ language: 'pt', durationSeconds: '12.40', model: 'whisper-small', audioSha256: s.hash, audioByteSize: audio.length, audioContentType: 'audio/webm', meteredKey: `speech:${s.segmentId}` });
    expect(done.transcriptCiphertext).toMatch(/^v1\./);
    const o = await object(s.objectId);
    expect(o.deletedAt).not.toBeNull();
    expect(o.deletionReason).toBe('transient_audio_processed');
    expect(await rt.services.storage.head(o.objectKey)).toBeNull();
    const ledger = await withContext(rt.services.db, { scope: 'system' }, (tx) => tx.execute<{ quantity: number }>(sql`select quantity from spend_ledger where idempotency_key = ${`speech:${s.segmentId}`}`));
    expect(ledger.rows).toEqual([{ quantity: 13 }]);
    const [d] = await withContext(rt.services.db, { scope: 'system' }, (tx) => tx.select().from(voiceDictations).where(eq(voiceDictations.id, s.dictationId)));
    expect(d!.audioSeconds).toBe('12.40');
    expect(d!.transcriptCiphertext).not.toContain('toxina');
  });

  it('audio the service cannot read fails for good and is deleted; nothing is metered', async () => {
    speech.answer = { status: 422, body: { error: { code: 'audio_unreadable', message: 'x', details: {}, requestId: 'r' } } };
    const s = await stageDictation(webm('two'));
    const failed = await until(async () => {
      const x = await segment(s.segmentId);
      return x.status === 'failed' && x.audioDeletedAt ? x : null;
    });
    expect(failed.failureCode).toBe('audio_unreadable');
    const ledger = await withContext(rt.services.db, { scope: 'system' }, (tx) => tx.execute(sql`select 1 from spend_ledger where idempotency_key = ${`speech:${s.segmentId}`}`));
    expect(ledger.rows).toEqual([]);
  });
});

describe('the speech client', () => {
  it('signs every request (the fake service refuses replays and wrong keys)', async () => {
    const config = speechConfigFromEnv({ SPEECH_URL: process.env.SPEECH_URL, SPEECH_HMAC_KEY: KEY })!;
    speech.answer = { status: 200, body: { text: 'ok', language: 'pt', languageProbability: 1, durationSeconds: 1, speechSeconds: 1, segments: [], model: 'm', processingMs: 1 } };
    const client = new HttpSpeechClient(config);
    expect((await client.transcribe(Buffer.from('abc'), { language: 'en', contentType: 'audio/ogg' })).text).toBe('ok');
    expect(speech.received.at(-1)!.path).toBe('/v1/transcriptions/en');
    // A fixed clock replays the same signature: refused (retryable on our side: clock or key problem).
    const frozen = new HttpSpeechClient(config, fetch, () => 1_700_000_000_000);
    await expect(frozen.transcribe(Buffer.from('abc'), { language: 'pt-BR', contentType: 'audio/webm' })).rejects.toMatchObject({ code: 'signature_expired', status: 401 });
    const wrong = new HttpSpeechClient({ ...config, key: 'another-key-that-is-long-enough-0123456789' });
    await expect(wrong.transcribe(Buffer.from('abc'), { language: 'pt-BR', contentType: 'audio/webm' })).rejects.toMatchObject({ code: 'invalid_signature' });
    const down = new HttpSpeechClient({ ...config, url: 'http://127.0.0.1:9' });
    const err = await down.transcribe(Buffer.from('abc'), { language: 'pt-BR', contentType: 'audio/webm' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SpeechServiceError);
    expect(err).toMatchObject({ code: 'unreachable', retryable: true });
  });

  it('configuration: required in production, validated everywhere', () => {
    expect(speechConfigFromEnv({})).toBeNull();
    expect(() => speechConfigFromEnv({ SPEECH_URL: 'http://speech:8090', SPEECH_HMAC_KEY: 'short' })).toThrow(/32/);
    expect(() => speechConfigFromEnv({ SPEECH_URL: 'ftp://x', SPEECH_HMAC_KEY: KEY })).toThrow(/http/);
    expect(speechConfigFromEnv({ SPEECH_URL: 'http://speech:8090/', SPEECH_HMAC_KEY: KEY })).toEqual({ url: 'http://speech:8090', key: KEY, timeoutMs: 600_000 });
    expect(() => speechClientFromEnv({ NODE_ENV: 'production' })).toThrow(/SPEECH_URL/);
    expect(speechClientFromEnv({ NODE_ENV: 'development' })).toBeTruthy();
  });

  it('the emergency escalation handler stops for unknown incidents', async () => {
    const out = await emergencyEscalateHandler({ data: { incidentId: newId(), level: 1, organizationId: orgId }, services: rt.services } as never);
    expect(out).toEqual({ status: 'stopped', userIds: [] });
  });
});
