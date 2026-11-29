import type { IsoDate } from '@af/ui';
import { isoToDate } from '../format';

/** One entitlement override of a subscription, as the editor holds it. */
export interface OverrideRow {
  key: string;
  enabled: boolean;
  limitValue: number | null;
  reason: string;
  expiresAt: IsoDate | null;
}

/**
 * The subscription's current overrides. The API has no endpoint that lists them; the last
 * `platform.subscription.set_overrides` audit event of the subscription records the complete set
 * that replaced the previous one (the action always replaces the whole set), so it is read from there.
 * Overrides already expired are left out.
 */
export function overridesFromAudit(after: unknown, now = Date.now()): OverrideRow[] {
  if (!Array.isArray(after)) return [];
  return after
    .filter((o): o is { key: string; enabled?: boolean; limitValue?: number | null; reason?: string; expiresAt?: string | null } => !!o && typeof o === 'object' && typeof (o as { key?: unknown }).key === 'string')
    .filter((o) => !o.expiresAt || new Date(o.expiresAt).getTime() > now)
    .map((o) => ({ key: o.key, enabled: !!o.enabled, limitValue: o.limitValue ?? null, reason: o.reason ?? '', expiresAt: isoToDate(o.expiresAt ?? null) }));
}
