import type { Tx } from '@af/db';
import type { Services } from '../actions/types';

/**
 * Build 4 notifications (new commission, payout approved, ticket answered, payment failed, lead
 * assigned…). They are delivered by the platform's notifications (Build 2's hand-off "platform":
 * Web Push, in-app and e-mail with categories, preferences, quiet hours and deep links). Build 4
 * code only describes the notification; the delivery adapter is bound at start-up.
 */
export type NetworkNotificationCategory = 'billing' | 'payments' | 'partners' | 'sales' | 'support' | 'waitlist';

export interface NetworkNotification {
  /** Recipients: users by id. */
  readonly userIds: readonly string[];
  readonly category: NetworkNotificationCategory;
  /** Stable kind for preferences and dedupe, e.g. "commission.created". */
  readonly kind: string;
  /** pt-BR / en / es text keys are resolved by the caller; the platform localizes per recipient. */
  readonly title: { readonly 'pt-BR': string; readonly en: string; readonly es: string };
  readonly body: { readonly 'pt-BR': string; readonly en: string; readonly es: string };
  /** Exact place it opens (law 13), an app path such as "/parceiro/repasses?repasse=<id>". */
  readonly link: string;
  readonly organizationId?: string | null;
  /** Dedupe key (the same key never notifies twice). */
  readonly dedupeKey: string;
  /**
   * Runs after the caller's transaction commits (actions pass ctx.afterCommit). Without it the
   * notification goes through the outbox (network/outbox.ts), dispatched once the transaction committed.
   */
  readonly afterCommit?: (fn: () => Promise<void>) => void;
}

export type NetworkNotifier = (tx: Tx, services: Services, n: NetworkNotification) => Promise<void>;

const sinks: NetworkNotifier[] = [];

/** Binds a delivery adapter (the platform's notifications). Several may be bound (e.g. tests). */
export function bindNetworkNotifier(fn: NetworkNotifier): void {
  sinks.push(fn);
}

/** Sends a notification through every bound adapter, inside the caller's transaction (outbox semantics). */
export async function notifyNetwork(tx: Tx, services: Services, n: NetworkNotification): Promise<void> {
  if (!n.userIds.length) return;
  for (const fn of sinks) await fn(tx, services, n);
}

export function boundNotifiers(): number {
  return sinks.length;
}
