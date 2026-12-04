import type { ApiClient } from '@af/sdk';

/**
 * The Founder's resumable upload of a licensed pack (platform files up to 1 GB): the server fixes the part
 * size; each part travels with its SHA-256 (WebCrypto) and is retried with backoff; the server assembles the
 * parts, hashes the whole file and encrypts it.
 */
export type PackKind = 'anatomy' | 'builtin_head' | 'ar_layer';

export function packTargets(kind: PackKind): string[] {
  if (kind === 'anatomy') return ['anatomy'];
  if (kind === 'builtin_head') return ['model_female', 'model_male'];
  return ['arkit_face_v1:muscles'];
}

export async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

type Call = <T>(fn: (api: ApiClient) => Promise<{ data?: T; error?: unknown; response: Response }>) => Promise<T>;

export interface UploadPackOptions {
  readonly call: Call;
  readonly file: Blob & { name?: string };
  readonly kind: PackKind;
  readonly target: string;
  readonly licence?: { id: string; attribution: string; commercialUse: boolean };
  readonly onProgress?: (fraction: number) => void;
  /** Network-level put of one part (the SDK has no binary bodies); injectable for tests. */
  readonly putPart?: (packId: string, partNumber: number, body: ArrayBuffer, sha256: string) => Promise<void>;
  readonly csrfToken?: () => string | null;
  readonly sleep?: (ms: number) => Promise<void>;
}

function csrfFromCookie(): string | null {
  if (typeof document === 'undefined') return null;
  const m = /(?:^|;\s*)(?:__Host-)?af_csrf=([^;]+)/.exec(document.cookie);
  return m ? decodeURIComponent(m[1]!) : null;
}

async function defaultPutPart(packId: string, partNumber: number, body: ArrayBuffer, sha256: string, csrf: string | null): Promise<void> {
  const res = await fetch(`/v1/founder/face-packs/${packId}/parts/${partNumber}`, {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/octet-stream', 'x-content-sha256': sha256, ...(csrf ? { 'x-csrf-token': csrf } : {}) },
    body,
  });
  if (!res.ok) throw Object.assign(new Error(`part ${partNumber} failed (${res.status})`), { status: res.status });
}

export async function uploadPack(o: UploadPackOptions): Promise<{ id: string }> {
  const sleep = o.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const start = await o.call((api) =>
    api.POST('/founder/face-packs/uploads', {
      body: { kind: o.kind, target: o.target, fileName: o.file.name ?? `${o.target}.zip`, byteSize: o.file.size, ...(o.licence ? { licence: o.licence } : {}) },
    }),
  );
  const { partSize, partCount } = start;
  const packId = start.pack.id;
  const put = o.putPart ?? ((id, n, body, sha) => defaultPutPart(id, n, body, sha, (o.csrfToken ?? csrfFromCookie)()));
  for (let n = 1; n <= partCount; n++) {
    const body = await o.file.slice((n - 1) * partSize, Math.min(o.file.size, n * partSize)).arrayBuffer();
    const sha = await sha256Hex(body);
    for (let attempt = 1; ; attempt++) {
      try {
        await put(packId, n, body, sha);
        break;
      } catch (error) {
        const status = (error as { status?: number }).status ?? 0;
        if (attempt >= 5 || (status >= 400 && status < 500 && status !== 408 && status !== 429)) throw error;
        await sleep(Math.min(30_000, 1000 * 2 ** (attempt - 1)));
      }
    }
    o.onProgress?.(n / partCount);
  }
  return o.call((api) => api.POST('/founder/face-packs/{packId}/complete', { body: {}, params: { path: { packId } } }));
}
