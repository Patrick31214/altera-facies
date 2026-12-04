import { SPEND_ALERT_CATEGORY, SPEND_ALERT_TEXT, SPEND_TIME_ZONE, notify, t, writeAudit, type Services } from '@af/core';
import { withContext } from '@af/db';
import { sql } from 'drizzle-orm';
import type { JobHandler } from '../framework';

interface Crossing extends Record<string, unknown> {
  id: string;
  scope_type: string;
  organization_id: string | null;
  organization_name: string | null;
  meter_key: string;
  period: string;
  period_start: string;
  limit_cents: number;
  used: number;
  alert_at_pct: number;
}

/**
 * Makes spending visible (law 15): when a limit crosses its alert threshold, the Founder is told
 * once per limit and period through the platform's notifications (in-app, push and e-mail, with a
 * link to the spending console), and the alert is audited.
 */
export function spendAlertsHandler(): JobHandler {
  return async ({ services }) => {
    const crossings = await findCrossings(services);
    let sent = 0;
    for (const c of crossings) {
      const already = await withContext(services.db, { scope: 'system' }, (tx) =>
        tx.execute(sql`select 1 from audit_events where action = 'spend.limit.alert' and target_id = ${c.id}
          and metadata->>'periodStart' = ${c.period_start} limit 1`),
      );
      if (already.rows.length) continue;
      const founder = await services.permissions.founderId();
      if (founder) {
        const [person] = (await withContext(services.db, { scope: 'system' }, (tx) => tx.execute<{ locale: 'pt-BR' | 'en' | 'es' }>(sql`select locale from users where id = ${founder}`))).rows;
        const locale = person?.locale ?? 'pt-BR';
        const pct = Math.round((Number(c.used) * 100) / Math.max(1, Number(c.limit_cents)));
        const after: (() => Promise<void>)[] = [];
        await withContext(services.db, { scope: 'system' }, (tx) =>
          notify(
            { tx, services, afterCommit: (fn) => after.push(fn) },
            {
              userIds: [founder],
              category: SPEND_ALERT_CATEGORY.key,
              orgId: null,
              title: SPEND_ALERT_TEXT.title,
              body: SPEND_ALERT_TEXT.body,
              params: {
                pct,
                scope: c.organization_name ?? t(locale, 'scopes.platform'),
                meter: c.meter_key,
                period: c.period,
                used: (Number(c.used) / 100).toFixed(2),
                limit: (Number(c.limit_cents) / 100).toFixed(2),
              },
              link: '/founder/gastos',
              priority: 'urgent',
              data: { spendLimitId: c.id, periodStart: c.period_start },
            },
          ),
        );
        for (const fn of after) await fn();
        sent++;
      }
      await withContext(services.db, { scope: 'system' }, (tx) =>
        writeAudit(tx, {
          action: 'spend.limit.alert',
          outcome: 'success',
          actorType: 'system',
          organizationId: c.organization_id,
          targetType: 'spend_limit',
          targetId: c.id,
          metadata: { periodStart: c.period_start, usedCents: Number(c.used), limitCents: Number(c.limit_cents), alertAtPct: c.alert_at_pct },
        }),
      );
    }
    return { crossings: crossings.length, sent };
  };
}

async function findCrossings(services: Services): Promise<Crossing[]> {
  const r = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx.execute<Crossing>(sql`
      with p as (
        select (now() at time zone ${SPEND_TIME_ZONE})::date as today,
               date_trunc('month', now() at time zone ${SPEND_TIME_ZONE})::date as month
      )
      select l.id, l.scope_type, l.organization_id, o.name as organization_name, l.meter_key, l.period,
             (case when l.period = 'day' then p.today else p.month end)::text as period_start,
             l.limit_cents, l.alert_at_pct,
             coalesce(case when l.measure = 'cost' then c.cost_cents else c.amount_cents end, 0)::bigint as used
      from spend_limits l cross join p
      left join organizations o on o.id = l.organization_id
      left join spend_counters c on c.scope_key = coalesce(l.organization_id::text, 'platform') and c.meter_key = l.meter_key
        and c.period = l.period and c.period_start = case when l.period = 'day' then p.today else p.month end
      where l.deleted_at is null and l.limit_cents > 0
        and coalesce(case when l.measure = 'cost' then c.cost_cents else c.amount_cents end, 0) * 100 >= l.limit_cents * l.alert_at_pct`),
  );
  return r.rows;
}
