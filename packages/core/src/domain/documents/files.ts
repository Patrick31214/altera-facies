import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { newId, storedObjects, type Tx } from '@af/db';
import type { Services } from '../../actions/types';
import { AppError } from '../../errors';
import { newObjectKey, openBuffer, openObjectKey, sealBuffer } from '../../platform/envelope';

/**
 * Document files: every version of a document's PDF (the original, then each signed revision)
 * is its own stored object, envelope-encrypted (law 17) and identified by its SHA-256. Bytes are
 * never overwritten: a signature produces a new object and the previous one stays.
 */
export const DOCUMENT_FILE_KIND = 'signed_document';

export const sha256Of = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

export interface StoredPdf {
  readonly objectId: string;
  readonly sha256: string;
  readonly byteSize: number;
}

export async function storePdf(
  tx: Tx,
  services: Services,
  input: { orgId: string; clinicId: string | null; patientId: string; documentId: string; bytes: Buffer; createdBy: string | null; revision: string },
): Promise<StoredPdf> {
  const id = newId();
  const objectKey = `objects/${input.orgId}/${DOCUMENT_FILE_KIND}/${id}`;
  const sha256 = sha256Of(input.bytes);
  const key = newObjectKey(services.crypto, id);
  const sealed = sealBuffer(key.dek, id, 'original', input.bytes);
  await services.storage.put(objectKey, sealed.ciphertext, { contentType: 'application/octet-stream' });
  await tx.insert(storedObjects).values({
    id,
    organizationId: input.orgId,
    clinicId: input.clinicId,
    kind: DOCUMENT_FILE_KIND,
    clinical: true,
    status: 'available',
    objectKey,
    declaredContentType: 'application/pdf',
    contentType: 'application/pdf',
    byteSize: input.bytes.length,
    sha256,
    dekCiphertext: key.dekCiphertext,
    iv: sealed.iv,
    authTag: sealed.authTag,
    storedByteSize: sealed.ciphertext.length,
    metadataStripped: true,
    metadata: { revision: input.revision },
    ownerType: 'document',
    ownerId: input.documentId,
    patientId: input.patientId,
    createdBy: input.createdBy,
  });
  return { objectId: id, sha256, byteSize: input.bytes.length };
}

/** The PDF bytes of a document file, checked against the recorded SHA-256. */
export async function readPdf(tx: Tx, services: Services, objectId: string, expectedSha256: string): Promise<Buffer> {
  const [o] = await tx.select().from(storedObjects).where(and(eq(storedObjects.id, objectId), eq(storedObjects.kind, DOCUMENT_FILE_KIND)));
  if (!o || o.status !== 'available' || !o.dekCiphertext || !o.iv || !o.authTag) throw new AppError('not_found', { details: { resource: 'document_file' } });
  const dek = await openObjectKey(services.crypto, o.id, o.dekCiphertext);
  const bytes = openBuffer(dek, o.id, 'original', await services.storage.getBuffer(o.objectKey), o.iv, o.authTag);
  if (sha256Of(bytes) !== expectedSha256) throw new AppError('internal_error', { details: { reason: 'document_file_integrity' } });
  return bytes;
}
