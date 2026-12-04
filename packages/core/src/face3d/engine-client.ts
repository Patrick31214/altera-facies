import { createHash, createHmac, randomBytes } from 'node:crypto';

/**
 * Client of the face engine (services/face-engine), authenticated service-to-service exactly as
 * docs/brief/contracts.md §4: X-AF-Timestamp (unix seconds) and X-AF-Signature = lowercase hex
 * HMAC-SHA256(FACE_ENGINE_HMAC_KEY, timestamp + "\n" + METHOD + "\n" + path + "\n" + hex(sha256(body))).
 *
 * The engine rejects a signature it has already seen inside its window, so the client never sends the same
 * (timestamp, method, path, body) twice: an identical request within the same second waits for the next one.
 */

export type EngineSource = 'patient_photos' | 'patient_scan' | 'model_female' | 'model_male';
export type EngineJobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface EngineJobView {
  readonly jobId: string;
  readonly orgId: string;
  readonly source: EngineSource;
  readonly status: EngineJobStatus;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly progress: { readonly stage: string; readonly fraction: number };
  readonly error: { readonly code: string; readonly message: string; readonly details: Record<string, unknown> } | null;
  readonly usage: { readonly cpuSeconds: number; readonly wallSeconds: number } | null;
  readonly resultExpired: boolean;
}

export interface EngineFileEntry {
  readonly name: string;
  readonly size: number;
  readonly sha256: string;
  readonly contentType: string;
}

export interface EngineResult {
  readonly jobId: string;
  readonly files: readonly EngineFileEntry[];
  readonly result: Record<string, unknown>;
}

export interface EngineLayerStatus {
  readonly id: string;
  readonly label: string;
  readonly status: 'available' | 'installed' | 'not_installed' | 'incompatible';
}

export interface EngineBuiltinModel {
  readonly id: 'model_female' | 'model_male';
  readonly label: string;
  readonly status: 'installed' | 'not_installed';
}

export interface EngineFile {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly contentType: string;
}

export interface PackReport {
  readonly kind: 'anatomy' | 'builtin_head';
  readonly ok: boolean;
  readonly packId?: string;
  readonly headId?: string;
  readonly packVersion?: string;
  readonly vendor?: string;
  readonly licence?: Record<string, unknown>;
  readonly commercialUse?: boolean;
  readonly template?: { readonly model?: string; readonly sha256?: string; readonly matches?: boolean };
  readonly files?: readonly { readonly path: string; readonly sha256: string; readonly size: number; readonly ok: boolean }[];
  readonly layers?: readonly string[];
  readonly problems?: readonly { readonly code: string; readonly message: string }[];
  readonly installed?: boolean;
  readonly sha256?: string;
}

export class FaceEngineError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'FaceEngineError';
  }

  /** Worth retrying later: the engine is down, paused, overloaded or restarting. */
  get retryable(): boolean {
    return this.status === 0 || this.status === 429 || this.status === 503 || this.status >= 500;
  }
}

export interface FaceEngineClientOptions {
  /** e.g. http://face-engine:8080 (no trailing slash needed). */
  readonly baseUrl: string;
  readonly hmacKey: string;
  readonly timeoutMs?: number;
  readonly fetch?: typeof fetch;
  /** Unix milliseconds (tests). */
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

/** The contract §4 signature (exported for tests and tools). */
export function signRequest(key: string, timestamp: string, method: string, path: string, body: Uint8Array): string {
  const bodyHash = createHash('sha256').update(body).digest('hex');
  return createHmac('sha256', Buffer.from(key, 'utf8')).update(`${timestamp}\n${method.toUpperCase()}\n${path}\n${bodyHash}`).digest('hex');
}

/** A multipart/form-data body built in memory so the exact bytes are signed. */
export function multipartBody(fields: Record<string, string>, files: Record<string, EngineFile>): { body: Uint8Array; contentType: string } {
  const boundary = `----af${randomBytes(16).toString('hex')}`;
  const parts: Buffer[] = [];
  const safe = (v: string) => v.replace(/["\r\n]/g, '_');
  for (const [name, value] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${safe(name)}"\r\n\r\n${value}\r\n`, 'utf8'));
  }
  for (const [name, file] of Object.entries(files)) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${safe(name)}"; filename="${safe(file.name)}"\r\nContent-Type: ${safe(file.contentType)}\r\n\r\n`,
        'utf8',
      ),
      Buffer.from(file.bytes.buffer, file.bytes.byteOffset, file.bytes.byteLength),
      Buffer.from('\r\n', 'utf8'),
    );
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return { body: new Uint8Array(Buffer.concat(parts)), contentType: `multipart/form-data; boundary=${boundary}` };
}

interface RequestOptions {
  readonly method: 'GET' | 'POST' | 'PUT';
  readonly path: string;
  readonly body?: Uint8Array;
  readonly contentType?: string;
  readonly orgId?: string;
  readonly idempotencyKey?: string;
  readonly headers?: Record<string, string>;
  readonly locale?: string;
  readonly timeoutMs?: number;
}

export class FaceEngineClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  /** Signatures sent recently (signature → expiry ms): never send one twice. */
  private readonly sent = new Map<string, number>();

