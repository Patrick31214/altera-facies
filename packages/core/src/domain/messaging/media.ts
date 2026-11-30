import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { and, eq, isNull } from 'drizzle-orm';
import { newId, storedObjects, withContext, type StoredDerivative } from '@af/db';
import type { Services } from '../../actions/types';
import { auditDetached } from '../../actions/executor';
import { newObjectKey, openBuffer, openObjectKey, sealBuffer } from '../../platform/envelope';
import { fileKind } from '../../platform/file-kinds';
import { sniffContentType } from '../../platform/sniff';

/**
 * Media that arrives without an upload (WhatsApp inbound media, portal Care AI photos): the
 * bytes go through the same steps as every uploaded file before anything can read them —
 * malware scan (fail closed), real content type, EXIF/GPS removal and derivatives for images,
 * envelope encryption for clinical kinds. The scanner and the image processor are the platform's
 * (injected by the worker: ClamAV and sharp).
 */
export interface MediaPipeline {
  scan(
    stream: Readable,
  ): Promise<{ readonly clean: boolean; readonly signature: string | null; readonly engine: string }>;
  processImage(
    input: Buffer,
    widths: readonly number[],
  ): Promise<{
    readonly original: Buffer;
    readonly contentType: string;
    readonly width: number;
    readonly height: number;
    readonly derivatives: readonly {
      variant: string;
      contentType: string;
      body: Buffer;
      width: number;
      height: number;
    }[];
  }>;
}

let pipeline: MediaPipeline | null = null;
/** The worker registers the platform's scanner and image processor. */
export function registerMediaPipeline(p: MediaPipeline): void {
  pipeline = p;
}
export function mediaPipeline(): MediaPipeline | null {
  return pipeline;
}

export interface IngestInput {
  readonly orgId: string;
  readonly clinicId: string | null;
  readonly patientId: string | null;
  readonly kind: string;
  readonly bytes: Buffer;
  readonly declaredContentType: string;
  readonly ownerType: string;
  readonly ownerId: string;
  readonly metadata?: Record<string, string>;
}

export type IngestOutcome = {
  readonly objectId: string;
  readonly status: 'available' | 'quarantined' | 'rejected';
  readonly reason: string | null;
  readonly contentType: string | null;
};

export async function ingestBytes(
  services: Services,
  deps: MediaPipeline,
  input: IngestInput,
): Promise<IngestOutcome> {
  const kind = fileKind(input.kind);
  if (!kind) throw new Error(`unknown file kind ${input.kind}`);
  const id = newId();
  const objectKey = `objects/${input.orgId}/${kind.kind}/${id}`;
  const sha256 = createHash('sha256').update(input.bytes).digest('hex');
  const base = {
    id,
    organizationId: input.orgId,
    clinicId: input.clinicId,
    kind: kind.kind,
    clinical: kind.clinical,
    objectKey,
    declaredContentType: input.declaredContentType.split(';')[0]!.trim().toLowerCase(),
    byteSize: input.bytes.length,
    sha256,
    metadata: input.metadata ?? {},
    ownerType: input.ownerType,
    ownerId: input.ownerId,
    patientId: input.patientId,
  };
  const reject = async (
    status: 'quarantined' | 'rejected',
    reason: string,
    scan?: { engine: string; signature: string | null },
  ): Promise<IngestOutcome> => {
    await withContext(services.db, { scope: 'system' }, (tx) =>
      tx
        .insert(storedObjects)
        .values({
          ...base,
          status,
          rejectionReason: reason,
          scanEngine: scan?.engine ?? null,
          scanResult: scan?.signature ?? null,
          scannedAt: scan ? services.now() : null,
        }),
    );
    await auditDetached(services, {
      action: 'files.object.processed',
      outcome: 'failure',
      actorType: 'system',
      organizationId: input.orgId,
      clinicId: input.clinicId,
      targetType: 'stored_object',
      targetId: id,
      reason,
      metadata: { kind: kind.kind, source: input.ownerType },
    });
    return { objectId: id, status, reason, contentType: null };
  };
  if (input.bytes.length === 0) return reject('rejected', 'empty');
  if (input.bytes.length > kind.maxBytes) return reject('rejected', 'file_too_large');
  const scan = await deps.scan(Readable.from([input.bytes]));
  if (!scan.clean) return reject('quarantined', 'malware', scan);
  const sniffed = sniffContentType(input.bytes.subarray(0, 4096));
  if (!sniffed || !kind.contentTypes.includes(sniffed))
    return reject('rejected', `content_type:${sniffed ?? 'unknown'}`, scan);
  let original = input.bytes;
  let contentType: string = sniffed;
  let width: number | null = null;
  let height: number | null = null;
  let metadataStripped = false;
  let derivatives: { variant: string; contentType: string; body: Buffer; width: number; height: number }[] =
    [];
  if (sniffed.startsWith('image/')) {
    try {
      const p = await deps.processImage(input.bytes, kind.imageDerivativeWidths ?? []);
      original = p.original;
      contentType = p.contentType;
      width = p.width;
      height = p.height;
      metadataStripped = true;
      derivatives = [...p.derivatives];
    } catch {
      return reject('rejected', 'image_unreadable', scan);
    }
  }
  const sealed = kind.clinical ? newObjectKey(services.crypto, id) : null;
  let iv: Buffer | null = null;
  let authTag: Buffer | null = null;
  let storedByteSize = original.length;
  if (sealed) {
    const b = sealBuffer(sealed.dek, id, 'original', original);
    iv = b.iv;
    authTag = b.authTag;
    storedByteSize = b.ciphertext.length;
    await services.storage.put(objectKey, b.ciphertext, { contentType: 'application/octet-stream' });
  } else {
    await services.storage.put(objectKey, original, { contentType });
  }
  const stored: StoredDerivative[] = [];
  for (const d of derivatives) {
    const key = `${objectKey}/${d.variant}`;
    if (sealed) {
      const b = sealBuffer(sealed.dek, id, d.variant, d.body);
      await services.storage.put(key, b.ciphertext, { contentType: 'application/octet-stream' });
      stored.push({
        variant: d.variant,
        objectKey: key,
        contentType: d.contentType,
        byteSize: d.body.length,
        width: d.width,
        height: d.height,
        iv: b.iv.toString('base64'),
        authTag: b.authTag.toString('base64'),
      });
    } else {
      await services.storage.put(key, d.body, { contentType: d.contentType });
      stored.push({
        variant: d.variant,
        objectKey: key,
        contentType: d.contentType,
        byteSize: d.body.length,
        width: d.width,
        height: d.height,
        iv: null,
        authTag: null,
      });
    }
  }
  await withContext(services.db, { scope: 'system' }, (tx) =>
    tx.insert(storedObjects).values({
      ...base,
      status: 'available',
      contentType,
      byteSize: original.length,
      dekCiphertext: sealed?.dekCiphertext ?? null,
      iv,
      authTag,
      storedByteSize,
      scanEngine: scan.engine,
      scanResult: 'clean',
      scannedAt: services.now(),
      width,
      height,
      metadataStripped,
      derivatives: stored,
    }),
  );
  await auditDetached(services, {
    action: 'files.object.processed',
    outcome: 'success',
    actorType: 'system',
    organizationId: input.orgId,
    clinicId: input.clinicId,
    targetType: 'stored_object',
    targetId: id,
    metadata: { kind: kind.kind, contentType, engine: scan.engine, source: input.ownerType },
  });
  return { objectId: id, status: 'available', reason: null, contentType };
}

