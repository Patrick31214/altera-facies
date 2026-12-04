import { sql } from 'drizzle-orm';
import { newId, withContext, type Db, type Tx } from '@af/db';
import { AppError } from '../errors';
import { usageAmount } from '../money/index';

/** Spend periods follow the platform's business calendar (Brazil). */
export const SPEND_TIME_ZONE = 'America/Sao_Paulo';

export interface SpendCheck {
  readonly orgId: string | null;
  readonly meter: string;
  /** Expected cost/amount of the operation about to start (0 when unknown). */
  readonly estimatedCostCents?: number;
  readonly estimatedAmountCents?: number;
}

export interface UsageRecord {
  readonly orgId: string | null;
  readonly clinicId?: string | null;
  readonly meter: string;
  readonly quantity: number;
  readonly idempotencyKey: string;
  readonly sourceType: 'job' | 'action' | 'adjustment';
  readonly sourceId?: string | null;
  readonly actorUserId?: string | null;
  readonly note?: string | null;
}

export interface LedgerEntry {
  readonly id: string;
  readonly amountCents: number;
  readonly costCents: number;
  readonly duplicate: boolean;
}

export interface UsagePrice {
  readonly id: string;
  readonly unitPriceCents: number;
  readonly unitCostCents: number;
  readonly perQuantity: number;
  readonly currency: string;
}

/**
 * The usage price in force now for `meter` and the organisation (its country's price first, then the default):
 * exactly the price `SpendGuard.record` charges, so what a screen shows before a tap is what the ledger records.
 */
export async function currentUsagePrice(tx: Tx, meter: string, orgId: string | null): Promise<UsagePrice | null> {
  const price = await tx.execute<{ id: string; unit_price_cents: number; unit_cost_cents: number; per_quantity: number; currency: string }>(sql`
    select id, unit_price_cents, unit_cost_cents, per_quantity, currency from usage_prices
    where meter_key = ${meter} and deleted_at is null
      and effective_from <= now() and (effective_until is null or effective_until > now())
      -- Build 4: the organization's country price first, then the default price.
      and (country_code is null or country_code = (select country_code from organizations where id = ${orgId}::uuid))
    order by (country_code is not null) desc, effective_from desc limit 1`);
  const p = price.rows[0];
  return p ? { id: p.id, unitPriceCents: Number(p.unit_price_cents), unitCostCents: Number(p.unit_cost_cents), perQuantity: Number(p.per_quantity), currency: p.currency } : null;
}

interface LimitRow extends Record<string, unknown> {
  id: string;
  scope_type: 'platform' | 'organization';
  measure: 'cost' | 'amount';
  limit_cents: number;
  used_cents: number;
  period: 'day' | 'month';
}

/**
 * Nothing that spends money starts by itself, and the Founder can always stop it (law 15):
 * every metered operation calls `assertAllowed` before it starts (kill switches, then limits)
 * and `record` when it consumed something (append-only ledger + O(1) running counters).
 */
export class SpendGuard {
  constructor(private readonly db: Db) {}

  async assertAllowed(check: SpendCheck): Promise<void> {
    await withContext(this.db, { scope: 'system' }, async (tx) => {
      const paused = await tx.execute<{ scope_type: string }>(sql`
        select scope_type from spend_kill_switches
        where released_at is null and deleted_at is null
          and (scope_type = 'platform' or organization_id = ${check.orgId})
        limit 1`);
      if (paused.rows.length > 0) {
        throw new AppError('spend_paused', { details: { scope: paused.rows[0]?.scope_type } });
      }
      const limits = await tx.execute<LimitRow>(sql`
        with p as (
          select (now() at time zone ${SPEND_TIME_ZONE})::date as today,
                 date_trunc('month', now() at time zone ${SPEND_TIME_ZONE})::date as month
        )
        select l.id, l.scope_type, l.measure, l.limit_cents, l.period,
               coalesce(case when l.measure = 'cost' then c.cost_cents else c.amount_cents end, 0)::bigint as used_cents
        from spend_limits l
        cross join p
        left join spend_counters c
          on c.scope_key = coalesce(l.organization_id::text, 'platform')
         and c.meter_key = l.meter_key
         and c.period = l.period
         and c.period_start = case when l.period = 'day' then p.today else p.month end
        where l.deleted_at is null
          and l.meter_key in (${check.meter}, '*')
          and (l.scope_type = 'platform' or l.organization_id = ${check.orgId})`);
      for (const l of limits.rows) {
        const used = Number(l.used_cents);
        const limit = Number(l.limit_cents);
        const extra = l.measure === 'cost' ? (check.estimatedCostCents ?? 0) : (check.estimatedAmountCents ?? 0);
        // Reached (used ≥ limit, so a limit of 0 blocks everything) or would be exceeded.
        if (used >= limit || used + extra > limit) {
          throw new AppError('spend_limit_reached', {
            details: { limitId: l.id, scope: l.scope_type, period: l.period, measure: l.measure },
          });
        }
      }
    });
  }

