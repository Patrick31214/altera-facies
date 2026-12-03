import { createHash } from 'node:crypto';
import { PassThrough, pipeline, Readable } from 'node:stream';
import { eq } from 'drizzle-orm';
import { newId, storedObjects, withContext } from '@af/db';
import type { Services } from '../actions/types';
import { AppError } from '../errors';
import { newObjectKey, openBuffer, openObjectKey, sealBuffer, sealStream } from '../platform/envelope';
import { defineFileKind } from '../platform/file-kinds';
import { signFileUrl } from '../platform/signed-urls';
import type { Face3dObjectStore } from './ports';

/**
 * Build 3B · the 3D modules' files in the platform's object storage (Build 2): every file is a stored object,
 * envelope-encrypted with its own data key (law 17), served through the platform's short-lived signed URLs
 * (`/v1/files/{id}/content`, every access audited). Results of reconstructions belong to the organisation;
 * licensed packs and the built-in heads belong to the platform (organisation null).
 */
const MB = 1024 * 1024;

/** Outputs of the face engine (head.glb, anatomy layers, measurements…): written by the worker only. */
export const FACE3D_RESULT_KIND = defineFileKind({
  kind: 'face3d_result',
  clinical: true,
  uploadPermission: 'face3d.reconstruction.create',
  readPermission: 'face3d.reconstruction.read',
  maxBytes: 200 * MB,
  contentTypes: ['model/gltf-binary', 'application/json', 'image/png', 'application/octet-stream'],
  requiresPatient: false,
});

/** Licensed packs (anatomy, built-in heads, AR textures): uploaded by the Founder through the pack upload. */
export const FACE3D_PACK_KIND = defineFileKind({
  kind: 'face3d_pack',
  clinical: true,
  uploadPermission: 'platform.face_pack.manage',
  readPermission: 'face3d.ar_mirror.use',
  maxBytes: 1024 * MB,
  contentTypes: ['application/zip'],
  requiresPatient: false,
});

const KIND_OF = { face3d_result: FACE3D_RESULT_KIND.kind, face3d_pack: FACE3D_PACK_KIND.kind } as const;

export class PlatformObjectStore implements Face3dObjectStore {
  constructor(private readonly services: Pick<Services, 'db' | 'storage' | 'crypto' | 'config' | 'now'>) {}

  async put(input: Parameters<Face3dObjectStore['put']>[0]): Promise<string> {
    const sha = createHash('sha256').update(input.bytes).digest('hex');
    if (sha !== input.sha256) throw new AppError('checksum_mismatch', { details: { name: input.name } });
    const id = newId();
    const { dek, dekCiphertext } = newObjectKey(this.services.crypto, id);
    const sealed = sealBuffer(dek, id, 'original', Buffer.from(input.bytes.buffer, input.bytes.byteOffset, input.bytes.byteLength));
    const objectKey = `face3d/${input.organizationId ?? 'platform'}/${input.purpose}/${id}`;
    await this.services.storage.put(objectKey, sealed.ciphertext, { contentType: 'application/octet-stream' });
    await this.insert(id, input.organizationId, input.purpose, objectKey, input.contentType, input.bytes.byteLength, sha, dekCiphertext, sealed.iv, sealed.authTag, sealed.ciphertext.length, input.name);
    return id;
  }

