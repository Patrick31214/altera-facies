import { PAYOUT_STATUSES } from './shared';

export function payoutStatusOf(v: string | string[] | undefined): (typeof PAYOUT_STATUSES)[number] | null {
  const s = Array.isArray(v) ? v[0] : v;
  return (PAYOUT_STATUSES as readonly string[]).includes(s ?? '') ? (s as (typeof PAYOUT_STATUSES)[number]) : null;
}
