import { fieldErrors } from '@/components/ErrorText';
import type { MessageKey, TFunction } from '@/i18n';

const CODES: Record<string, MessageKey> = {
  'validation.required': 'finance.err.required',
  required: 'finance.err.required',
  not_in_future: 'finance.err.notInFuture',
  not_found: 'finance.err.notFound',
  'validation.too_small': 'finance.err.tooSmall',
  'validation.too_big': 'finance.err.tooBig',
  currency_mismatch: 'finance.err.currencyMismatch',
  below_cost: 'finance.err.belowCost',
};

/** The message for the first field (of `paths`) a validation_failed error names, or undefined. */
export function fieldMessage(t: TFunction, error: unknown, ...paths: string[]): string | undefined {
  const fields = fieldErrors(error);
  for (const p of paths) {
    const code = fields[p];
    if (code) return t(CODES[code] ?? 'finance.err.invalid');
  }
  return undefined;
}
