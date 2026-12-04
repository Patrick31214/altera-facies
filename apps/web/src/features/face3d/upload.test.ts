import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  backoffMs,
  isRetryable,
  mediaType,
  partRange,
  uploadBlob,
  type CreateUploadInput,
  type UploadProgress,
  type UploadReceipt,
  type UploadTransport,
} from './upload';
import { Sha256, sha256Hex, sha256OfBlob, WHOLE_FILE_IN_MEMORY_MAX } from './uploadHash';

const hex = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

describe('Sha256 (streaming)', () => {
  it('matches node:crypto for sizes around the block boundaries', () => {
    for (const size of [0, 1, 55, 56, 63, 64, 65, 119, 120, 127, 128, 1000, 4099]) {
      const data = new Uint8Array(randomBytes(size));
      expect(new Sha256().update(data).hex(), `size ${size}`).toBe(hex(data));
    }
  });

  it('gives the same digest however the data is split', () => {
    const data = new Uint8Array(randomBytes(10_000));
    const h = new Sha256();
    for (const [a, b] of [
      [0, 1],
      [1, 70],
      [70, 64 * 3],
      [64 * 3, 5000],
      [5000, 10_000],
    ] as const)
      h.update(data.subarray(a, b));
    expect(h.hex()).toBe(hex(data));
  });

  it('known vector: "abc"', () => {
    expect(new Sha256().update(new TextEncoder().encode('abc')).hex()).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('WebCrypto helper and the blob hasher agree with node:crypto', async () => {
    const data = new Uint8Array(randomBytes(3000));
    expect(await sha256Hex(data)).toBe(hex(data));
    expect(await sha256OfBlob(new Blob([data]))).toBe(hex(data));
  });

  it('streams files larger than the in-memory limit', async () => {
    const data = new Uint8Array(WHOLE_FILE_IN_MEMORY_MAX + 12_345);
    for (let i = 0; i < data.length; i += 4096) data[i] = i % 251;
    const seen: number[] = [];
    expect(await sha256OfBlob(new Blob([data]), { onProgress: (f) => seen.push(f) })).toBe(hex(data));
    expect(seen.length).toBeGreaterThan(1);
    expect(seen[seen.length - 1]).toBe(1);
  }, 30_000);
});

describe('helpers', () => {
  it('media type without parameters', () => {
    expect(mediaType('video/webm;codecs=vp9,opus')).toBe('video/webm');
    expect(mediaType('IMAGE/JPEG')).toBe('image/jpeg');
  });

  it('part ranges cover the file exactly', () => {
    expect(partRange(1, 10, 25)).toEqual([0, 10]);
    expect(partRange(3, 10, 25)).toEqual([20, 25]);
  });

  it('retries network errors, timeouts, rate limits, server errors and damaged parts only', () => {
    expect(isRetryable(new TypeError('Failed to fetch'))).toBe(true);
    expect(isRetryable({ status: 503, code: 'internal_error' })).toBe(true);
    expect(isRetryable({ status: 429, code: 'rate_limited' })).toBe(true);
    expect(isRetryable({ status: 400, code: 'checksum_mismatch' })).toBe(true);
    expect(isRetryable({ status: 409, code: 'consent_required' })).toBe(false);
    expect(isRetryable({ status: 403, code: 'permission_denied' })).toBe(false);
    expect(isRetryable(new DOMException('stop', 'AbortError'))).toBe(false);
  });

  it('backoff doubles and is capped', () => {
    const mid = () => 0.5;
    expect(backoffMs(1, mid)).toBe(1000);
    expect(backoffMs(2, mid)).toBe(2000);
    expect(backoffMs(10, mid)).toBe(30_000);
  });
});

/** A failed call as the SDK reports it (ApiError has a status and a code). */
const apiFailure = (status: number, code: string) => Object.assign(new Error(code), { status, code });
const asError = (f: unknown): Error => (f instanceof Error ? f : Object.assign(new Error('failure'), f));

/** An in-memory server of the protocol, with scripted failures. */
class FakeServer implements UploadTransport {
  readonly uploads = new Map<string, { input: CreateUploadInput; parts: Map<number, Uint8Array>; state: 'open' | 'completed' | 'expired' }>();
  readonly puts: { uploadId: string; partNumber: number }[] = [];
  readonly creates: CreateUploadInput[] = [];
  failPut: ((uploadId: string, partNumber: number, attempt: number) => unknown) | null = null;
  failComplete: ((uploadId: string) => unknown) | null = null;
  private attempts = new Map<string, number>();
  private next = 0;
  constructor(readonly partSize: number) {}

  create(input: CreateUploadInput) {
    this.creates.push(input);
    const uploadId = `u${++this.next}`;
    this.uploads.set(uploadId, { input, parts: new Map(), state: 'open' });
    return Promise.resolve({ uploadId, partSize: this.partSize, partCount: Math.max(1, Math.ceil(input.byteSize / this.partSize)), expiresAt: '2026-12-01T00:00:00Z' });
  }

  status(uploadId: string) {
    const u = this.uploads.get(uploadId);
    if (!u) return Promise.reject(apiFailure(404, 'not_found'));
    return Promise.resolve({
      state: u.state,
      receivedParts: [...u.parts].map(([n, b]) => ({ partNumber: n, etag: `e${n}`, sha256: hex(b) })),
    });
  }

  putPart(uploadId: string, partNumber: number, body: Uint8Array, sha256: string): Promise<UploadReceipt> {
    const key = `${uploadId}:${partNumber}`;
    const attempt = (this.attempts.get(key) ?? 0) + 1;
    this.attempts.set(key, attempt);
    this.puts.push({ uploadId, partNumber });
    const failure = this.failPut?.(uploadId, partNumber, attempt);
    if (failure) return Promise.reject(asError(failure));
    const u = this.uploads.get(uploadId)!;
    if (u.state !== 'open') return Promise.reject(apiFailure(410, 'upload_expired'));
    if (hex(body) !== sha256) return Promise.reject(apiFailure(400, 'checksum_mismatch'));
    u.parts.set(partNumber, body.slice());
    return Promise.resolve({ partNumber, etag: `e${partNumber}`, sha256 });
  }

  complete(uploadId: string, parts: readonly UploadReceipt[]) {
    const failure = this.failComplete?.(uploadId);
    if (failure) return Promise.reject(asError(failure));
    const u = this.uploads.get(uploadId)!;
    const ordered = [...u.parts.keys()].sort((a, b) => a - b).map((n) => u.parts.get(n)!);
    const whole = new Uint8Array(ordered.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of ordered) {
      whole.set(p, o);
      o += p.length;
    }
    if (parts.length !== Math.ceil(u.input.byteSize / this.partSize) || hex(whole) !== u.input.sha256)
      return Promise.reject(apiFailure(400, 'checksum_mismatch'));
    u.state = 'completed';
    return Promise.resolve({ objectId: `obj-${uploadId}`, kind: u.input.kind, byteSize: u.input.byteSize });
  }
}

const noSleep = () => Promise.resolve();

describe('uploadBlob', () => {
  const data = new Uint8Array(randomBytes(25));
  const blob = new Blob([data], { type: 'image/jpeg' });

  it('uploads every part with its checksum and completes', async () => {
    const server = new FakeServer(10);
    const progress: UploadProgress[] = [];
    const result = await uploadBlob(blob, { kind: 'patient_photo', patientId: 'p1', metadata: { view: 'front' }, onProgress: (p) => progress.push(p), sleep: noSleep }, server);
    expect(result).toEqual({ objectId: 'obj-u1', kind: 'patient_photo', byteSize: 25 });
    expect(server.creates[0]).toMatchObject({ kind: 'patient_photo', patientId: 'p1', contentType: 'image/jpeg', byteSize: 25, sha256: hex(data), metadata: { view: 'front' } });
    expect(server.puts.map((p) => p.partNumber)).toEqual([1, 2, 3]);
    expect(progress[progress.length - 1]).toMatchObject({ phase: 'completing', uploadedBytes: 25, fraction: 1 });
    expect(progress.map((p) => p.fraction)).toEqual([...progress.map((p) => p.fraction)].sort((a, b) => a - b));
  });

  it('retries a part after network errors and server errors', async () => {
    const server = new FakeServer(10);
    server.failPut = (_u, n, attempt) => (n === 2 && attempt <= 2 ? (attempt === 1 ? new TypeError('Failed to fetch') : { status: 502 }) : null);
    const result = await uploadBlob(blob, { kind: 'patient_photo', sleep: noSleep }, server);
    expect(result.objectId).toBe('obj-u1');
    expect(server.puts.filter((p) => p.partNumber === 2)).toHaveLength(3);
  });

  it('gives up after the attempts and surfaces the error', async () => {
    const server = new FakeServer(10);
    server.failPut = () => ({ status: 503, code: 'internal_error' });
    await expect(uploadBlob(blob, { kind: 'patient_photo', sleep: noSleep, maxAttempts: 3 }, server)).rejects.toMatchObject({ status: 503 });
    expect(server.puts).toHaveLength(3);
  });

  it('does not retry errors a retry cannot fix', async () => {
    const server = new FakeServer(10);
    server.failPut = () => ({ status: 409, code: 'consent_required' });
    await expect(uploadBlob(blob, { kind: 'patient_photo', sleep: noSleep }, server)).rejects.toMatchObject({ code: 'consent_required' });
    expect(server.puts).toHaveLength(1);
  });

  it('starts over once when the upload expired', async () => {
    const server = new FakeServer(10);
    server.failPut = (u) => (u === 'u1' ? { status: 410, code: 'upload_expired' } : null);
    const result = await uploadBlob(blob, { kind: 'patient_photo', sleep: noSleep }, server);
    expect(result.objectId).toBe('obj-u2');
    expect(server.creates).toHaveLength(2);
  });

  it('starts over once when the whole-file check fails on the server', async () => {
    const server = new FakeServer(10);
    server.failComplete = (u) => (u === 'u1' ? { status: 400, code: 'checksum_mismatch' } : null);
    expect((await uploadBlob(blob, { kind: 'patient_photo', sleep: noSleep }, server)).objectId).toBe('obj-u2');
  });

  it('resumes: parts the server already holds are not sent again', async () => {
    const server = new FakeServer(10);
    const sessions: string[] = [];
    server.failPut = (_u, n) => (n === 3 ? { status: 403, code: 'permission_denied' } : null);
    await expect(uploadBlob(blob, { kind: 'patient_photo', sleep: noSleep, onSession: (s) => sessions.push(s.uploadId) }, server)).rejects.toBeTruthy();
    server.failPut = null;
    const before = server.puts.length;
    const result = await uploadBlob(blob, { kind: 'patient_photo', sleep: noSleep, resume: { uploadId: sessions[0]!, partSize: 10, partCount: 3, expiresAt: '' } }, server);
    expect(result.objectId).toBe('obj-u1');
    expect(server.puts.slice(before).map((p) => p.partNumber)).toEqual([3]);
    expect(server.creates).toHaveLength(1);
  });

  it('a resumed upload that is gone starts a new one', async () => {
    const server = new FakeServer(10);
    const result = await uploadBlob(blob, { kind: 'patient_photo', sleep: noSleep, resume: { uploadId: 'missing', partSize: 10, partCount: 3, expiresAt: '' } }, server);
    expect(result.objectId).toBe('obj-u1');
  });

  it('stops when aborted', async () => {
    const server = new FakeServer(10);
    const controller = new AbortController();
    server.failPut = (_u, n) => {
      if (n === 1) controller.abort(new DOMException('cancelled', 'AbortError'));
      return null;
    };
    await expect(uploadBlob(blob, { kind: 'patient_photo', sleep: noSleep, signal: controller.signal }, server)).rejects.toMatchObject({ name: 'AbortError' });
    expect(server.puts).toHaveLength(1);
  });

  it('refuses an empty file', async () => {
    await expect(uploadBlob(new Blob([]), { kind: 'patient_photo' }, new FakeServer(10))).rejects.toMatchObject({ code: 'validation_failed' });
  });
});
