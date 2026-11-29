import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** 256-bit URL-safe random token (session cookies, invitation and reset links). */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function sha256(value: string | Buffer): Buffer {
  return createHash('sha256').update(value).digest();
}

export function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

export function hmacSha256(key: Buffer, value: string | Buffer): Buffer {
  return createHmac('sha256', key).update(value).digest();
}

export function safeEqual(a: Buffer | string, b: Buffer | string): boolean {
  const ba = Buffer.isBuffer(a) ? a : Buffer.from(a);
  const bb = Buffer.isBuffer(b) ? b : Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/** Parses "id:base64,id2:base64" into a key map; every key must be exactly 32 bytes. */
export function parseKeyList(spec: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  for (const part of spec.split(',').map((p) => p.trim()).filter(Boolean)) {
    const idx = part.indexOf(':');
    if (idx <= 0) throw new Error('key list entries must look like "<id>:<base64 key>"');
    const id = part.slice(0, idx);
    const key = Buffer.from(part.slice(idx + 1), 'base64');
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(id)) throw new Error(`invalid key id "${id}"`);
    if (key.length !== 32) throw new Error(`key "${id}" must be 32 bytes (base64-encoded)`);
    out.set(id, key);
  }
  if (out.size === 0) throw new Error('at least one key is required');
  return out;
}
