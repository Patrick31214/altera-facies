'use client';

import { ApiError } from '@af/sdk';

/**
 * The resumable upload protocol (the same as the iPhone app's UploadService): create with the whole
 * file's SHA-256, PUT each part as application/octet-stream with X-Content-SHA256, then complete with the
 * receipts. Used by Voice Clinic (dictation audio) and Emergency Assist (incident photos).
 */
export interface UploadTarget {
  readonly kind: 'voice_audio' | 'incident_photo';
  readonly contentType: string;
  readonly patientId?: string | null;
  readonly sessionId?: string | null;
  readonly metadata?: Record<string, string>;
}

export interface UploadHeaders {
  readonly orgId: string;
  readonly clinicId: string;
  readonly locale: string;
  readonly csrf: string | null;
}

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
export const sha256Hex = async (data: ArrayBuffer) => hex(await crypto.subtle.digest('SHA-256', data));

async function json<T>(res: Response): Promise<T> {
  const body = (await res.json().catch(() => null)) as unknown;
  if (!res.ok) throw new ApiError(res.status, body as never);
  return body as T;
}

export async function uploadBlob(blob: Blob, target: UploadTarget, h: UploadHeaders, onProgress?: (fraction: number) => void): Promise<{ objectId: string; byteSize: number }> {
  const bytes = await blob.arrayBuffer();
  const base = { 'x-org-id': h.orgId, 'x-clinic-id': h.clinicId, 'accept-language': h.locale, ...(h.csrf ? { 'x-csrf-token': h.csrf } : {}) };
  const created = await json<{ uploadId: string; partSize: number; partCount: number }>(
    await fetch('/v1/uploads', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { ...base, 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
      body: JSON.stringify({ kind: target.kind, contentType: target.contentType, byteSize: bytes.byteLength, sha256: await sha256Hex(bytes), patientId: target.patientId ?? null, sessionId: target.sessionId ?? null, metadata: target.metadata ?? {} }),
    }),
  );
  const parts: { partNumber: number; etag: string; sha256: string }[] = [];
  for (let n = 1; n <= created.partCount; n++) {
    const chunk = bytes.slice((n - 1) * created.partSize, n * created.partSize);
    parts.push(
      await json(
        await fetch(`/v1/uploads/${created.uploadId}/parts/${n}`, {
          method: 'PUT',
          credentials: 'same-origin',
          headers: { ...base, 'content-type': 'application/octet-stream', 'x-content-sha256': await sha256Hex(chunk) },
          body: chunk,
        }),
      ),
    );
    onProgress?.(n / created.partCount);
  }
  const done = await json<{ objectId: string; byteSize: number }>(
    await fetch(`/v1/uploads/${created.uploadId}/complete`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { ...base, 'content-type': 'application/json', 'idempotency-key': `complete-${created.uploadId}` },
      body: JSON.stringify({ parts }),
    }),
  );
  return done;
}

export function csrfCookie(): string | null {
  for (const part of document.cookie.split('; ')) {
    const i = part.indexOf('=');
    const name = part.slice(0, i);
    if (name === '__Host-af_csrf' || name === 'af_csrf') return decodeURIComponent(part.slice(i + 1));
  }
  return null;
}