  /**
   * Streams a large file (a licensed pack assembled from its upload parts) into encrypted storage while hashing it;
   * refuses it when the whole-file SHA-256 differs from the expected one.
   */
  async putStream(input: {
    organizationId: string | null;
    purpose: 'face3d_result' | 'face3d_pack';
    name: string;
    contentType: string;
    source: Readable;
    expectedSha256?: string | null;
  }): Promise<{ ref: string; sha256: string; byteSize: number }> {
    const id = newId();
    const { dek, dekCiphertext } = newObjectKey(this.services.crypto, id);
    const seal = sealStream(dek, id, 'original');
    const hash = createHash('sha256');
    let size = 0;
    const tap = new PassThrough();
    tap.on('data', (chunk: Buffer) => {
      hash.update(chunk);
      size += chunk.length;
    });
    const objectKey = `face3d/${input.organizationId ?? 'platform'}/${input.purpose}/${id}`;
    // pipeline() propagates a failure anywhere (a missing part) to the storage write, which then rejects.
    const out = new PassThrough();
    pipeline(input.source, tap, seal.stream, out, (error) => {
      if (error) out.destroy(error);
    });
    const { byteSize: storedSize } = await this.services.storage.putStream(objectKey, out, { contentType: 'application/octet-stream' });
    const sha = hash.digest('hex');
    if (input.expectedSha256 && sha !== input.expectedSha256.toLowerCase()) {
      await this.services.storage.deleteTransient(objectKey);
      throw new AppError('checksum_mismatch', { details: { name: input.name, expected: input.expectedSha256, actual: sha } });
    }
    await this.insert(id, input.organizationId, input.purpose, objectKey, input.contentType, size, sha, dekCiphertext, seal.iv, seal.authTag(), storedSize, input.name);
    return { ref: id, sha256: sha, byteSize: size };
  }

  private async insert(
    id: string,
    organizationId: string | null,
    purpose: 'face3d_result' | 'face3d_pack',
    objectKey: string,
    contentType: string,
    byteSize: number,
    sha256: string,
    dekCiphertext: string,
    iv: Buffer,
    authTag: Buffer,
    storedByteSize: number,
    name: string,
  ): Promise<void> {
    await withContext(this.services.db, { scope: 'system' }, (tx) =>
      tx.insert(storedObjects).values({
        id,
        organizationId,
        kind: KIND_OF[purpose],
        clinical: true,
        status: 'available',
        objectKey,
        declaredContentType: contentType,
        contentType,
        byteSize,
        sha256,
        dekCiphertext,
        iv,
        authTag,
        storedByteSize,
        scanEngine: 'internal',
        scanResult: purpose === 'face3d_result' ? 'produced_by_face_engine' : 'verified_by_pack_checks',
        scannedAt: this.services.now(),
        metadata: { name: name.slice(0, 500) },
        ownerType: purpose,
      }),
    );
  }

  async read(ref: string): Promise<Uint8Array> {
    const [o] = await withContext(this.services.db, { scope: 'system' }, (tx) => tx.select().from(storedObjects).where(eq(storedObjects.id, ref)));
    if (!o || o.deletedAt) throw new AppError('not_found', { details: { resource: 'file' } });
    if (o.status !== 'available') throw new AppError(o.status === 'processing' ? 'file_not_ready' : 'file_rejected', { details: { status: o.status } });
    const body = await this.services.storage.getBuffer(o.objectKey);
    if (!o.clinical) return new Uint8Array(body);
    if (!o.dekCiphertext || !o.iv || !o.authTag) throw new AppError('internal_error', { details: { reason: 'missing_envelope' } });
    const dek = await openObjectKey(this.services.crypto, o.id, o.dekCiphertext);
    return new Uint8Array(openBuffer(dek, o.id, 'original', body, o.iv, o.authTag));
  }

  signedUrl(ref: string, opts: { ttlSeconds: number }): Promise<{ url: string; expiresAt: Date }> {
    const signed = signFileUrl(this.services.config.secretKey, ref, 'original', this.services.now(), opts.ttlSeconds);
    // Absolute, so the iPhone app can download it as is (same origin as the API).
    return Promise.resolve({ url: `${this.services.config.appUrl.replace(/\/+$/, '')}${signed.url}`, expiresAt: signed.expiresAt });
  }
}

/** Streams the given byte ranges in order (upload parts read one at a time; nothing is held in memory). */
export function concatParts(read: (index: number) => Promise<Buffer>, count: number): Readable {
  let next = 0;
  return new Readable({
    read() {
      if (next >= count) {
        this.push(null);
        return;
      }
      const i = next++;
      read(i).then(
        (buf) => this.push(buf),
        (error: unknown) => this.destroy(error instanceof Error ? error : new Error(String(error))),
      );
    },
  });
}
