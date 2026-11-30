import type { Tx } from '@af/db';
import type { Services } from '../actions/types';

/**
 * Build 4 — subscription-billing events other modules react to, inside the same transaction:
 * partners and affiliates accrue commissions from paid invoices, the sales pipeline marks
 * conversions, attribution records who referred a clinic.
 */
export interface InvoiceEvent {
  readonly invoiceId: string;
  readonly organizationId: string;
  readonly subscriptionId: string;
  readonly planId: string;
  /** Amount actually paid (after discounts), in minor units. */
  readonly amountCents: number;
  readonly currency: string;
  readonly periodStart: Date;
  readonly periodEnd: Date;
  readonly paidAt: Date;
  /** 1 for the first paid invoice of the subscription, 2 for the second… */
  readonly sequence: number;
}

export interface InvoiceRefundEvent {
  readonly invoiceId: string;
  readonly organizationId: string;
  readonly refundedCents: number;
  readonly currency: string;
  readonly at: Date;
}

export interface SubscriptionStartedEvent {
  readonly organizationId: string;
  readonly subscriptionId: string;
  readonly planId: string;
  readonly trial: boolean;
  /** Referral code or link slug given at checkout (partners, affiliates, waitlist referrals). */
  readonly referralCode: string | null;
  readonly promoCode: string | null;
  /** The person who subscribed (the clinic owner). */
  readonly userId: string | null;
  readonly at: Date;
}

export interface SubscriptionEndedEvent {
  readonly organizationId: string;
  readonly subscriptionId: string;
  readonly reason: 'canceled' | 'suspended' | 'churned';
  readonly at: Date;
}

type Handler<E> = (tx: Tx, services: Services, event: E) => Promise<void>;

const handlers = {
  invoicePaid: [] as Handler<InvoiceEvent>[],
  invoiceRefunded: [] as Handler<InvoiceRefundEvent>[],
  subscriptionStarted: [] as Handler<SubscriptionStartedEvent>[],
  subscriptionEnded: [] as Handler<SubscriptionEndedEvent>[],
};

export const billingHooks = {
  onInvoicePaid(fn: Handler<InvoiceEvent>): void {
    handlers.invoicePaid.push(fn);
  },
  onInvoiceRefunded(fn: Handler<InvoiceRefundEvent>): void {
    handlers.invoiceRefunded.push(fn);
  },
  onSubscriptionStarted(fn: Handler<SubscriptionStartedEvent>): void {
    handlers.subscriptionStarted.push(fn);
  },
  onSubscriptionEnded(fn: Handler<SubscriptionEndedEvent>): void {
    handlers.subscriptionEnded.push(fn);
  },
  async invoicePaid(tx: Tx, services: Services, e: InvoiceEvent): Promise<void> {
    for (const fn of handlers.invoicePaid) await fn(tx, services, e);
  },
  async invoiceRefunded(tx: Tx, services: Services, e: InvoiceRefundEvent): Promise<void> {
    for (const fn of handlers.invoiceRefunded) await fn(tx, services, e);
  },
  async subscriptionStarted(tx: Tx, services: Services, e: SubscriptionStartedEvent): Promise<void> {
    for (const fn of handlers.subscriptionStarted) await fn(tx, services, e);
  },
  async subscriptionEnded(tx: Tx, services: Services, e: SubscriptionEndedEvent): Promise<void> {
    for (const fn of handlers.subscriptionEnded) await fn(tx, services, e);
  },
};
