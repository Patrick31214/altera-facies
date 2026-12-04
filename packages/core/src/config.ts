import { BRAND_NAME } from '@af/config/brand';

/** Runtime settings the domain needs (built by apps/api and apps/worker from the environment). */
export interface CoreConfig {
  readonly environment: 'development' | 'test' | 'production';
  /** Public URL of the web app (links in e-mails, promo links). */
  readonly appUrl: string;
  /** WebAuthn relying party. */
  readonly webauthn: { readonly rpId: string; readonly rpName: string; readonly origins: readonly string[] };
  readonly session: {
    readonly webIdleMinutes: number;
    readonly webAbsoluteHours: number;
    readonly pendingMinutes: number;
    readonly accessTokenMinutes: number;
    readonly refreshTokenDays: number;
    readonly stepUpMinutes: number;
  };
  readonly lockout: { readonly maxAttempts: number; readonly lockMinutes: number; readonly maxMfaAttempts: number };
  readonly invitationDays: number;
  readonly passwordResetMinutes: number;
  readonly aiProposalTtlHours: number;
  /** HMAC key for recovery codes, CSRF tokens and IP hashing (32+ bytes). */
  readonly secretKey: Buffer;
  // Build 2 (platform)
  /** VAPID public key for Web Push (null when push is not configured). */
  readonly webPushPublicKey?: string | null;
  /** The patient portal's public URL (links in patient messages). */
  readonly portalUrl?: string;
  /** Build 4: public URL of the pre-marketing site (apps/site), for waitlist e-mail links. */
  readonly siteUrl?: string;
}

export function defaultCoreConfig(overrides: Partial<CoreConfig> & Pick<CoreConfig, 'secretKey'>): CoreConfig {
  return {
    environment: 'development',
    appUrl: 'http://localhost:3000',
    webauthn: { rpId: 'localhost', rpName: BRAND_NAME, origins: ['http://localhost:3000'] },
    session: {
      webIdleMinutes: 12 * 60,
      webAbsoluteHours: 7 * 24,
      pendingMinutes: 10,
      accessTokenMinutes: 15,
      refreshTokenDays: 30,
      stepUpMinutes: 10,
    },
    lockout: { maxAttempts: 10, lockMinutes: 15, maxMfaAttempts: 5 },
    invitationDays: 7,
    passwordResetMinutes: 30,
    aiProposalTtlHours: 72,
    ...overrides,
  };
}
