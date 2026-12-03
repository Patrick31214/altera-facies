import { ApiError } from '@af/sdk';
import type { MessageKey, TFunction } from '@/i18n';

/** Validation codes the patients and anamnesis API return, as readable messages. */
const CODES: Record<string, MessageKey> = {
  'validation.required': 'patients.err.required',
  'validation.phone': 'patients.err.phone',
  'validation.email': 'patients.err.email',
  'validation.document': 'patients.err.document',
};

/** The message for one field of a validation_failed error (or undefined). */
export function fieldMessage(t: TFunction, error: unknown, ...paths: string[]): string | undefined {
  if (!(error instanceof ApiError) || error.code !== 'validation_failed') return undefined;
  for (const p of paths) {
    const code = error.fields[p];
    if (code) return t(CODES[code] ?? 'patients.err.invalid');
  }
  return undefined;
}

/** A short, readable reason for a failed request (the API message as the fallback). */
export function failure(t: TFunction, error: unknown): string | undefined {
  if (!(error instanceof ApiError)) return undefined;
  if (error.code === 'step_up_required') return t('patients.err.stepUp');
  if (error.code === 'forbidden') return t('patients.err.forbidden');
  if (error.code === 'conflict') return t('patients.err.conflict');
  return error.message;
}
