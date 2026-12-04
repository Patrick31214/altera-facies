import { PassThrough, Readable } from 'node:stream';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { storedObjects, uploadParts, uploads, withContext, type StoredDerivative } from '@af/db';
import { auditDetached, fileKind, fileReadyHooks, newObjectKey, sealBuffer, sealStream, sniffContentType, userChannel, type Services } from '@af/core';
import type { MalwareScanner } from './clamav';
import { processImage } from './images';

/**
 * The worker's file pipeline (job `media.process`), run once per completed upload:
 * ClamAV scan (fail closed) → real content type → EXIF/GPS removal and AVIF/WebP derivatives
 * for images → envelope encryption for clinical files → available. Idempotent: an object that
 * is no longer `processing` is left as it is. Staging parts are removed at the end.
 */
export interface ProcessOutcome {
  readonly status: 'available' | 'quarantined' | 'rejected' | 'skipped';
  readonly reason?: string;
}

const stagingKey = (prefix: string, part: number) => `${prefix}/${String(part).padStart(5, '0')}`;

export async function processStoredObject(services: Services, scanner: MalwareScanner, objectId: string): Promise<ProcessOutcome> {
  const loaded = await withContext(services.db, { scope: 'system' }, async (tx) => {
    const [o] = await tx.select().from(storedObjects).where(eq(storedObjects.id, objectId));
    if (!o || !o.uploadId) return null;
    const [u] = await tx.select().from(uploads).where(eq(uploads.id, o.uploadId));
    const parts = await tx.select().from(uploadParts).where(and(eq(uploadParts.uploadId, o.uploadId), isNull(uploadParts.deletedAt))).orderBy(asc(uploadParts.partNumber));
    return { o, u, parts };
  });
  if (!loaded || !loaded.u) return { status: 'skipped', reason: 'not_found' };
  const { o, u, parts } = loaded;
  if (o.status !== 'processing') return { status: 'skipped', reason: o.status };
  const kind = fileKind(o.kind);
  const keys = parts.map((p) => stagingKey(u.stagingPrefix, p.partNumber));
  const stream = () => Readable.from(partsStream(services, keys));

  const finish = async (status: 'quarantined' | 'rejected', reason: string, scan?: { engine: string; signature: string | null }) => {
    await withContext(services.db, { scope: 'system' }, (tx) =>
      tx
        .update(storedObjects)
        .set({ status, rejectionReason: reason, scanEngine: scan?.engine ?? null, scanResult: scan?.signature ?? null, scannedAt: scan ? services.now() : null })
        .where(and(eq(storedObjects.id, o.id), eq(storedObjects.status, 'processing'))),
    );
    await auditDetached(services, { action: 'files.object.processed', outcome: 'failure', actorType: 'system', organizationId: o.organizationId, clinicId: o.clinicId, targetType: 'stored_object', targetId: o.id, reason, metadata: { kind: o.kind, signature: scan?.signature ?? null } });
    if (o.createdBy) await services.realtime.publish(userChannel(o.createdBy), { type: 'file.processed', data: { objectId: o.id, status, reason } }).catch(() => undefined);
    for (const k of keys) await services.storage.deleteTransient(k).catch(() => undefined);
    return { status, reason };
  };

  if (!kind) return finish('rejected', 'unknown_kind');
  // 1. Malware scan before anything else touches the bytes (errors throw: the job retries; never served unscanned).
  const scan = await scanner.scan(stream());
  if (!scan.clean) return finish('quarantined', 'malware', scan);

  // 2. Real content type (the declared one is never trusted).
  const head = (await services.storage.getBuffer(keys[0]!)).subarray(0, 4096);
  const sniffed = sniffContentType(head);
  if (!sniffed || !kind.contentTypes.includes(sniffed)) return finish('rejected', `content_type:${sniffed ?? 'unknown'}`, scan);

  // 3. Images: metadata removed, derivatives built.
  let width: number | null = null;
  let height: number | null = null;
  let contentType: string = sniffed;
  let metadataStripped = false;
  let originalBody: Buffer | null = null;
  let derivatives: { variant: string; contentType: string; body: Buffer; width: number; height: number }[] = [];
  if (sniffed.startsWith('image/')) {
    let processed;
    try {
      processed = await processImage(await bufferOf(stream()), kind.imageDerivativeWidths ?? []);
    } catch {
      return finish('rejected', 'image_unreadable', scan);
    }
    originalBody = processed.original;
    contentType = processed.contentType;
    width = processed.width;
    height = processed.height;
    metadataStripped = true;
    derivatives = [...processed.derivatives];
  }

  // 4. Store (envelope-encrypted when clinical) and make it available.
  const sealed = kind.clinical ? newObjectKey(services.crypto, o.id) : null;
  let iv: Buffer | null = null;
  let authTag: Buffer | null = null;
  let storedByteSize: number;
  if (originalBody) {
    if (sealed) {
      const b = sealBuffer(sealed.dek, o.id, 'original', originalBody);
      iv = b.iv;
      authTag = b.authTag;
      await services.storage.put(o.objectKey, b.ciphertext, { contentType: 'application/octet-stream' });
      storedByteSize = b.ciphertext.length;
    } else {
      await services.storage.put(o.objectKey, originalBody, { contentType });
      storedByteSize = originalBody.length;
    }
  } else if (sealed) {
    const s = sealStream(sealed.dek, o.id, 'original');
    const pass = new PassThrough();
    stream().pipe(s.stream).pipe(pass);
    const r = await services.storage.putStream(o.objectKey, pass, { contentType: 'application/octet-stream' });
    iv = s.iv;
    authTag = s.authTag();
    storedByteSize = r.byteSize;
  } else {
    const r = await services.storage.putStream(o.objectKey, stream(), { contentType });
    storedByteSize = r.byteSize;
  }
  const stored: StoredDerivative[] = [];
  for (const d of derivatives) {
    const key = `${o.objectKey}/${d.variant}`;
    if (sealed) {
      const b = sealBuffer(sealed.dek, o.id, d.variant, d.body);
      await services.storage.put(key, b.ciphertext, { contentType: 'application/octet-stream' });
      stored.push({ variant: d.variant, objectKey: key, contentType: d.contentType, byteSize: d.body.length, width: d.width, height: d.height, iv: b.iv.toString('base64'), authTag: b.authTag.toString('base64') });
    } else {
      await services.storage.put(key, d.body, { contentType: d.contentType });
      stored.push({ variant: d.variant, objectKey: key, contentType: d.contentType, byteSize: d.body.length, width: d.width, height: d.height, iv: null, authTag: null });
    }
  }
  const updated = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx
      .update(storedObjects)
      .set({
        status: 'available',
        contentType,
        byteSize: originalBody ? originalBody.length : o.byteSize,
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
      })
      .where(and(eq(storedObjects.id, o.id), eq(storedObjects.status, 'processing')))
      .returning({ id: storedObjects.id }),
  );
  for (const k of keys) await services.storage.deleteTransient(k).catch(() => undefined);
  if (updated.length === 0) return { status: 'skipped', reason: 'concurrent' };
  await auditDetached(services, { action: 'files.object.processed', outcome: 'success', actorType: 'system', organizationId: o.organizationId, clinicId: o.clinicId, targetType: 'stored_object', targetId: o.id, metadata: { kind: o.kind, contentType, engine: scan.engine, derivatives: stored.length, metadataStripped } });
  if (o.createdBy) await services.realtime.publish(userChannel(o.createdBy), { type: 'file.processed', data: { objectId: o.id, status: 'available' } }).catch(() => undefined);
  for (const hook of fileReadyHooks(o.kind)) {
    await hook(services, { id: o.id, organizationId: o.organizationId, clinicId: o.clinicId, kind: o.kind, patientId: o.patientId, ownerType: o.ownerType, ownerId: o.ownerId, createdBy: o.createdBy, metadata: o.metadata });
  }
  return { status: 'available' };
}

async function* partsStream(services: Services, keys: string[]): AsyncGenerator<Buffer> {
  for (const key of keys) {
    const s = await services.storage.get(key);
    for await (const chunk of s) yield chunk as Buffer;
  }
}

async function bufferOf(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}
