import type { MessageKey } from './i18n/index';

/**
 * Stable, snake_case error codes (contracts.md §3). Each maps to one HTTP status and one
 * pt-BR message (translated in the catalogs). Clients branch on `code`, never on text.
 */
export const ERROR_CODES = {
  bad_request: 400,
  validation_failed: 422,
  invalid_cursor: 400,
  unauthenticated: 401,
  session_expired: 401,
  invalid_credentials: 401,
  mfa_required: 401,
  mfa_setup_required: 403,
  mfa_invalid_code: 401,
  step_up_required: 403,
  csrf_invalid: 403,
  permission_denied: 403,
  founder_protected: 403,
  tenant_invalid: 403,
  account_locked: 423,
  account_disabled: 403,
  not_found: 404,
  conflict: 409,
  already_exists: 409,
  idempotency_key_reused: 409,
  idempotency_in_progress: 409,
  invitation_invalid: 410,
  token_invalid: 410,
  password_weak: 422,
  cannot_grant: 403,
  cannot_grant_self: 403,
  last_factor: 409,
  plan_unavailable: 409,
  promo_invalid: 409,
  spend_paused: 423,
  spend_limit_reached: 429,
  ai_not_allowed: 403,
  proposal_not_pending: 409,
  rate_limited: 429,
  payment_provider_not_connected: 409,
  device_mismatch: 401,
  unsupported: 400,
  internal_error: 500,
  service_unavailable: 503,
  // Build 2 (clinic and platform)
  upload_expired: 410,
  checksum_mismatch: 400,
  file_too_large: 413,
  content_type_not_allowed: 415,
  file_not_ready: 409,
  file_rejected: 422,
  consent_required: 409,
  ai_unavailable: 503,
  ai_refused: 422,
  record_signed: 409,
  insufficient_stock: 409,
  lot_expired: 409,
  schedule_conflict: 409,
  otp_invalid: 401,
  link_expired: 410,
  link_revoked: 410,
  acknowledgement_required: 409,
  channel_not_connected: 409,
  messaging_window_closed: 409,
  signature_failed: 502,
  provider_error: 502,
  webhook_invalid: 401,
  // emergency
  protocol_not_approved: 409,
  // Build 4 — countries, payments, growth and network
  country_not_ready: 409,
  country_not_for_sale: 409,
  currency_mismatch: 409,
  provider_unavailable: 409,
  payment_failed: 402,
  payment_provider_error: 502,
  receiving_account_required: 409,
  refund_not_allowed: 409,
  self_referral: 409,
  invalid_state: 409,
  // ── Build 3B · 3D faces ──
  face_engine_not_configured: 503,
  face_engine_unavailable: 503,
  face_storage_unavailable: 503,
  face_pack_invalid: 409,
  face_pack_licence: 422,
  face_pack_state: 409,
  reconstruction_state: 409,
  builtin_not_installed: 409,
  /** The price the person confirmed is no longer the price in force: show the new one and ask again (law 15). */
  price_changed: 409,
  // ── Build 2 · documents and e-signature ──
  signature_not_configured: 503,
  // ── Build 5B · the iPhone/iPad app ──
  invalid_code: 401,
  challenge_expired: 401,
  scan_package_invalid: 422,
  apns_not_configured: 503,
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details: Record<string, unknown>;
  readonly messageKey: MessageKey;
  readonly params: Record<string, string | number>;

  constructor(
    code: ErrorCode,
    options: {
      details?: Record<string, unknown>;
      messageKey?: MessageKey;
      params?: Record<string, string | number>;
      cause?: unknown;
    } = {},
  ) {
    super(code, { cause: options.cause });
    this.name = 'AppError';
    this.code = code;
    this.status = ERROR_CODES[code];
    this.details = options.details ?? {};
    this.messageKey = options.messageKey ?? (`errors.${code}` as MessageKey);
    this.params = options.params ?? {};
  }
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}

export const notFound = (resource: string) => new AppError('not_found', { details: { resource } });
export const denied = (permission?: string) =>
  new AppError('permission_denied', { details: permission ? { permission } : {} });
