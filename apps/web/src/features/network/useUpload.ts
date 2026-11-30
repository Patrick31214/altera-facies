'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi } from '@/lib/api/client';

/**
 * Uploads a file through the platform's uploads (Build 2's hand-off "platform"): create →
 * parts (raw bytes, each with its SHA-256) → complete. The server sniffs the real type, scans,
 * strips metadata and encrypts the file; the caller gets the stored object's id to attach.
 * Nothing is stored by this hook itself.
 */
export interface UploadedFile {
  readonly objectId: string;
  readonly name: string;
  readonly size: number;
  readonly type: string;
}

export type UploadState =
  | { readonly status: 'idle' }
  | { readonly status: 'uploading'; readonly name: string; readonly progress: number }
  | { readonly status: 'error'; readonly name: string; readonly error: unknown };

const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
const sha256 = async (data: ArrayBuffer) => hex(await crypto.subtle.digest('SHA-256', data));

export function useUpload(kind: string) {
  const { call } = useApi();
  const [state, setState] = useState<UploadState>({ status: 'idle' });
  const controller = useRef<AbortController | null>(null);

  // Leaving the page cancels an upload in progress.
  useEffect(() => () => controller.current?.abort(), []);

  const abort = useCallback(() => {
    controller.current?.abort();
    controller.current = null;
    setState({ status: 'idle' });
  }, []);

  /** Uploads one file; resolves to null when aborted or failed (the state then says why). */
  const upload = useCallback(
    async (file: File): Promise<UploadedFile | null> => {
      controller.current?.abort();
      const ac = new AbortController();
      controller.current = ac;
      const { signal } = ac;
      setState({ status: 'uploading', name: file.name, progress: 0 });
      try {
        const bytes = await file.arrayBuffer();
        const type = (file.type || 'application/octet-stream').toLowerCase();
        const whole = await sha256(bytes);
        const created = await call((api) => api.POST('/uploads', { body: { kind, contentType: type, byteSize: file.size, sha256: whole, metadata: { name: file.name.slice(0, 200) } }, signal }));
        const parts: { partNumber: number; etag: string; sha256: string }[] = [];
        for (let n = 1; n <= created.partCount; n++) {
          const chunk = bytes.slice((n - 1) * created.partSize, Math.min(file.size, n * created.partSize));
          const hash = await sha256(chunk);
          const receipt = await call((api) =>
            api.PUT('/uploads/{uploadId}/parts/{partNumber}', {
              params: { path: { uploadId: created.uploadId, partNumber: n }, header: { 'X-Content-SHA256': hash } },
              headers: { 'content-type': 'application/octet-stream' },
              body: chunk as never,
              bodySerializer: (b: unknown) => b as BodyInit,
              signal,
            }),
          );
          parts.push(receipt);
          setState({ status: 'uploading', name: file.name, progress: n / created.partCount });
        }
        const done = await call((api) => api.POST('/uploads/{uploadId}/complete', { params: { path: { uploadId: created.uploadId } }, body: { parts }, signal }));
        if (controller.current === ac) controller.current = null;
        setState({ status: 'idle' });
        return { objectId: done.objectId, name: file.name, size: file.size, type };
      } catch (error) {
        if (signal.aborted) return null;
        setState({ status: 'error', name: file.name, error });
        return null;
      }
    },
    [call, kind],
  );

  return { state, upload, abort };
}