  /** Whether the platform-wide kill switch is on (readable from any tenant context). */
  async platformPaused(): Promise<boolean> {
    const r = await withContext(this.db, { scope: 'system' }, (tx) =>
      tx.execute(sql`select 1 from spend_kill_switches where scope_type = 'platform' and released_at is null and deleted_at is null limit 1`),
    );
    return r.rows.length > 0;
  }

  /** Records consumption. Idempotent on `idempotencyKey`; must run inside the caller's transaction. */
  async record(tx: Tx, usage: UsageRecord): Promise<LedgerEntry> {
    if (!Number.isSafeInteger(usage.quantity)) throw new RangeError('quantity must be an integer');
    const key = await tx.execute<{ ledger_id: string }>(sql`
      insert into spend_ledger_keys (idempotency_key, ledger_id, occurred_at)
      values (${usage.idempotencyKey}, ${newId()}, now())
      on conflict (idempotency_key) do nothing
      returning ledger_id`);
    if (key.rows.length === 0) {
      const existing = await tx.execute<{ id: string; amount_cents: number; cost_cents: number }>(sql`
        select l.id, l.amount_cents, l.cost_cents from spend_ledger_keys k
        join spend_ledger l on l.id = k.ledger_id and l.occurred_at = k.occurred_at
        where k.idempotency_key = ${usage.idempotencyKey}`);
      const row = existing.rows[0];
      return { id: row?.id ?? '', amountCents: Number(row?.amount_cents ?? 0), costCents: Number(row?.cost_cents ?? 0), duplicate: true };
    }
    const ledgerId = key.rows[0]!.ledger_id;
    const p = await currentUsagePrice(tx, usage.meter, usage.orgId);
    const amount = p ? usageAmount(usage.quantity, p.unitPriceCents, p.perQuantity) : 0;
    const cost = p ? usageAmount(usage.quantity, p.unitCostCents, p.perQuantity) : 0;
    await tx.execute(sql`
      insert into spend_ledger (id, occurred_at, organization_id, clinic_id, meter_key, quantity, amount_cents, cost_cents,
        currency, usage_price_id, source_type, source_id, idempotency_key, actor_user_id, note)
      select ${ledgerId}, k.occurred_at, ${usage.orgId}, ${usage.clinicId ?? null}, ${usage.meter}, ${usage.quantity},
        ${amount}, ${cost}, ${p?.currency ?? 'BRL'}, ${p?.id ?? null}, ${usage.sourceType}, ${usage.sourceId ?? null},
        ${usage.idempotencyKey}, ${usage.actorUserId ?? null}, ${usage.note ?? null}
      from spend_ledger_keys k where k.idempotency_key = ${usage.idempotencyKey}`);
    await tx.execute(sql`
      with p as (
        select (now() at time zone ${SPEND_TIME_ZONE})::date as today,
               date_trunc('month', now() at time zone ${SPEND_TIME_ZONE})::date as month
      ), scopes(scope_key, organization_id) as (
        select 'platform', null::uuid
        union all select ${usage.orgId}::text, ${usage.orgId}::uuid where ${usage.orgId}::uuid is not null
      ), meters(meter_key) as (values (${usage.meter}::text), ('*')),
      periods(period) as (values ('day'), ('month'))
      insert into spend_counters (scope_key, organization_id, meter_key, period, period_start, amount_cents, cost_cents, quantity, updated_at)
      select s.scope_key, s.organization_id, m.meter_key, pr.period,
             case when pr.period = 'day' then p.today else p.month end,
             ${amount}, ${cost}, ${usage.quantity}, now()
      from scopes s cross join meters m cross join periods pr cross join p
      on conflict (scope_key, meter_key, period, period_start) do update set
        amount_cents = spend_counters.amount_cents + excluded.amount_cents,
        cost_cents = spend_counters.cost_cents + excluded.cost_cents,
        quantity = spend_counters.quantity + excluded.quantity,
        updated_at = now()`);
    return { id: ledgerId, amountCents: amount, costCents: cost, duplicate: false };
  }
}