  constructor(private readonly options: FaceEngineClientOptions) {
    if (Buffer.byteLength(options.hmacKey, 'utf8') < 32) throw new Error('FACE_ENGINE_HMAC_KEY must be at least 32 bytes');
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.fetchImpl = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private async signed(method: string, path: string, body: Uint8Array): Promise<{ timestamp: string; signature: string }> {
    for (;;) {
      const nowMs = this.now();
      for (const [sig, exp] of this.sent) if (exp <= nowMs) this.sent.delete(sig);
      const timestamp = String(Math.floor(nowMs / 1000));
      const signature = signRequest(this.options.hmacKey, timestamp, method, path, body);
      if (!this.sent.has(signature)) {
        this.sent.set(signature, nowMs + 10 * 60_000);
        return { timestamp, signature };
      }
      await this.sleep(1000 - (nowMs % 1000) + 5);
    }
  }

  private async raw(opts: RequestOptions): Promise<Response> {
    if (opts.path.includes('?')) throw new Error('the face engine refuses query strings (they are not signed)');
    const body = opts.body ?? new Uint8Array(0);
    const { timestamp, signature } = await this.signed(opts.method, opts.path, body);
    const headers: Record<string, string> = {
      'x-af-timestamp': timestamp,
      'x-af-signature': signature,
      'accept-language': opts.locale ?? 'pt-BR',
      ...(opts.contentType ? { 'content-type': opts.contentType } : {}),
      ...(opts.orgId ? { 'x-org-id': opts.orgId } : {}),
      ...(opts.idempotencyKey ? { 'idempotency-key': opts.idempotencyKey } : {}),
      ...opts.headers,
    };
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${opts.path}`, {
        method: opts.method,
        headers,
        body: opts.method === 'GET' ? undefined : Buffer.from(body.buffer, body.byteOffset, body.byteLength),
        signal: AbortSignal.timeout(opts.timeoutMs ?? this.options.timeoutMs ?? 30_000),
      });
    } catch (error) {
      throw new FaceEngineError(0, 'engine_unreachable', error instanceof Error ? error.message : String(error));
    }
    if (!response.ok) {
      let code = 'engine_error';
      let message = `face engine answered ${response.status}`;
      let details: Record<string, unknown> = {};
      try {
        const parsed = (await response.json()) as { error?: { code?: string; message?: string; details?: Record<string, unknown> } };
        code = parsed.error?.code ?? code;
        message = parsed.error?.message ?? message;
        details = parsed.error?.details ?? {};
      } catch {
        // Not JSON (proxy error page): keep the generic code.
      }
      throw new FaceEngineError(response.status, code, message, details);
    }
    return response;
  }

  private async json<T>(opts: RequestOptions): Promise<T> {
    return (await (await this.raw(opts)).json()) as T;
  }

  private async bytes(opts: RequestOptions): Promise<{ bytes: Uint8Array; contentType: string; etag: string | null }> {
    const res = await this.raw(opts);
    return { bytes: new Uint8Array(await res.arrayBuffer()), contentType: res.headers.get('content-type') ?? 'application/octet-stream', etag: res.headers.get('etag') };
  }

  // ── Reconstructions ───────────────────────────────────────────────────────────────
  async submit(input: {
    orgId: string;
    source: EngineSource;
    files: Partial<Record<'front' | 'left' | 'right' | 'scan', EngineFile>>;
    idempotencyKey: string;
    locale?: string;
  }): Promise<EngineJobView> {
    const files = Object.fromEntries(Object.entries(input.files).filter(([, f]) => f)) as Record<string, EngineFile>;
    const { body, contentType } = multipartBody({ orgId: input.orgId, source: input.source }, files);
    return this.json({ method: 'POST', path: '/v1/reconstructions', body, contentType, idempotencyKey: input.idempotencyKey, locale: input.locale, timeoutMs: 120_000 });
  }

  status(jobId: string, orgId: string): Promise<EngineJobView> {
    return this.json({ method: 'GET', path: `/v1/reconstructions/${encodeURIComponent(jobId)}`, orgId });
  }

  result(jobId: string, orgId: string): Promise<EngineResult> {
    return this.json({ method: 'GET', path: `/v1/reconstructions/${encodeURIComponent(jobId)}/result`, orgId });
  }

  /** One output file; the bytes are checked against the engine's SHA-256 (ETag). */
  async file(jobId: string, orgId: string, name: string): Promise<{ bytes: Uint8Array; contentType: string; sha256: string }> {
    const path = `/v1/reconstructions/${encodeURIComponent(jobId)}/files/${name.split('/').map(encodeURIComponent).join('/')}`;
    const { bytes, contentType, etag } = await this.bytes({ method: 'GET', path, orgId, timeoutMs: 120_000 });
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const expected = etag?.replace(/^W\//, '').replace(/"/g, '');
    if (expected && expected !== sha256) throw new FaceEngineError(502, 'engine_file_corrupt', `checksum mismatch for ${name}`);
    return { bytes, contentType, sha256 };
  }

  cancel(jobId: string, orgId: string): Promise<EngineJobView> {
    return this.json({ method: 'POST', path: `/v1/reconstructions/${encodeURIComponent(jobId)}/cancel`, orgId });
  }

  // ── Catalogue and administration ──────────────────────────────────────────────────
  layers(): Promise<{ items: EngineLayerStatus[]; pack: Record<string, unknown> | null }> {
    return this.json({ method: 'GET', path: '/v1/anatomy/layers' });
  }

  builtinModels(): Promise<{ items: EngineBuiltinModel[] }> {
    return this.json({ method: 'GET', path: '/v1/builtin-models' });
  }

  info(): Promise<Record<string, unknown> & { intakePaused: boolean; queue: Record<string, number> }> {
    return this.json({ method: 'GET', path: '/v1/engine' });
  }

  setIntake(paused: boolean): Promise<{ paused: boolean }> {
    return this.json({ method: 'POST', path: '/v1/admin/intake', body: new TextEncoder().encode(JSON.stringify({ paused })), contentType: 'application/json' });
  }

  cancelAll(): Promise<{ cancelled: number }> {
    return this.json({ method: 'POST', path: '/v1/admin/cancel-all' });
  }

  verifyPack(kind: 'anatomy' | 'builtin_head', zip: Uint8Array): Promise<PackReport> {
    return this.json({ method: 'POST', path: '/v1/admin/packs/verify', body: zip, contentType: 'application/zip', headers: { 'x-pack-kind': kind }, timeoutMs: 600_000 });
  }

  installAnatomyPack(zip: Uint8Array): Promise<PackReport> {
    return this.json({ method: 'PUT', path: '/v1/admin/anatomy-pack', body: zip, contentType: 'application/zip', timeoutMs: 600_000 });
  }

  installBuiltinHead(modelId: 'model_female' | 'model_male', zip: Uint8Array): Promise<PackReport> {
    return this.json({ method: 'PUT', path: `/v1/admin/builtin-heads/${modelId}`, body: zip, contentType: 'application/zip', timeoutMs: 600_000 });
  }

  retireAnatomyPack(): Promise<Record<string, unknown>> {
    return this.json({ method: 'POST', path: '/v1/admin/anatomy-pack/retire' });
  }

  retireBuiltinHead(modelId: 'model_female' | 'model_male'): Promise<Record<string, unknown>> {
    return this.json({ method: 'POST', path: `/v1/admin/builtin-heads/${modelId}/retire` });
  }

  /** The web AR texture pack of one installed anatomy layer (MediaPipe canonical-face UV layout). */
  async arPack(layerId: string): Promise<{ bytes: Uint8Array; sha256: string }> {
    const { bytes } = await this.bytes({ method: 'GET', path: `/v1/anatomy/ar-packs/mediapipe_face_v1/${encodeURIComponent(layerId)}`, timeoutMs: 600_000 });
    return { bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
  }

  // ── Photo AI and Face AI (synchronous) ────────────────────────────────────────────
  photoAnalysis(input: { orgId: string; view: string; photo: EngineFile; locale?: string }): Promise<Record<string, unknown>> {
    const { body, contentType } = multipartBody({ orgId: input.orgId, view: input.view }, { photo: input.photo });
    return this.json({ method: 'POST', path: '/v1/photo-analysis', body, contentType, locale: input.locale, timeoutMs: 60_000 });
  }

  wrinkleAnalysis(input: { orgId: string; photos: Partial<Record<'neutral' | 'frown' | 'raise_brows' | 'smile' | 'squint', EngineFile>>; locale?: string }): Promise<Record<string, unknown>> {
    const files = Object.fromEntries(Object.entries(input.photos).filter(([, f]) => f)) as Record<string, EngineFile>;
    const { body, contentType } = multipartBody({ orgId: input.orgId }, files);
    return this.json({ method: 'POST', path: '/v1/wrinkle-analysis', body, contentType, locale: input.locale, timeoutMs: 120_000 });
  }
}
