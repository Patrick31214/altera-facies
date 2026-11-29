'use client';

import { ApiError } from '@af/sdk';
import { WebAuthnError } from '@simplewebauthn/browser';
import type { TFunction } from '@/i18n';

/**
 * Turns a failed passkey ceremony into an error `ErrorText` can show: API errors pass through
 * (already localized), browser WebAuthn errors get a clear localized message.
 */
export function passkeyFailure(error: unknown, t: TFunction): unknown {
  if (error instanceof ApiError) return error;
  const code = error instanceof WebAuthnError ? error.code : null;
  const name = error instanceof Error ? error.name : '';
  let message = t('auth.passkey.failed');
  if (code === 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED' || name === 'InvalidStateError')
    message = t('auth.passkey.alreadyRegistered');
  else if (code === 'ERROR_CEREMONY_ABORTED' || name === 'NotAllowedError' || name === 'AbortError')
    message = t('auth.passkeyError');
  else if (name === 'NotSupportedError') message = t('auth.passkey.unsupported');
  return new ApiError(0, { error: { code: 'passkey_failed', message, details: {}, requestId: '' } });
}

/** A readable default name for a new passkey, from the browser and the operating system. */
export function suggestedPasskeyName(userAgent: string): string {
  const os = /iPhone/.test(userAgent)
    ? 'iPhone'
    : /iPad/.test(userAgent)
      ? 'iPad'
      : /Android/.test(userAgent)
        ? 'Android'
        : /Mac OS X|Macintosh/.test(userAgent)
          ? 'Mac'
          : /Windows/.test(userAgent)
            ? 'Windows'
            : /Linux/.test(userAgent)
              ? 'Linux'
              : '';
  const browser = /Edg\//.test(userAgent)
    ? 'Edge'
    : /Firefox\//.test(userAgent)
      ? 'Firefox'
      : /Chrome\//.test(userAgent)
        ? 'Chrome'
        : /Safari\//.test(userAgent)
          ? 'Safari'
          : '';
  return [os, browser].filter(Boolean).join(' · ') || 'Passkey';
}
