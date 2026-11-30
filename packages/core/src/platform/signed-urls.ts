import { hkdfSync } from 'node:crypto';
import { hmacSha256, safeEqual } from '../crypto/primitives';

/**
 * Short-lived signed URLs for stored files: `/v1/files/{objectId}/content?v=<variant>&exp=<unix>&sig=<hex>`.
 * The signature binds the object, the variant and the expiry; the URL works without cookies
 * (images, downloads, the iPhone app) for a few minutes only. Every access is audited.
 */
export const SIGNED_URL_TTL_SECONDS = 300;

function signingKey(secretKey: Buffer): Buffer {
  return Buffer.from(hkdfSync('sha256', secretKey, Buffer.alloc(0), 'af/signed-file-urls/v1', 32));
}

const payload = (objectId: string, variant: string, exp: number) => `${objectId}\n${variant}\n${exp}`;

export function signFileUrl(secretKey: Buffer, objectId: string, variant: string, now: Date, ttlSeconds = SIGNED_URL_TTL_SECONDS) {
  const exp = Math.floor(now.getTime() / 1000) + ttlSeconds;
  const sig = hmacSha256(signingKey(secretKey), payload(objectId, variant, exp)).toString('hex');
  const query = new URLSearchParams({ v: variant, exp: String(exp), sig });
  return { url: `/v1/files/${objectId}/content?${query.toString()}`, expiresAt: new Date(exp * 1000) };
}

export function verifyFileUrl(secretKey: Buffer, objectId: string, variant: string, exp: number, sig: string, now: Date): 'ok' | 'expired' | 'invalid' {
  if (!/^[0-9a-f]{64}$/.test(sig) || !Number.isInteger(exp)) return 'invalid';
  const expected = hmacSha256(signingKey(secretKey), payload(objectId, variant, exp));
  if (!safeEqual(expected, Buffer.from(sig, 'hex'))) return 'invalid';
  if (exp * 1000 <= now.getTime()) return 'expired';
  return 'ok';
}
