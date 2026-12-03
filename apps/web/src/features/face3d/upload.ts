import type { ApiClient } from '@af/sdk';
import { sha256Hex, sha256OfBlob } from './uploadHash';

/**
 * Typed resumable-upload client for Build 2's protocol (packages/core/src/domain/uploads.ts, the same protocol as
 * the iPhone app's UploadService), used by the 3D-from-photos flow, the standardized photos and the AR mirror's
 * explanation videos:
 *
 * 1. the whole-file SHA-256 (WebCrypto, or streamed for large files);
 * 2. `POST /uploads` → upload id, part size and count (the server decides the part size);
 * 3. each part `PUT /uploads/{id}/parts/{n}` with its own SHA-256 (`X-Content-SHA256`), retried with exponential
 *    backoff on network errors, timeouts, rate limits and server errors; a part that arrived damaged
 *    (`checksum_mismatch`) is sent again;
 * 4. `POST /uploads/{id}/complete` with every part's receipt → the stored object's id.
 *
 * An upload that expired or failed its whole-file check is started over once. A previous upload can be resumed
 * (`resume`): the parts the server already holds with the same checksum are not sent again.
 */

export interface UploadReceipt {
  readonly partNumber: number;
  readonly etag: string;
  readonly sha256: string;
}

export interface UploadSession {
  readonly uploadId: string;
  readonly partSize: number;
  readonly partCount: number;
  readonly expiresAt: string;
}

export interface CreateUploadInput {
  readonly kind: string;
  readonly patientId: string | null;
  readonly sessionId: string | null;
  readonly contentType: string;
  readonly byteSize: number;
  readonly sha256: string;
  readonly metadata: Readonly<Record<string, string>>;
}

export interface UploadedObject {
  readonly objectId: string;
  readonly kind: string;
  readonly byteSize: number;
}

/** The four calls of the protocol (the SDK transport in the app; a fake in the tests). */
export interface UploadTransport {
  create(input: CreateUploadInput): Promise<UploadSession>;
  status(uploadId: string): Promise<{ state: 'open' | 'completed' | 'expired'; receivedParts: readonly UploadReceipt[] }>;
  putPart(uploadId: string, partNumber: number, body: Uint8Array, sha256: string, signal?: AbortSignal): Promise<UploadReceipt>;
  complete(uploadId: string, parts: readonly UploadReceipt[]): Promise<UploadedObject>;
}

export type UploadPhase = 'hashing' | 'uploading' | 'completing';

export interface UploadProgress {
  readonly phase: UploadPhase;
  readonly uploadedBytes: number;
  readonly totalBytes: number;
  /** 0–1 over the whole upload (hashing counts for a small share). */
  readonly fraction: number;
}

export interface UploadOptions {
  /** File kind of the platform's catalogue (`patient_photo`, `explanation_video`…). */
  readonly kind: string;
  readonly patientId?: string | null;
  readonly sessionId?: string | null;
  /** Defaults to the blob's own type (without parameters such as codecs). */
  readonly contentType?: string;
  readonly metadata?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: UploadProgress) => void;
  /** Called once the server opened the upload (keep it to resume after a reload or a lost connection). */
  readonly onSession?: (session: UploadSession & { readonly sha256: string }) => void;
  /** An earlier upload of the same file. */
  readonly resume?: UploadSession | null;
  /** Attempts per part (and per protocol call). Default 5. */
  readonly maxAttempts?: number;
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** Share of the progress bar used by hashing the whole file. */
const HASH_SHARE = 0.05;

/** HTTP status and API error code of a failed call (ApiError, or a fetch failure without a status). */
export function failureOf(error: unknown): { status: number; code: string | null } {
  const e = error as { status?: unknown; code?: unknown; name?: unknown } | null;
  const status = typeof e?.status === 'number' ? e.status : 0;
  const code = typeof e?.code === 'string' ? e.code : null;
  return { status, code };
}

