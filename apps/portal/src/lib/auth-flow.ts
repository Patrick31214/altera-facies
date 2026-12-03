import type { MessageKey, TParams } from '@/i18n';

/** Pure helpers of the sign-in screens (unit-tested). */

export const CODE_LENGTH = 6;

/** Keeps the digits a person typed or pasted ("042 917" → "042917"), at most six. */
export function normalizeCodeInput(value: string): string {
  return value.replace(/\D/g, '').slice(0, CODE_LENGTH);
}

export function looksLikeEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

/** A phone worth sending: 10 to 15 digits (with or without +country code). */
export function looksLikePhone(value: string): boolean {
  const digits = value.replace(/\D/g, '');
  return digits.length >= 10 && digits.length <= 15;
}

/**
 * Where to go after signing in: only a path of this portal ("/consultas?x=1"), never another
 * site ("//evil.example", "https://…") nor the sign-in pages themselves.
 */
export function safeNext(next: string | null | undefined): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return '/';
  if (next === '/entrar' || next.startsWith('/entrar?') || next.startsWith('/entrar/') || next.startsWith('/convite')) return '/';
  return next;
}

/** Whole seconds until `until` (never negative). */
export function secondsUntil(until: number, now: number): number {
  return Math.max(0, Math.ceil((until - now) / 1000));
}

export interface ErrorLike {
  readonly code: string;
  readonly details?: Record<string, unknown>;
}

/** The message for an API error on the sign-in screens. */
export function signInErrorMessage(error: ErrorLike, formatTime: (iso: string) => string): { key: MessageKey; params?: TParams } {
  const d = error.details ?? {};
  switch (error.code) {
    case 'otp_invalid':
      if (d.reason === 'wrong') return { key: 'auth.wrongCode', params: { left: Number(d.attemptsLeft ?? 0) } };
      if (d.reason === 'burned') return { key: 'auth.burnedCode' };
      return { key: 'auth.expiredCode' };
    case 'account_locked':
      return { key: 'auth.locked', params: { time: typeof d.until === 'string' ? formatTime(d.until) : '—' } };
    case 'rate_limited':
      return { key: 'errors.rateLimited', params: { seconds: Number(d.retryAfterSeconds ?? 60) } };
    case 'channel_not_connected':
      return { key: 'auth.whatsappUnavailable' };
    case 'spend_paused':
    case 'spend_limit_reached':
      return { key: 'errors.spendPaused' };
    case 'invalid_credentials':
      return { key: 'auth.passkeyFailed' };
    case 'invitation_invalid':
      return { key: 'invite.invalid' };
    case 'link_expired':
      return { key: 'invite.expired' };
    case 'link_revoked':
      return { key: 'invite.revoked' };
    case 'validation_failed':
      return { key: 'errors.validation' };
    case 'service_unavailable':
      return { key: 'errors.offline' };
    default:
      return { key: 'errors.generic' };
  }
}
