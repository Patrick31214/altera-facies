import { ApiError } from '@af/sdk';
import type { MessageKey, TFunction } from '@/i18n';

/** Field-level codes the stock and purchasing API return, as readable messages. */
const FIELD_CODES: Record<string, MessageKey> = {
  'validation.required': 'stock.err.required',
  'validation.phone': 'stock.err.phone',
  'validation.email': 'stock.err.email',
  'validation.tax_id': 'stock.err.taxId',
  'validation.date': 'stock.err.date',
  'validation.quantity': 'stock.err.quantity',
  required: 'stock.err.required',
  currency: 'stock.err.currency',
  below_minimum: 'stock.err.belowMinimum',
  below_reorder_point: 'stock.err.belowReorderPoint',
  must_be_negative: 'stock.err.mustBeNegative',
  same_unit: 'stock.err.sameUnit',
  not_alert_manager: 'stock.err.notAlertManager',
  duplicate_product: 'stock.err.duplicateProduct',
  duplicate: 'stock.err.duplicateProduct',
  over_receipt: 'stock.err.overReceipt',
  not_in_suggestion: 'stock.err.notInSuggestion',
  unknown_line: 'stock.err.invalid',
  incompatible: 'stock.err.unitIncompatible',
  product_mismatch: 'stock.err.invalid',
};

/** States the API refuses an action in (`invalid_state` with a reason). */
const STATE_REASONS: Record<string, MessageKey> = {
  product_has_stock: 'stock.err.productHasStock',
  product_on_order: 'stock.err.productOnOrder',
  supplier_has_open_orders: 'stock.err.supplierHasOpenOrders',
  supplier_inactive: 'stock.err.supplierInactive',
  nothing_to_explain: 'purchasing.err.nothingToExplain',
};

/** The message for one field of a validation error (or undefined). */
export function fieldMessage(t: TFunction, error: unknown, ...paths: string[]): string | undefined {
  if (
    !(error instanceof ApiError) ||
    (error.code !== 'validation_failed' && error.code !== 'currency_mismatch')
  )
    return undefined;
  for (const p of paths) {
    const code = error.fields[p];
    if (code) return t(FIELD_CODES[code] ?? 'stock.err.invalid');
  }
  return undefined;
}

/** True when the error is shown next to its fields (so no toast is needed). */
export function hasFieldErrors(error: unknown): boolean {
  return error instanceof ApiError && Object.keys(error.fields).length > 0;
}

/** A short, readable reason for a failed request (the API's localized message as the fallback). */
export function failure(t: TFunction, error: unknown): string {
  if (!(error instanceof ApiError)) return t('common.errorGeneric');
  if (error.code === 'invalid_state') {
    const reason = typeof error.details.reason === 'string' ? STATE_REASONS[error.details.reason] : undefined;
    if (reason) return t(reason);
    return t('stock.err.state');
  }
  if (error.code === 'already_exists') return t('stock.err.alreadyExists');
  if (error.code === 'conflict' && error.details.reason === 'lot_expiry_mismatch')
    return t('stock.err.expiryMismatch', {
      date: typeof error.details.expiresOn === 'string' ? error.details.expiresOn : '',
    });
  if (error.code === 'lot_expired') return t('stock.err.lotExpired');
  if (error.code === 'insufficient_stock') return t('stock.err.insufficient');
  if (error.code === 'step_up_required') return t('stock.err.stepUp');
  if (error.code === 'permission_denied' || error.code === 'forbidden') return t('stock.err.forbidden');
  if (error.code === 'spend_limit_reached' || error.code === 'spend_paused')
    return t('purchasing.err.spendLimit');
  if (error.code === 'ai_unavailable') return t('purchasing.err.aiUnavailable');
  if (error.code === 'rate_limited') return t('stock.err.rateLimited');
  return error.message || t('common.errorGeneric');
}
