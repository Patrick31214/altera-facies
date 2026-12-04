import type { PillTone } from '@af/ui';
import type { MessageKey } from '@/i18n';

/** Pill tone and label key of a subscription, invoice or charge status. */
export const SUB_STATUS: Record<string, { tone: PillTone; label: MessageKey }> = {
  incomplete: { tone: 'warn', label: 'billing.status.incomplete' },
  trialing: { tone: 'toxin', label: 'billing.status.trialing' },
  active: { tone: 'ok', label: 'billing.status.active' },
  past_due: { tone: 'warn', label: 'billing.status.past_due' },
  suspended: { tone: 'err', label: 'billing.status.suspended' },
  paused: { tone: 'line', label: 'billing.status.paused' },
  canceled: { tone: 'line', label: 'billing.status.canceled' },
};

export const INVOICE_STATUS: Record<string, { tone: PillTone; label: MessageKey }> = {
  open: { tone: 'warn', label: 'billing.invoice.open' },
  paid: { tone: 'ok', label: 'billing.invoice.paid' },
  void: { tone: 'line', label: 'billing.invoice.void' },
  uncollectible: { tone: 'err', label: 'billing.invoice.uncollectible' },
  refunded: { tone: 'line', label: 'billing.invoice.refunded' },
  partially_refunded: { tone: 'line', label: 'billing.invoice.partially_refunded' },
};

export const CHARGE_STATUS: Record<string, { tone: PillTone; label: MessageKey }> = {
  pending: { tone: 'warn', label: 'payments.status.pending' },
  processing: { tone: 'toxin', label: 'payments.status.processing' },
  requires_action: { tone: 'warn', label: 'payments.status.requires_action' },
  paid: { tone: 'ok', label: 'payments.status.paid' },
  failed: { tone: 'err', label: 'payments.status.failed' },
  canceled: { tone: 'line', label: 'payments.status.canceled' },
  expired: { tone: 'line', label: 'payments.status.expired' },
  refunded: { tone: 'line', label: 'payments.status.refunded' },
  partially_refunded: { tone: 'line', label: 'payments.status.partially_refunded' },
  disputed: { tone: 'err', label: 'payments.status.disputed' },
};

export const ACCOUNT_STATUS: Record<string, { tone: PillTone; label: MessageKey }> = {
  pending: { tone: 'warn', label: 'payments.account.pending' },
  onboarding: { tone: 'warn', label: 'payments.account.onboarding' },
  active: { tone: 'ok', label: 'payments.account.active' },
  restricted: { tone: 'warn', label: 'payments.account.restricted' },
  rejected: { tone: 'err', label: 'payments.account.rejected' },
  disconnected: { tone: 'line', label: 'payments.account.disconnected' },
};

export const DISPUTE_STATUS: Record<string, { tone: PillTone; label: MessageKey }> = {
  needs_response: { tone: 'err', label: 'payments.dispute.needs_response' },
  under_review: { tone: 'warn', label: 'payments.dispute.under_review' },
  won: { tone: 'ok', label: 'payments.dispute.won' },
  lost: { tone: 'line', label: 'payments.dispute.lost' },
  closed: { tone: 'line', label: 'payments.dispute.closed' },
};

export const PAYOUT_STATUS: Record<string, { tone: PillTone; label: MessageKey }> = {
  pending_approval: { tone: 'warn', label: 'payments.payout.pending_approval' },
  approved: { tone: 'toxin', label: 'payments.payout.approved' },
  processing: { tone: 'toxin', label: 'payments.payout.processing' },
  paid: { tone: 'ok', label: 'payments.payout.paid' },
  failed: { tone: 'err', label: 'payments.payout.failed' },
  canceled: { tone: 'line', label: 'payments.payout.canceled' },
};
