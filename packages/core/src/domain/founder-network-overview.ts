import type { Tx } from '@af/db';
import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { defineAction } from '../actions/define';
import { zCountryCode } from '../countries/catalog';
import { S, zId } from './shared';

/**
 * Build 4 — the growth half of the Founder overview (screen 19): recurring revenue per country
 * and currency (amounts in different currencies are never added together), trials and their
 * conversion, churn, partner and affiliate performance, payouts due, support SLAs and the
 * waitlist. Everything can be narrowed to one country (the chips at the top of the screen).
 */

/** Net monthly value of one subscription row (discount while it lasts, annual spread over 12). */
const NET_MRR = sql`(case when s.discount_kind is not null and (s.discount_cycles_remaining is null or s.discount_cycles_remaining > 0)
    then greatest(0, s.unit_price_cents - case when s.discount_kind = 'percent'
         then round(s.unit_price_cents * s.discount_percent_bp / 10000.0)::bigint else s.discount_amount_cents end)
    else s.unit_price_cents end) / case when s.billing_cycle = 'annual' then 12 else 1 end`;

const zAmount = z.object({ currency: z.string(), amountCents: z.number().int() });

export const zNetworkOverview = z.object({
  country: z.string().nullable(),
  /** Countries with clinics or subscriptions, for the chips (most subscriptions first). */
  countries: z.array(z.object({ code: z.string(), subscriptions: z.number().int(), organizations: z.number().int() })),
  mrr: z.array(z.object({ currency: z.string(), mrrCents: z.number().int(), subscriptions: z.number().int(), previousMrrCents: z.number().int(), averageTicketCents: z.number().int() })),
  mrrByCountry: z.array(z.object({ countryCode: z.string(), currency: z.string(), mrrCents: z.number().int(), subscriptions: z.number().int() })),
  mrrHistory: z.array(z.object({ currency: z.string(), points: z.array(z.object({ month: z.string(), mrrCents: z.number().int() })) })),
  trials: z.object({ active: z.number().int(), endingIn7Days: z.number().int(), started90d: z.number().int(), converted90d: z.number().int(), decided90d: z.number().int(), conversionBp: z.number().int().nullable() }),
  churn: z.object({ canceled30d: z.number().int(), base30d: z.number().int(), churnBp: z.number().int().nullable(), pastDue: z.number().int(), suspended: z.number().int() }),
  partners: z.object({
    affiliates: z.number().int(),
    partners: z.number().int(),
    referred90d: z.number().int(),
    paidReferrals90d: z.number().int(),
    commissionAccrued30d: z.array(zAmount),
    balanceAvailable: z.array(zAmount),
    balanceHeld: z.array(zAmount),
    top: z.array(z.object({ partnerId: zId(), name: z.string(), kind: z.enum(['affiliate', 'partner']), sales: z.number().int(), commission: z.array(zAmount) })),
  }),
  payouts: z.object({
    pendingApproval: z.number().int(),
    approvedUnsent: z.number().int(),
    failed30d: z.number().int(),
    due: z.array(z.object({ currency: z.string(), amountCents: z.number().int(), count: z.number().int() })),
  }),
  support: z.object({
    open: z.number().int(),
    unassigned: z.number().int(),
    breachedOpen: z.number().int(),
    firstResponseOnTimeBp30d: z.number().int().nullable(),
    medianFirstResponseMinutes30d: z.number().int().nullable(),
    satisfaction30d: z.number().nullable(),
    ratings30d: z.number().int(),
  }),
  waitlist: z.object({ available: z.boolean(), confirmed: z.number().int(), pending: z.number().int(), joined7d: z.number().int(), referred: z.number().int(), converted: z.number().int() }),
});
export type NetworkOverview = z.infer<typeof zNetworkOverview>;

/** Waitlist numbers come from the growth module (bound by it), so the overview never reaches into its tables. */
export type WaitlistStats = (tx: Tx, country: string | null) => Promise<Omit<NetworkOverview['waitlist'], 'available'>>;
let waitlistStats: WaitlistStats | null = null;
export function bindWaitlistStats(fn: WaitlistStats | null): void {
  waitlistStats = fn;
}

const n = (v: unknown) => Number(v ?? 0);
const amounts = (rows: { currency: string; amount: unknown }[]) => rows.filter((r) => n(r.amount) !== 0).map((r) => ({ currency: r.currency, amountCents: n(r.amount) }));