/** Whether repeating the same request can succeed (network loss, timeout, rate limit, server error). */
export function isRetryable(error: unknown): boolean {
  if (isAbort(error)) return false;
  const { status, code } = failureOf(error);
  if (code === 'checksum_mismatch') return true;
  if (status === 0) return true;
  return status === 408 || status === 429 || status >= 500;
}

function isAbort(error: unknown): boolean {
  return (error as { name?: unknown } | null)?.name === 'AbortError';
}

/** Backoff before attempt `n + 1` (n ≥ 1): 1 s, 2 s, 4 s, 8 s… capped at 30 s, with ±20 % jitter. */
export function backoffMs(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(30_000, 1000 * 2 ** (attempt - 1));
  return Math.round(base * (0.8 + random() * 0.4));
}

function abortReason(signal: AbortSignal | undefined): Error {
  return signal?.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError');
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortReason(signal));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortReason(signal));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** The declared content type: the media type without parameters ("video/webm;codecs=vp9" → "video/webm"). */
export function mediaType(type: string): string {
  return type.split(';')[0]!.trim().toLowerCase();
}

/** Byte range of part `n` (1-based). */
export function partRange(partNumber: number, partSize: number, byteSize: number): readonly [number, number] {
  const start = (partNumber - 1) * partSize;
  return [start, Math.min(byteSize, start + partSize)];
}

async function withRetries<T>(
  run: () => Promise<T>,
  attempts: number,
  sleep: NonNullable<UploadOptions['sleep']>,
  signal?: AbortSignal,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    signal?.throwIfAborted();
    try {
      return await run();
    } catch (error) {
      if (attempt >= attempts || !isRetryable(error)) throw error;
      await sleep(backoffMs(attempt), signal);
    }
  }
}

class RestartUpload extends Error {}

/**
 * Uploads a file through the resumable protocol and returns the stored object (its scan and processing continue
 * on the server: the object is `processing` until the worker made it available).
 */
export async function uploadBlob(blob: Blob, options: UploadOptions, transport: UploadTransport): Promise<UploadedObject> {
  const attempts = options.maxAttempts ?? 5;
  const sleep = options.sleep ?? defaultSleep;
  const signal = options.signal;
  const total = blob.size;
  if (total === 0) throw Object.assign(new Error('empty file'), { code: 'validation_failed', status: 400 });
  const report = (phase: UploadPhase, uploadedBytes: number, hashed = 1) =>
    options.onProgress?.({
      phase,
      uploadedBytes,
      totalBytes: total,
      fraction: HASH_SHARE * hashed + (1 - HASH_SHARE) * (uploadedBytes / total),
    });

  report('hashing', 0, 0);
  const sha256 = await sha256OfBlob(blob, {
    ...(signal ? { signal } : {}),
    onProgress: (f) => report('hashing', 0, f),
  });
  const contentType = mediaType(options.contentType ?? (blob.type || 'application/octet-stream'));

  const open = async (): Promise<UploadSession> => {
    const session = await withRetries(
      () =>
        transport.create({
          kind: options.kind,
          patientId: options.patientId ?? null,
          sessionId: options.sessionId ?? null,
          contentType,
          byteSize: total,
          sha256,
          metadata: options.metadata ?? {},
        }),
      attempts,
      sleep,
      signal,
    );
    options.onSession?.({ ...session, sha256 });
    return session;
  };

  let session = options.resume ?? null;
  let restarted = false;
  for (;;) {
    let held = new Map<number, UploadReceipt>();
    if (session) {
      const current = session;
      const status = await withRetries(() => transport.status(current.uploadId), attempts, sleep, signal).catch((error: unknown) => {
        // A resumed upload that is gone (not found, expired) simply starts over.
        if (failureOf(error).status === 404 || failureOf(error).status === 410) return null;
        throw error;
      });
      if (!status || status.state === 'expired') session = null;
      else held = new Map(status.receivedParts.map((r) => [r.partNumber, r]));
    }
    if (!session) session = await open();
    try {
      return await sendParts(blob, session, held, { attempts, sleep, signal, transport, report });
    } catch (error) {
      if (!(error instanceof RestartUpload) || restarted) throw error instanceof RestartUpload ? error.cause : error;
      restarted = true;
      session = null;
    }
  }
}

