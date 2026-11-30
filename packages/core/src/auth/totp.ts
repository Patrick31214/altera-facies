import { Secret, TOTP } from 'otpauth';
import QRCode from 'qrcode';
import { BRAND_NAME } from '@af/config/brand';

const PERIOD = 30;

export function createTotpSecret(): string {
  return new Secret({ size: 20 }).base32;
}

function totpFor(secretBase32: string, label: string): TOTP {
  return new TOTP({
    issuer: BRAND_NAME,
    label,
    algorithm: 'SHA1',
    digits: 6,
    period: PERIOD,
    secret: Secret.fromBase32(secretBase32),
  });
}

export function totpUri(secretBase32: string, accountLabel: string): string {
  return totpFor(secretBase32, accountLabel).toString();
}

export async function totpQrSvg(uri: string): Promise<string> {
  return QRCode.toString(uri, { type: 'svg', errorCorrectionLevel: 'M', margin: 1 });
}

/**
 * Verifies a 6-digit code within ±1 step and returns the time step it matched, so callers can
 * reject replays (a step can be used once: it must be greater than the last used one).
 */
export function verifyTotp(secretBase32: string, code: string, now: Date, lastUsedStep: number | null): number | null {
  const token = code.replace(/\s/g, '');
  if (!/^\d{6}$/.test(token)) return null;
  const delta = totpFor(secretBase32, 'verify').validate({ token, timestamp: now.getTime(), window: 1 });
  if (delta === null) return null;
  const step = Math.floor(now.getTime() / 1000 / PERIOD) + delta;
  if (lastUsedStep !== null && step <= lastUsedStep) return null;
  return step;
}

/** Generates the current code (used by tests and the development seed only). */
export function currentTotp(secretBase32: string, now: Date = new Date()): string {
  return totpFor(secretBase32, 'gen').generate({ timestamp: now.getTime() });
}
