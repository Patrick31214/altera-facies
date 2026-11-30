import type { Readable } from 'node:stream';
import { eq } from 'drizzle-orm';
import { storedObjects, withContext } from '@af/db';
import { AppError, openObjectKey, openStream, type Services } from '@af/core';

/**
 * Opens one variant of a stored file for the signed-URL route (`GET /v1/files/{id}/content`),
 * decrypting clinical files on the fly. Only available (scanned) files are ever opened.
 */
export async function openStoredFile(services: Services, objectId: string, variant: string) {
  const [o] = await withContext(services.db, { scope: 'system' }, (tx) => tx.select().from(storedObjects).where(eq(storedObjects.id, objectId)));
  if (!o || o.deletedAt) throw new AppError('not_found', { details: { resource: 'file' } });
  if (o.status === 'processing') throw new AppError('file_not_ready');
  if (o.status !== 'available') throw new AppError('file_rejected', { details: { status: o.status } });
  let key = o.objectKey;
  let contentType = o.contentType ?? 'application/octet-stream';
  let byteSize = o.byteSize;
  let iv = o.iv;
  let authTag = o.authTag;
  if (variant !== 'original') {
    const d = o.derivatives.find((x) => x.variant === variant);
    if (!d) throw new AppError('not_found', { details: { resource: 'variant' } });
    key = d.objectKey;
    contentType = d.contentType;
    byteSize = d.byteSize;
    iv = d.iv ? Buffer.from(d.iv, 'base64') : null;
    authTag = d.authTag ? Buffer.from(d.authTag, 'base64') : null;
  }
  let stream: Readable = await services.storage.get(key);
  if (o.clinical) {
    if (!o.dekCiphertext || !iv || !authTag) throw new AppError('internal_error', { details: { reason: 'missing_envelope' } });
    const dek = await openObjectKey(services.crypto, o.id, o.dekCiphertext);
    stream = openStream(stream, dek, o.id, variant, iv, authTag);
  }
  return { stream, contentType, byteSize, object: o };
}
