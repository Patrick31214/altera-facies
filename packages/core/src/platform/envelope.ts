import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Transform, type Readable } from 'node:stream';
import type { FieldEncryption } from '../crypto/fields';

/**
 * Envelope encryption of clinical files (law 17). Each object has its own random 256-bit data
 * key; the bytes are AES-256-GCM encrypted with it (12-byte IV, 16-byte tag), and the data key
 * itself is encrypted with the field-encryption keys, bound to `stored_objects.dek:<objectId>`.
 * Derivatives (image variants) reuse the object's data key with their own IV.
 */
export const dekAad = (objectId: string) => `stored_objects.dek:${objectId}`;

export interface SealedKey {
  readonly dek: Buffer;
  readonly dekCiphertext: string;
}

export function newObjectKey(crypto: FieldEncryption, objectId: string): SealedKey {
  const dek = randomBytes(32);
  return { dek, dekCiphertext: crypto.encrypt(dek.toString('base64'), dekAad(objectId)) };
}

export async function openObjectKey(crypto: FieldEncryption, objectId: string, dekCiphertext: string): Promise<Buffer> {
  return Buffer.from(await crypto.decrypt(dekCiphertext, dekAad(objectId)), 'base64');
}

/** AAD binds the ciphertext to its object and variant, so blobs cannot be swapped. */
const blobAad = (objectId: string, variant: string) => Buffer.from(`stored_objects.blob:${objectId}:${variant}`);

export function sealBuffer(dek: Buffer, objectId: string, variant: string, plaintext: Buffer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', dek, iv);
  cipher.setAAD(blobAad(objectId, variant));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { ciphertext, iv, authTag: cipher.getAuthTag() };
}

export function openBuffer(dek: Buffer, objectId: string, variant: string, ciphertext: Buffer, iv: Buffer, authTag: Buffer): Buffer {
  const decipher = createDecipheriv('aes-256-gcm', dek, iv);
  decipher.setAAD(blobAad(objectId, variant));
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

/** Streaming encryption for large files (scan packages, videos). `authTag()` is valid after the stream ends. */
export function sealStream(dek: Buffer, objectId: string, variant: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', dek, iv);
  cipher.setAAD(blobAad(objectId, variant));
  return { iv, stream: cipher, authTag: () => cipher.getAuthTag() };
}

/**
 * Streaming decryption. GCM authenticates only at the end: the transform withholds the last
 * chunk until the tag verifies, so a tampered file fails before its tail is released.
 */
export function openStream(source: Readable, dek: Buffer, objectId: string, variant: string, iv: Buffer, authTag: Buffer): Readable {
  const decipher = createDecipheriv('aes-256-gcm', dek, iv);
  decipher.setAAD(blobAad(objectId, variant));
  decipher.setAuthTag(authTag);
  let pending: Buffer | null = null;
  const guard = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      const out = decipher.update(chunk);
      const prev = pending;
      pending = out;
      cb(null, prev ?? undefined);
    },
    flush(cb) {
      try {
        const last = decipher.final();
        cb(null, Buffer.concat([pending ?? Buffer.alloc(0), last]));
      } catch (error) {
        cb(error as Error);
      }
    },
  });
  return source.pipe(guard);
}
