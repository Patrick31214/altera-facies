import type { IsoDate } from '@af/ui';
import { isoToDate } from '../format';
import type { SubscriptionOverrides } from '../types';

/** One entitlement override of a subscription, as the editor holds it. */
export interface OverrideRow {
  key: string;
  enabled: boolean;
  limitValue: number | null;
  reason: string;
  expiresAt: IsoDate | null;
}

/** The subscription's current overrides (GET /founder/subscriptions/{id}/overrides) as editor rows. */
export function overrideRows(list: SubscriptionOverrides['overrides']): OverrideRow[] {
  return list.map((o) => ({ key: o.key, enabled: o.enabled, limitValue: o.limitValue, reason: o.reason ?? '', expiresAt: isoToDate(o.expiresAt) }));
}
