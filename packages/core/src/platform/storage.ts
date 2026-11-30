import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';

/**
 * S3-compatible object storage (MinIO in development, CI and on the test server; a managed
 * S3-compatible service in production). Every bucket is private; nothing is ever public.
 * Implementations: `S3ObjectStorage` (@af/platform) and `MemoryObjectStorage` (tests).
 */
export interface ObjectStorage {
  /** Stores bytes under `key` (server-side encryption at rest is applied by the adapter). */
  put(key: string, body: Buffer, opts: { readonly contentType: string }): Promise<{ readonly etag: string }>;
  /** Streams bytes of any size (multipart under the hood). */
  putStream(key: string, body: Readable, opts: { readonly contentType: string }): Promise<{ readonly etag: string; readonly byteSize: number }>;
  get(key: string): Promise<Readable>;
  getBuffer(key: string): Promise<Buffer>;
  head(key: string): Promise<{ readonly byteSize: number; readonly etag: string } | null>;
  /**
   * Removes a transient blob (upload staging parts, processed audio). Business records are
   * never hard-deleted (law 3): their rows are soft-deleted and their bytes kept.
   */
  deleteTransient(key: string): Promise<void>;
}

/** In-memory storage for unit tests and tools. Same semantics as S3 for what the app uses. */
export class MemoryObjectStorage implements ObjectStorage {
  readonly objects = new Map<string, { body: Buffer; contentType: string }>();

  put(key: string, body: Buffer, opts: { contentType: string }) {
    this.objects.set(key, { body: Buffer.from(body), contentType: opts.contentType });
    return Promise.resolve({ etag: etagOf(body) });
  }

  async putStream(key: string, body: Readable, opts: { contentType: string }) {
    const chunks: Buffer[] = [];
    for await (const chunk of body) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
    const buf = Buffer.concat(chunks);
    this.objects.set(key, { body: buf, contentType: opts.contentType });
    return { etag: etagOf(buf), byteSize: buf.length };
  }

  async get(key: string): Promise<Readable> {
    const { Readable: R } = await import('node:stream');
    return R.from([await this.getBuffer(key)]);
  }

  getBuffer(key: string): Promise<Buffer> {
    const o = this.objects.get(key);
    if (!o) return Promise.reject(Object.assign(new Error(`no such key ${key}`), { code: 'NoSuchKey' }));
    return Promise.resolve(Buffer.from(o.body));
  }

  head(key: string) {
    const o = this.objects.get(key);
    return Promise.resolve(o ? { byteSize: o.body.length, etag: etagOf(o.body) } : null);
  }

  deleteTransient(key: string) {
    this.objects.delete(key);
    return Promise.resolve();
  }
}

function etagOf(body: Buffer): string {
  // Same shape as S3's single-part ETag; integrity always uses SHA-256, never this value.
  return `"${createHash('md5').update(body).digest('hex')}"`;
}