export const networkOverview = defineAction({
  auth: 'session',
  tenant: 'none',
  id: 'platform.overview.network',
  method: 'GET',
  path: '/founder/overview/network',
  summary: S(
    'Visão geral: receita por país e moeda, testes, conversão, cancelamento, parceiros, repasses, suporte e lista de espera',
    'Overview: revenue by country and currency, trials, conversion, churn, partners, payouts, support and waitlist',
    'Visión general: ingresos por país y moneda, pruebas, conversión, cancelación, socios, pagos, soporte y lista de espera',
  ),
  tags: ['founder'],
  permission: 'platform.overview.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ country: zCountryCode().optional() }),
  output: zNetworkOverview,
  handler: async (ctx, input) => {
    const { tx } = ctx;
    const now = ctx.services.now();
    const country = input.country ?? null;
    // A subscription belongs to its clinic's country (older rows may not carry their own).
    const subCountry: SQL = country ? sql`and coalesce(s.country_code, (select o2.country_code from organizations o2 where o2.id = s.organization_id)) = ${country}` : sql``;
    const orgCountry: SQL = country ? sql`and o.country_code = ${country}` : sql``;

    const chips = await tx.execute<{ code: string; subs: number; orgs: number }>(sql`
      select o.country_code as code, count(distinct s.id)::int as subs, count(distinct o.id)::int as orgs
      from organizations o
      left join subscriptions s on s.organization_id = o.id and s.deleted_at is null and s.status in ('trialing', 'active', 'past_due')
      where o.deleted_at is null
      group by o.country_code
      order by subs desc, orgs desc, code`);

    // Live MRR per country and currency, and the same a month ago (for the change line).
    const live = await tx.execute<{ country_code: string | null; currency: string; mrr: number; subs: number }>(sql`
      select coalesce(s.country_code, o.country_code) as country_code, s.currency, sum(${NET_MRR})::bigint as mrr, count(*)::int as subs
      from subscriptions s join organizations o on o.id = s.organization_id
      where s.deleted_at is null and s.status in ('active', 'past_due') ${subCountry}
      group by 1, 2
      order by mrr desc`);
    const history = await tx.execute<{ currency: string; month: string; mrr: number }>(sql`
      with months as (
        select (date_trunc('month', ${now}::timestamptz) - make_interval(months => g))::date as month_start from generate_series(0, 11) g
      ), currencies as (
        select distinct s.currency from subscriptions s where s.deleted_at is null ${subCountry}
      )
      select c.currency, to_char(m.month_start, 'YYYY-MM') as month, coalesce(sum(case when s.id is null then 0 else ${NET_MRR} end), 0)::bigint as mrr
      from currencies c cross join months m
      left join subscriptions s
        on s.deleted_at is null and s.currency = c.currency ${subCountry}
       and s.status not in ('paused', 'incomplete')
       and s.started_at < least(m.month_start + interval '1 month', ${now}::timestamptz)
       and (s.ended_at is null or s.ended_at >= least(m.month_start + interval '1 month', ${now}::timestamptz))
       and (s.trial_ends_at is null or s.trial_ends_at <= least(m.month_start + interval '1 month', ${now}::timestamptz))
      group by c.currency, m.month_start
      order by c.currency, m.month_start`);
    const byCurrency = new Map<string, { mrrCents: number; subscriptions: number }>();
    for (const r of live.rows) {
      const e = byCurrency.get(r.currency) ?? { mrrCents: 0, subscriptions: 0 };
      e.mrrCents += n(r.mrr);
      e.subscriptions += n(r.subs);
      byCurrency.set(r.currency, e);
    }
    const historyByCurrency = new Map<string, { month: string; mrrCents: number }[]>();
    for (const r of history.rows) historyByCurrency.set(r.currency, [...(historyByCurrency.get(r.currency) ?? []), { month: r.month, mrrCents: n(r.mrr) }]);
    const mrr = [...byCurrency.entries()]
      .map(([currency, e]) => {
        const points = historyByCurrency.get(currency) ?? [];
        return {
          currency,
          mrrCents: e.mrrCents,
          subscriptions: e.subscriptions,
          previousMrrCents: points[points.length - 2]?.mrrCents ?? 0,
          averageTicketCents: e.subscriptions ? Math.round(e.mrrCents / e.subscriptions) : 0,
        };
      })
      .sort((a, b) => b.subscriptions - a.subscriptions || a.currency.localeCompare(b.currency));

    const subs = await tx.execute<Record<string, number>>(sql`
      select
        count(*) filter (where s.status = 'trialing')::int as trials,
        count(*) filter (where s.status = 'trialing' and s.trial_ends_at <= ${now}::timestamptz + interval '7 days')::int as ending,
        count(*) filter (where s.trial_ends_at is not null and s.started_at > ${now}::timestamptz - interval '90 days')::int as started,
        count(*) filter (where s.trial_ends_at is not null and s.started_at > ${now}::timestamptz - interval '90 days' and s.status <> 'trialing')::int as decided,
        count(*) filter (where s.trial_ends_at is not null and s.started_at > ${now}::timestamptz - interval '90 days' and s.paid_invoices > 0)::int as converted,
        count(*) filter (where s.canceled_at > ${now}::timestamptz - interval '30 days' and s.status <> 'trialing' and s.paid_invoices > 0)::int as canceled,
        count(*) filter (where s.started_at <= ${now}::timestamptz - interval '30 days' and s.paid_invoices > 0
                          and (s.ended_at is null or s.ended_at > ${now}::timestamptz - interval '30 days'))::int as base,
        count(*) filter (where s.status = 'past_due')::int as past_due,
        count(*) filter (where s.status = 'suspended')::int as suspended
      from subscriptions s
      where s.deleted_at is null ${subCountry}`);
    const sb = subs.rows[0] ?? {};

    // Partners and affiliates (referrals narrowed to the referred clinic's country).
    const partnerCounts = await tx.execute<Record<string, number>>(sql`
      select
        (select count(*)::int from partners where deleted_at is null and status = 'active' and kind = 'affiliate') as affiliates,
        (select count(*)::int from partners where deleted_at is null and status = 'active' and kind = 'partner') as partners,
        (select count(*)::int from partner_attributions a join organizations o on o.id = a.referred_organization_id
          where a.deleted_at is null and a.status = 'active' and a.attributed_at > ${now}::timestamptz - interval '90 days' ${orgCountry}) as referred,
        (select count(*)::int from partner_attributions a join organizations o on o.id = a.referred_organization_id
          where a.deleted_at is null and a.status = 'active' and a.first_paid_at > ${now}::timestamptz - interval '90 days' ${orgCountry}) as paid`);
    const pc = partnerCounts.rows[0] ?? {};
    const accrued = await tx.execute<{ currency: string; amount: number }>(sql`
      select e.currency, sum(e.amount_cents)::bigint as amount
      from commission_entries e left join organizations o on o.id = e.referred_organization_id
      where e.kind in ('accrual', 'reversal') and e.created_at > ${now}::timestamptz - interval '30 days' ${orgCountry}
      group by e.currency order by e.currency`);
    const balances = await tx.execute<{ currency: string; available: number; held: number }>(sql`
      select e.currency,
             sum(e.amount_cents) filter (where e.available_at <= ${now}::timestamptz)::bigint as available,
             sum(e.amount_cents) filter (where e.available_at > ${now}::timestamptz)::bigint as held
      from commission_entries e join partners p on p.id = e.partner_id and p.deleted_at is null
      group by e.currency order by e.currency`);
    const top = await tx.execute<{ partner_id: string; name: string; kind: 'affiliate' | 'partner'; sales: number; currency: string | null; amount: number | null }>(sql`
      with sales as (
        select a.partner_id, count(*)::int as sales
        from partner_attributions a join organizations o on o.id = a.referred_organization_id
        where a.deleted_at is null and a.status = 'active' and a.first_paid_at > ${now}::timestamptz - interval '12 months' ${orgCountry}
        group by a.partner_id
      ), ranked as (
        select p.id, p.display_name, p.kind, s.sales from sales s join partners p on p.id = s.partner_id and p.deleted_at is null
        order by s.sales desc, p.display_name limit 5
      )
      select r.id as partner_id, r.display_name as name, r.kind, r.sales, e.currency, sum(e.amount_cents)::bigint as amount
      from ranked r
      left join commission_entries e on e.partner_id = r.id and e.kind in ('accrual', 'reversal') and e.created_at > ${now}::timestamptz - interval '12 months'
      group by r.id, r.display_name, r.kind, r.sales, e.currency
      order by r.sales desc, r.display_name, e.currency`);
    const topMap = new Map<string, { partnerId: string; name: string; kind: 'affiliate' | 'partner'; sales: number; commission: { currency: string; amountCents: number }[] }>();
    for (const r of top.rows) {
      const e = topMap.get(r.partner_id) ?? { partnerId: r.partner_id, name: r.name, kind: r.kind, sales: n(r.sales), commission: [] };
      if (r.currency && n(r.amount) !== 0) e.commission.push({ currency: r.currency, amountCents: n(r.amount) });
      topMap.set(r.partner_id, e);
    }

    const payoutRows = await tx.execute<{ currency: string; amount: number; count: number }>(sql`
      select currency, sum(amount_cents)::bigint as amount, count(*)::int as count
      from payment_payouts
      where deleted_at is null and direction = 'outgoing' and status in ('pending_approval', 'approved', 'processing')
      group by currency order by currency`);
    const payoutCounts = await tx.execute<Record<string, number>>(sql`
      select
        count(*) filter (where status = 'pending_approval')::int as pending,
        count(*) filter (where status = 'approved')::int as approved,
        count(*) filter (where status = 'failed' and updated_at > ${now}::timestamptz - interval '30 days')::int as failed
      from payment_payouts where deleted_at is null and direction = 'outgoing'`);
    const po = payoutCounts.rows[0] ?? {};

    const support = await tx.execute<Record<string, number | null>>(sql`
      select
        count(*) filter (where t.status not in ('resolved', 'closed'))::int as open,
        count(*) filter (where t.status not in ('resolved', 'closed') and t.assignee_user_id is null)::int as unassigned,
        count(*) filter (where t.status not in ('resolved', 'closed') and (t.first_response_breached_at is not null or t.resolution_breached_at is not null))::int as breached,
        count(*) filter (where t.first_responded_at > ${now}::timestamptz - interval '30 days')::int as responded,
        count(*) filter (where t.first_responded_at > ${now}::timestamptz - interval '30 days' and t.first_responded_at <= t.first_response_due_at)::int as on_time,
        (percentile_cont(0.5) within group (order by extract(epoch from (t.first_responded_at - t.created_at)) / 60)
          filter (where t.first_responded_at > ${now}::timestamptz - interval '30 days'))::int as median_minutes,
        avg(t.satisfaction_score) filter (where t.satisfaction_score is not null and t.resolved_at > ${now}::timestamptz - interval '30 days') as satisfaction,
        count(*) filter (where t.satisfaction_score is not null and t.resolved_at > ${now}::timestamptz - interval '30 days')::int as ratings
      from support_tickets t left join organizations o on o.id = t.organization_id
      where t.deleted_at is null ${country ? sql`and o.country_code = ${country}` : sql``}`);
    const sp = support.rows[0] ?? {};
    const responded = n(sp.responded);

    const wl = waitlistStats ? await waitlistStats(tx, country) : null;
    const started = n(sb.started);
    const decided = n(sb.decided);
    const base = n(sb.base);
    return {
      country,
      countries: chips.rows.map((r) => ({ code: r.code, subscriptions: n(r.subs), organizations: n(r.orgs) })),
      mrr,
      mrrByCountry: live.rows.map((r) => ({ countryCode: r.country_code ?? 'BR', currency: r.currency, mrrCents: n(r.mrr), subscriptions: n(r.subs) })),
      mrrHistory: [...historyByCurrency.entries()].filter(([c]) => byCurrency.has(c) || (historyByCurrency.get(c) ?? []).some((p) => p.mrrCents > 0)).map(([currency, points]) => ({ currency, points })),
      trials: {
        active: n(sb.trials),
        endingIn7Days: n(sb.ending),
        started90d: started,
        converted90d: n(sb.converted),
        decided90d: decided,
        conversionBp: decided > 0 ? Math.round((n(sb.converted) * 10_000) / decided) : null,
      },
      churn: { canceled30d: n(sb.canceled), base30d: base, churnBp: base > 0 ? Math.round((n(sb.canceled) * 10_000) / base) : null, pastDue: n(sb.past_due), suspended: n(sb.suspended) },
      partners: {
        affiliates: n(pc.affiliates),
        partners: n(pc.partners),
        referred90d: n(pc.referred),
        paidReferrals90d: n(pc.paid),
        commissionAccrued30d: amounts(accrued.rows),
        balanceAvailable: amounts(balances.rows.map((r) => ({ currency: r.currency, amount: r.available }))),
        balanceHeld: amounts(balances.rows.map((r) => ({ currency: r.currency, amount: r.held }))),
        top: [...topMap.values()],
      },
      payouts: {
        pendingApproval: n(po.pending),
        approvedUnsent: n(po.approved),
        failed30d: n(po.failed),
        due: payoutRows.rows.map((r) => ({ currency: r.currency, amountCents: n(r.amount), count: n(r.count) })),
      },
      support: {
        open: n(sp.open),
        unassigned: n(sp.unassigned),
        breachedOpen: n(sp.breached),
        firstResponseOnTimeBp30d: responded > 0 ? Math.round((n(sp.on_time) * 10_000) / responded) : null,
        medianFirstResponseMinutes30d: sp.median_minutes === null || sp.median_minutes === undefined ? null : n(sp.median_minutes),
        satisfaction30d: sp.satisfaction === null || sp.satisfaction === undefined ? null : Math.round(Number(sp.satisfaction) * 10) / 10,
        ratings30d: n(sp.ratings),
      },
      waitlist: wl ? { available: true, ...wl } : { available: false, confirmed: 0, pending: 0, joined7d: 0, referred: 0, converted: 0 },
    };
  },
});

export const networkOverviewActions = [networkOverview];
