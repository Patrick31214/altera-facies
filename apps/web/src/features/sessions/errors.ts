import { ApiError } from '@af/sdk';
import type { MessageKey, TFunction } from '@/i18n';

/** Codes of the sessions and records API that have a clearer message than the server's generic one. */
const CODES: Record<string, MessageKey> = {
  lot_expired: 'records.err.lotExpired',
  insufficient_stock: 'records.err.insufficient',
  record_signed: 'records.err.signed',
  invalid_state: 'sessions.err.invalidState',
  step_up_required: 'patients.err.stepUp',
  conflict: 'patients.err.conflict',
  consent_required: 'photos.err.consent',
  file_rejected: 'photos.err.rejected',
};

/** Field codes inside validation_failed (`applications.<id>.lot` etc.). */
const FIELD_CODES: Record<string, MessageKey> = {
  lot_missing: 'records.err.lotMissing',
  lot_not_in_stock: 'records.err.lotNotInStock',
  empty_record: 'records.err.empty',
  product_mismatch: 'records.err.productMismatch',
  incompatible: 'records.err.unitMismatch',
  duplicate: 'sessions.template.err.duplicate',
  'validation.required': 'patients.err.required',
};

/** A short, readable reason for a failed request (the API message as the fallback). */
export function sessionFailure(t: TFunction, error: unknown): string | undefined {
  if (!(error instanceof ApiError)) return undefined;
  if (error.code === 'validation_failed') {
    for (const code of Object.values(error.fields)) if (FIELD_CODES[code]) return t(FIELD_CODES[code]);
  }
  const key = CODES[error.code];
  return key ? t(key) : error.message;
}

/** The application id a validation error points to (`applications.<id>.lot`), to highlight its row. */
export function failedApplicationId(error: unknown): string | null {
  if (!(error instanceof ApiError) || error.code !== 'validation_failed') return null;
  for (const path of Object.keys(error.fields)) {
    const m = /^applications\.([0-9a-f-]{36})\./i.exec(path);
    if (m) return m[1]!;
  }
  return null;
}

/** Alerts a record must acknowledge before saving (`acknowledgement_required`). */
export function alertsToAcknowledge(error: unknown): { id: string; description: string; severity: string }[] | null {
  if (!(error instanceof ApiError) || error.code !== 'acknowledgement_required') return null;
  const alerts = error.details.alerts;
  if (!Array.isArray(alerts)) return [];
  return alerts
    .filter((a): a is { id: string; description: string; severity: string } => !!a && typeof a === 'object' && typeof (a as { id?: unknown }).id === 'string')
    .map((a) => ({ id: a.id, description: String(a.description ?? ''), severity: String(a.severity ?? '') }));
}