async function sendParts(
  blob: Blob,
  session: UploadSession,
  held: ReadonlyMap<number, UploadReceipt>,
  ctx: {
    attempts: number;
    sleep: NonNullable<UploadOptions['sleep']>;
    signal: AbortSignal | undefined;
    transport: UploadTransport;
    report: (phase: UploadPhase, uploadedBytes: number) => void;
  },
): Promise<UploadedObject> {
  const { transport, signal } = ctx;
  const receipts: UploadReceipt[] = [];
  let uploaded = 0;
  const restartOn = (error: unknown): never => {
    const { code, status } = failureOf(error);
    if (code === 'upload_expired' || status === 410) throw new RestartUpload('upload expired', { cause: error });
    throw error;
  };
  for (let n = 1; n <= session.partCount; n++) {
    signal?.throwIfAborted();
    const [start, end] = partRange(n, session.partSize, blob.size);
    const body = new Uint8Array(await blob.slice(start, end).arrayBuffer());
    const sha = await sha256Hex(body);
    const already = held.get(n);
    if (already && already.sha256.toLowerCase() === sha) {
      receipts.push(already);
    } else {
      const receipt = await withRetries(() => transport.putPart(session.uploadId, n, body, sha, signal), ctx.attempts, ctx.sleep, signal).catch(restartOn);
      receipts.push(receipt);
    }
    uploaded += end - start;
    ctx.report('uploading', uploaded);
  }
  ctx.report('completing', uploaded);
  return withRetries(() => transport.complete(session.uploadId, receipts), ctx.attempts, ctx.sleep, signal).catch((error: unknown) => {
    // The whole-file check failed on the server: that upload is dead, start a new one.
    if (failureOf(error).code === 'checksum_mismatch') throw new RestartUpload('whole-file checksum mismatch', { cause: error });
    return restartOn(error);
  });
}

type Call = <T>(fn: (api: ApiClient) => Promise<{ data?: T; error?: unknown; response: Response }>) => Promise<T>;

/** The transport over the typed SDK (`useApi().call`: CSRF, tenant headers and step-up included). */
export function apiUploadTransport(call: Call): UploadTransport {
  return {
    create: (input) =>
      call((api) =>
        api.POST('/uploads', {
          body: {
            kind: input.kind,
            ...(input.patientId ? { patientId: input.patientId } : {}),
            ...(input.sessionId ? { sessionId: input.sessionId } : {}),
            contentType: input.contentType,
            byteSize: input.byteSize,
            sha256: input.sha256,
            metadata: { ...input.metadata },
          },
        }),
      ),
    status: (uploadId) => call((api) => api.GET('/uploads/{uploadId}', { params: { path: { uploadId } } })),
    putPart: (uploadId, partNumber, body, sha256, signal) =>
      call((api) =>
        api.PUT('/uploads/{uploadId}/parts/{partNumber}', {
          params: { path: { uploadId, partNumber }, header: { 'X-Content-SHA256': sha256 } },
          // Raw bytes: the SDK would otherwise serialise the body as JSON.
          body: body as unknown as string,
          bodySerializer: (raw: unknown) => raw,
          headers: { 'Content-Type': 'application/octet-stream' },
          ...(signal ? { signal } : {}),
        }),
      ),
    complete: (uploadId, parts) =>
      call((api) =>
        api.POST('/uploads/{uploadId}/complete', {
          params: { path: { uploadId } },
          body: { parts: parts.map((p) => ({ partNumber: p.partNumber, etag: p.etag, sha256: p.sha256 })) },
        }),
      ),
  };
}
