import { sql } from 'drizzle-orm';
import type { Tx } from '@af/db';
import { organizationCurrency } from '../../countries/settings';
import type { UnitPrice } from './estimate';

/**
 * The Founder's current price of a meter for an organization: its country's price first, then the
 * default price — exactly the row the spend ledger will use when the usage is recorded.
 */
export async function meterPrice(tx: Tx, meter: string, orgId: string): Promise<UnitPrice | null> {
  const r = await tx.execute<{ unit_price_cents: string; unit_cost_cents: string; per_quantity: number; currency: string }>(sql`
    select unit_price_cents, unit_cost_cents, per_quantity, currency from usage_prices
    where meter_key = ${meter} and deleted_at is null
      and effective_from <= now() and (effective_until is null or effective_until > now())
      and (country_code is null or country_code = (select country_code from organizations where id = ${orgId}::uuid))
    order by (country_code is not null) desc, effective_from desc limit 1`);
  const p = r.rows[0];
  if (!p) return null;
  return { unitPriceCents: Number(p.unit_price_cents), unitCostCents: Number(p.unit_cost_cents), perQuantity: Number(p.per_quantity), currency: p.currency };
}

/** The organization's currency (its country's), for amounts shown without a price. */
export function orgCurrency(tx: Tx, orgId: string): Promise<string> {
  return organizationCurrency(tx, orgId);
}
