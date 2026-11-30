import { sql } from 'drizzle-orm';
import type { DbOrTx } from '@af/db';
import { AppError } from '../errors';
import { ENTITLEMENTS } from './catalog';

export interface ResolvedEntitlements {
  readonly organizationId: string;
  readonly subscription: {
    readonly id: string;
    readonly status: string;
    readonly planId: string;
    readonly planName: string;
    readonly trialEndsAt: Date | null;
  } | null;
  /** Module and option switches. */
  readonly enabled: Readonly<Record<string, boolean>>;
  /** Limits; null = unlimited. Absent limits are 0 (default deny). */
  readonly limits: Readonly<Record<string, number | null>>;
}

interface Row extends Record<string, unknown> {
  subscription_id: string | null;
  status: string | null;
  plan_id: string | null;
  plan_name: string | null;
  trial_ends_at: Date | null;
  entitlement_key: string | null;
  enabled: boolean | null;
  limit_value: number | null;
  source: 'plan' | 'override' | null;
}

/**
 * The single source of truth every module uses to know what an organization may use:
 * the live subscription's plan entitlements, then per-subscription overrides on top.
 * One query; no N+1. Without a live subscription, everything is off.
 */
export async function resolveEntitlements(db: DbOrTx, organizationId: string): Promise<ResolvedEntitlements> {
  const result = await db.execute<Row>(sql`
    with s as (
      select s.id, s.status, s.plan_id, p.name as plan_name, s.trial_ends_at
      from subscriptions s join plans p on p.id = s.plan_id
      where s.organization_id = ${organizationId} and s.deleted_at is null
        and s.status in ('trialing', 'active', 'past_due')
      order by s.created_at desc limit 1
    )
    select s.id as subscription_id, s.status, s.plan_id, s.plan_name, s.trial_ends_at,
           e.entitlement_key, e.enabled, e.limit_value, 'plan' as source
    from s left join plan_entitlements e on e.plan_id = s.plan_id and e.deleted_at is null
    union all
    select s.id, s.status, s.plan_id, s.plan_name, s.trial_ends_at,
           o.entitlement_key, o.enabled, o.limit_value, 'override'
    from s join subscription_entitlement_overrides o on o.subscription_id = s.id
      and o.deleted_at is null and (o.expires_at is null or o.expires_at > now())`);
  const enabled: Record<string, boolean> = {};
  const limits: Record<string, number | null> = {};
  for (const def of ENTITLEMENTS) {
    if (def.kind === 'limit') limits[def.key] = 0;
    else enabled[def.key] = false;
  }
  const first = result.rows[0];
  const ordered = [...result.rows].sort((a, b) => (a.source === b.source ? 0 : a.source === 'plan' ? -1 : 1));
  for (const row of ordered) {
    if (!row.entitlement_key) continue;
    if (row.entitlement_key in limits) limits[row.entitlement_key] = row.enabled ? (row.limit_value ?? null) : 0;
    else if (row.entitlement_key in enabled) enabled[row.entitlement_key] = row.enabled === true;
  }
  return {
    organizationId,
    subscription:
      first?.subscription_id && first.plan_id && first.status && first.plan_name
        ? {
            id: first.subscription_id,
            status: first.status,
            planId: first.plan_id,
            planName: first.plan_name,
            trialEndsAt: first.trial_ends_at ? new Date(first.trial_ends_at) : null,
          }
        : null,
    enabled,
    limits,
  };
}

/** Throws unless the organization's plan includes the module. */
export async function requireEntitlement(db: DbOrTx, organizationId: string, key: string): Promise<void> {
  const resolved = await resolveEntitlements(db, organizationId);
  if (!resolved.enabled[key]) throw new AppError('permission_denied', { details: { entitlement: key } });
}