/** Reads an available stored object (original or a derivative), decrypting clinical files. */
export async function readStoredObject(
  services: Services,
  objectId: string,
  orgId: string,
  variant = 'original',
): Promise<{ bytes: Buffer; contentType: string; kind: string; filename: string } | null> {
  const [o] = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx
      .select()
      .from(storedObjects)
      .where(
        and(
          eq(storedObjects.id, objectId),
          eq(storedObjects.organizationId, orgId),
          isNull(storedObjects.deletedAt),
        ),
      ),
  );
  if (!o || o.status !== 'available') return null;
  let key = o.objectKey;
  let contentType = o.contentType ?? o.declaredContentType;
  let iv = o.iv;
  let authTag = o.authTag;
  if (variant !== 'original') {
    const d = o.derivatives.find((x) => x.variant === variant);
    if (!d) return null;
    key = d.objectKey;
    contentType = d.contentType;
    iv = d.iv ? Buffer.from(d.iv, 'base64') : null;
    authTag = d.authTag ? Buffer.from(d.authTag, 'base64') : null;
  }
  let bytes = await services.storage.getBuffer(key);
  if (o.clinical) {
    if (!o.dekCiphertext || !iv || !authTag) return null;
    const dek = await openObjectKey(services.crypto, o.id, o.dekCiphertext);
    bytes = openBuffer(dek, o.id, variant, bytes, iv, authTag);
  }
  const ext = contentType.split('/')[1]?.replace('quicktime', 'mov').replace('jpeg', 'jpg') ?? 'bin';
  return {
    bytes,
    contentType,
    kind: o.kind,
    filename: o.metadata.filename ?? `${o.kind}-${o.id.slice(0, 8)}.${ext}`,
  };
}

/** The WhatsApp message type for a content type and size (Cloud API limits). */
export function whatsappMediaType(
  contentType: string,
  byteSize: number,
): 'image' | 'video' | 'audio' | 'document' {
  if ((contentType === 'image/jpeg' || contentType === 'image/png') && byteSize <= 5 * 1024 * 1024)
    return 'image';
  if ((contentType === 'video/mp4' || contentType === 'video/3gpp') && byteSize <= 16 * 1024 * 1024)
    return 'video';
  if (
    ['audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/amr'].includes(contentType) &&
    byteSize <= 16 * 1024 * 1024
  )
    return 'audio';
  return 'document';
}
