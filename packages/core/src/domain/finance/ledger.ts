import { sql, type SQL } from 'drizzle-orm';
import type { Tx } from '@af/db';
import { prorate, settlementSchedule, type Period } from './calc';

/**
 * Read models of the finance views, computed from the sources of truth (never copied):
 * - revenue: patient charges paid in the period (cash basis), refunds that succeeded in it, the
 *   provider's and the platform's fees, and receivables the clinic recorded as paid outside the
 *   payments layer. Attribution: a charge for a treatment session belongs to its unit, professional
 *   and procedure; a Beauty Plan charge is split over the plan's items in proportion to their prices;
 *   any other charge stays unattributed.
 * - session costs: completed sessions — products consumed by lot (lot unit cost × quantity of the
 *   stock movement of each record application) and time (minutes × the professional's and the
 *   room's hourly cost effective that day).
 * - cash flow and receivables: open charges by due date, expenses, card installments.
 * Every amount is per currency; nothing is converted. Amounts are rounded per line, half away from
 * zero, in the minor units of their currency.
 */

export interface Scope {
  readonly orgId: string;
  readonly clinicId: string | null;
  readonly timeZone: string;
}

export const SESSION_SOURCES = ['treatment_session', 'session'] as const;
const sessionSources = sql`('treatment_session', 'session')`;
/** Charge statuses that are still owed when not resolved. */
export const OPEN_STATUSES = ['pending', 'processing', 'requires_action', 'failed', 'expired'] as const;

const bounds = (p: Period, tz: string) =>
  sql`(select (${p.from}::date)::timestamp at time zone ${tz} as lo, ((${p.to}::date) + 1)::timestamp at time zone ${tz} as hi)`;
const chargeUnit = (s: Scope) => (s.clinicId ? sql`and c.clinic_id = ${s.clinicId}::uuid` : sql``);

// ── Revenue ────────────────────────────────────────────────────────────────────────────

export interface RevenueLine {
  currency: string;
  clinicId: string | null;
  professionalId: string | null;
  procedureId: string | null;
  gross: number;
  refunds: number;
  fees: number;
  charges: number;
}

interface RawRevenue extends Record<string, unknown> {
  currency: string;
  clinic_id: string | null;
  professional_id: string | null;
  procedure_id: string | null;
  plan_id: string | null;
  gross: number;
  refunds: number;
  fees: number;
  charges: number;
}

export async function loadRevenue(tx: Tx, s: Scope, p: Period): Promise<RevenueLine[]> {
  const r = await tx.execute<RawRevenue>(sql`
    with b as ${bounds(p, s.timeZone)},
    rf as (
      select r.charge_id, sum(r.amount_cents)::bigint as cents
      from payment_refunds r, b
      where r.organization_id = ${s.orgId} and r.status = 'succeeded' and r.deleted_at is null and r.created_at >= b.lo and r.created_at < b.hi
      group by r.charge_id),
    outside as (
      select w.charge_id from finance_receivable_resolutions w
      where w.organization_id = ${s.orgId} and w.deleted_at is null and w.kind = 'paid_outside' and w.settled_on between ${p.from}::date and ${p.to}::date),
    ids as (
      select c.id from payment_charges c, b
      where c.organization_id = ${s.orgId} and c.purpose = 'patient' and c.deleted_at is null and c.paid_at is not null and c.paid_at >= b.lo and c.paid_at < b.hi
      union select charge_id from rf
      union select charge_id from outside),
    ch as (
      select c.id, c.clinic_id, c.currency, c.source_type, c.source_id,
        (case when (c.paid_at >= b.lo and c.paid_at < b.hi) or exists (select 1 from outside o where o.charge_id = c.id) then c.amount_cents else 0 end)::bigint as gross,
        (case when c.paid_at >= b.lo and c.paid_at < b.hi then coalesce(c.provider_fee_cents, 0) + c.application_fee_cents else 0 end)::bigint as fees,
        coalesce(rf.cents, 0)::bigint as refunds
      from ids join payment_charges c on c.id = ids.id cross join b left join rf on rf.charge_id = c.id
      where c.organization_id = ${s.orgId} and c.purpose = 'patient' and c.deleted_at is null ${chargeUnit(s)})
    select ch.currency,
      coalesce(ch.clinic_id, ts.clinic_id, bp.clinic_id) as clinic_id,
      coalesce(ts.professional_id, bp.professional_id) as professional_id,
      ts.procedure_id,
      bp.id as plan_id,
      sum(ch.gross)::bigint as gross, sum(ch.refunds)::bigint as refunds, sum(ch.fees)::bigint as fees,
      count(*)::int as charges,
      case when bp.id is not null then ch.id end as plan_charge
    from ch
    left join treatment_sessions ts on ch.source_type in ${sessionSources} and ts.id = ch.source_id and ts.organization_id = ${s.orgId}
    left join beauty_plans bp on ch.source_type = 'beauty_plan' and bp.id = ch.source_id and bp.organization_id = ${s.orgId}
    group by 1, 2, 3, 4, 5, plan_charge`);
  const lines: RevenueLine[] = [];
  const planRows = r.rows.filter((x) => x.plan_id);
  const items = new Map<string, { procedureId: string | null; price: number }[]>();
  if (planRows.length) {
    const planIds = [...new Set(planRows.map((x) => x.plan_id as string))];
    const it = await tx.execute<{ plan_id: string; procedure_id: string | null; price_cents: number }>(sql`
      select plan_id, procedure_id, price_cents from beauty_plan_items
      where organization_id = ${s.orgId} and deleted_at is null and plan_id in (${sql.join(
        planIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})
      order by plan_id, position, id`);
    for (const row of it.rows)
      items.set(row.plan_id, [
        ...(items.get(row.plan_id) ?? []),
        { procedureId: row.procedure_id, price: Number(row.price_cents) },
      ]);
  }
  for (const row of r.rows) {
    const base = { currency: row.currency, clinicId: row.clinic_id, professionalId: row.professional_id };
    const planItems = row.plan_id ? (items.get(row.plan_id) ?? []) : [];
    if (!row.plan_id || planItems.length === 0) {
      lines.push({
        ...base,
        procedureId: row.procedure_id,
        gross: Number(row.gross),
        refunds: Number(row.refunds),
        fees: Number(row.fees),
        charges: row.charges,
      });
      continue;
    }
    const parts = prorate(
      { gross: Number(row.gross), refunds: Number(row.refunds), fees: Number(row.fees) },
      planItems.map((i) => i.price),
    );
    parts.forEach((part, i) =>
      lines.push({
        ...base,
        procedureId: planItems[i]!.procedureId,
        ...part,
        charges: i === 0 ? row.charges : 0,
      }),
    );
  }
  return lines;
}

export interface DayAmounts {
  day: string;
  currency: string;
  gross: number;
  refunds: number;
  fees: number;
}

/** Revenue per local day (paid, paid outside, refunded, fees). */
export async function loadRevenueByDay(tx: Tx, s: Scope, p: Period): Promise<DayAmounts[]> {
  const r = await tx.execute<{
    day: string;
    currency: string;
    gross: number;
    refunds: number;
    fees: number;
  }>(sql`
    with b as ${bounds(p, s.timeZone)},
    x as (
      select (c.paid_at at time zone ${s.timeZone})::date as day, c.currency, c.amount_cents as gross, 0::bigint as refunds,
        (coalesce(c.provider_fee_cents, 0) + c.application_fee_cents)::bigint as fees
      from payment_charges c, b
      where c.organization_id = ${s.orgId} and c.purpose = 'patient' and c.deleted_at is null and c.paid_at is not null and c.paid_at >= b.lo and c.paid_at < b.hi ${chargeUnit(s)}
      union all
      select w.settled_on, c.currency, c.amount_cents, 0, 0
      from finance_receivable_resolutions w join payment_charges c on c.id = w.charge_id
      where w.organization_id = ${s.orgId} and w.deleted_at is null and w.kind = 'paid_outside' and w.settled_on between ${p.from}::date and ${p.to}::date
        and c.purpose = 'patient' and c.deleted_at is null ${chargeUnit(s)}
      union all
      select (r.created_at at time zone ${s.timeZone})::date, c.currency, 0, r.amount_cents, 0
      from payment_refunds r join payment_charges c on c.id = r.charge_id, b
      where r.organization_id = ${s.orgId} and r.status = 'succeeded' and r.deleted_at is null and r.created_at >= b.lo and r.created_at < b.hi
        and c.purpose = 'patient' and c.deleted_at is null ${chargeUnit(s)})
    select day::text as day, currency, sum(gross)::bigint as gross, sum(refunds)::bigint as refunds, sum(fees)::bigint as fees
    from x group by day, currency order by day, currency`);
  return r.rows.map((x) => ({
    day: x.day,
    currency: x.currency,
    gross: Number(x.gross),
    refunds: Number(x.refunds),
    fees: Number(x.fees),
  }));
}

// ── Session costs ──────────────────────────────────────────────────────────────────────

export interface ProcedureSessions {
  procedureId: string | null;
  sessions: number;
  minutes: number;
  missingProfessionalRate: number;
  missingRoomRate: number;
  untrackedApplications: number;
  missingCostApplications: number;
  /** Per currency: products, professional time and room time. */
  amounts: Map<string, { product: number; professionalTime: number; roomTime: number }>;
}

interface RawCost extends Record<string, unknown> {
  k: 'session' | 'pro' | 'room' | 'product' | 'flags';
  procedure_id: string | null;
  currency: string | null;
  n: number;
  minutes: number;
  a: number;
  b: number;
  cents: number;
}

export async function loadSessionCosts(
  tx: Tx,
  s: Scope,
  p: Period,
): Promise<Map<string | null, ProcedureSessions>> {
  const unit = s.clinicId ? sql`and ts.clinic_id = ${s.clinicId}::uuid` : sql``;
  const r = await tx.execute<RawCost>(sql`
    with b as ${bounds(p, s.timeZone)},
    ss as (
      select ts.id, ts.clinic_id, ts.procedure_id, ts.professional_id, bk.room_id,
        (ts.completed_at at time zone cl.time_zone)::date as day,
        greatest(1, round(extract(epoch from (case
          when ts.started_at is not null and ts.completed_at > ts.started_at and ts.completed_at - ts.started_at <= interval '10 hours' then ts.completed_at - ts.started_at
          when ts.ends_at is not null then ts.ends_at - ts.starts_at
          else make_interval(mins => coalesce(pr.duration_minutes, 60)) end)) / 60))::int as minutes
      from treatment_sessions ts cross join b
      join clinics cl on cl.id = ts.clinic_id
      left join procedures pr on pr.id = ts.procedure_id
      left join agenda_bookings bk on bk.session_id = ts.id
      where ts.organization_id = ${s.orgId} and ts.status = 'completed' and ts.deleted_at is null
        and ts.completed_at >= b.lo and ts.completed_at < b.hi ${unit}),
    t as (
      select ss.*, prate.hourly_cost_cents as pro_rate, prate.currency as pro_cur, rrate.hourly_cost_cents as room_rate, rrate.currency as room_cur
      from ss
      left join lateral (
        select fr.hourly_cost_cents, fr.currency from finance_cost_rates fr
        where fr.clinic_id = ss.clinic_id and fr.kind = 'professional' and fr.deleted_at is null and fr.effective_from <= ss.day
          and (fr.subject_id = ss.professional_id or fr.subject_id is null)
        order by (fr.subject_id is null), fr.effective_from desc limit 1) prate on true
      left join lateral (
        select fr.hourly_cost_cents, fr.currency from finance_cost_rates fr
        where fr.clinic_id = ss.clinic_id and fr.kind = 'room' and fr.deleted_at is null and fr.effective_from <= ss.day
          and (fr.subject_id = ss.room_id or fr.subject_id is null)
        order by (fr.subject_id is null), fr.effective_from desc limit 1) rrate on true),
    apps as (
      select ss.procedure_id, a.lot_id, l.unit_cost_cents, l.currency, m.quantity
      from ss
      join clinical_records cr on cr.session_id = ss.id and cr.deleted_at is null
      join record_applications a on a.record_id = cr.id and a.deleted_at is null
      left join stock_lots l on l.id = a.lot_id
      left join stock_movements m on m.id = a.stock_movement_id)
    select 'session' as k, procedure_id, null::text as currency, count(*)::int as n, sum(minutes)::bigint as minutes,
      (count(*) filter (where pro_rate is null))::int as a, (count(*) filter (where room_rate is null))::int as b, 0::bigint as cents
    from t group by procedure_id
    union all
    select 'pro', procedure_id, pro_cur, 0, 0, 0, 0, sum(round(minutes::numeric * pro_rate / 60))::bigint from t where pro_rate is not null group by procedure_id, pro_cur
    union all
    select 'room', procedure_id, room_cur, 0, 0, 0, 0, sum(round(minutes::numeric * room_rate / 60))::bigint from t where room_rate is not null group by procedure_id, room_cur
    union all
    select 'product', procedure_id, currency, 0, 0, 0, 0, sum(round((-quantity) * unit_cost_cents))::bigint
    from apps where unit_cost_cents is not null and quantity is not null group by procedure_id, currency
    union all
    select 'flags', procedure_id, null, 0, 0, (count(*) filter (where lot_id is null))::int,
      (count(*) filter (where lot_id is not null and (unit_cost_cents is null or quantity is null)))::int, 0
    from apps group by procedure_id`);
  const out = new Map<string | null, ProcedureSessions>();
  const of = (id: string | null) => {
    let row = out.get(id);
    if (!row) {
      row = {
        procedureId: id,
        sessions: 0,
        minutes: 0,
        missingProfessionalRate: 0,
        missingRoomRate: 0,
        untrackedApplications: 0,
        missingCostApplications: 0,
        amounts: new Map(),
      };
      out.set(id, row);
    }
    return row;
  };
  const money = (row: ProcedureSessions, currency: string) => {
    let m = row.amounts.get(currency);
    if (!m) {
      m = { product: 0, professionalTime: 0, roomTime: 0 };
      row.amounts.set(currency, m);
    }
    return m;
  };
  for (const x of r.rows) {
    const row = of(x.procedure_id);
    if (x.k === 'session') {
      row.sessions = x.n;
      row.minutes = Number(x.minutes);
      row.missingProfessionalRate = x.a;
      row.missingRoomRate = x.b;
    } else if (x.k === 'flags') {
      row.untrackedApplications = x.a;
      row.missingCostApplications = x.b;
    } else {
      const m = money(row, x.currency as string);
      if (x.k === 'pro') m.professionalTime += Number(x.cents);
      else if (x.k === 'room') m.roomTime += Number(x.cents);
      else m.product += Number(x.cents);
    }
  }
  return out;
}

/** Bookings per procedure (sessions not cancelled) starting in [from, to) — the demand signal. */
export async function loadBookings(
  tx: Tx,
  orgId: string,
  from: Date,
  to: Date,
): Promise<Map<string, number>> {
  const r = await tx.execute<{ procedure_id: string; n: number }>(sql`
    select procedure_id, count(*)::int as n from treatment_sessions
    where organization_id = ${orgId} and procedure_id is not null and deleted_at is null and status <> 'cancelled'
      and starts_at >= ${from.toISOString()}::timestamptz and starts_at < ${to.toISOString()}::timestamptz
    group by procedure_id`);
  return new Map(r.rows.map((x) => [x.procedure_id, x.n]));
}

// ── Receivables ────────────────────────────────────────────────────────────────────────

/** SQL condition: the charge `c` is still owed (open or expired, not resolved by the clinic). */
export function openReceivable(orgId: string): SQL {
  return sql`c.organization_id = ${orgId} and c.purpose = 'patient' and c.deleted_at is null
    and c.status in ('pending', 'processing', 'requires_action', 'failed', 'expired')
    and not exists (select 1 from finance_receivable_resolutions w where w.charge_id = c.id and w.deleted_at is null)`;
}

/** The local due date of a charge (its payment link's expiry). */
export const dueDate = (tz: string) => sql`(c.expires_at at time zone ${tz})::date`;

export interface AgeingRow {
  currency: string;
  current: number;
  d1_30: number;
  d31_60: number;
  d61_90: number;
  d90_plus: number;
  count: number;
  overdueCount: number;
}

export async function loadAgeing(
  tx: Tx,
  s: Scope,
  today: string,
  patientId?: string | null,
): Promise<AgeingRow[]> {
  const r = await tx.execute<{
    currency: string;
    current: number;
    d1_30: number;
    d31_60: number;
    d61_90: number;
    d90_plus: number;
    count: number;
    overdue_count: number;
  }>(sql`
    with x as (
      select c.currency, c.amount_cents as amount, (${today}::date - ${dueDate(s.timeZone)}) as late
      from payment_charges c
      where ${openReceivable(s.orgId)} ${chargeUnit(s)} ${patientId ? sql`and c.payer_party_type = 'patient' and c.payer_party_id = ${patientId}::uuid` : sql``})
    select currency,
      coalesce(sum(amount) filter (where late <= 0), 0)::bigint as current,
      coalesce(sum(amount) filter (where late between 1 and 30), 0)::bigint as d1_30,
      coalesce(sum(amount) filter (where late between 31 and 60), 0)::bigint as d31_60,
      coalesce(sum(amount) filter (where late between 61 and 90), 0)::bigint as d61_90,
      coalesce(sum(amount) filter (where late > 90), 0)::bigint as d90_plus,
      count(*)::int as count, (count(*) filter (where late > 0))::int as overdue_count
    from x group by currency order by currency`);
  return r.rows.map((x) => ({
    currency: x.currency,
    current: Number(x.current),
    d1_30: Number(x.d1_30),
    d31_60: Number(x.d31_60),
    d61_90: Number(x.d61_90),
    d90_plus: Number(x.d90_plus),
    count: x.count,
    overdueCount: x.overdue_count,
  }));
}

/** Open receivables overdue by more than `days` (count and amount per currency). */
export async function loadOverdue(
  tx: Tx,
  s: Scope,
  today: string,
  days: number,
): Promise<{ currency: string; count: number; cents: number }[]> {
  const r = await tx.execute<{ currency: string; count: number; cents: number }>(sql`
    select c.currency, count(*)::int as count, sum(c.amount_cents)::bigint as cents
    from payment_charges c
    where ${openReceivable(s.orgId)} ${chargeUnit(s)} and ${dueDate(s.timeZone)} < ${today}::date - ${days}::int
    group by c.currency order by c.currency`);
  return r.rows.map((x) => ({ currency: x.currency, count: x.count, cents: Number(x.cents) }));
}

// ── Cash flow ──────────────────────────────────────────────────────────────────────────

export interface CashDay {
  day: string;
  currency: string;
  /** received (in), paid (out), expected in / out (from today on). */
  kind: 'received' | 'expected_in' | 'paid_out' | 'expected_out';
  cents: number;
}

/**
 * Money in and out per local day over the period: payments received (or their card installments as
 * they fall due), payments recorded outside the payments layer, refunds and fees paid, expenses
 * paid; and from today on, what is expected: open charges by due date, future installments and
 * unpaid expenses by due date. Overdue amounts (due before today) are returned apart.
 */
export async function loadCashFlow(
  tx: Tx,
  s: Scope,
  p: Period,
  today: string,
  mode: 'upfront' | 'per_installment',
) {
  const split = mode === 'per_installment';
  const expUnit = s.clinicId ? sql`and e.clinic_id = ${s.clinicId}::uuid` : sql``;
  const days: CashDay[] = [];
  const r = await tx.execute<{ day: string; currency: string; kind: CashDay['kind']; cents: number }>(sql`
    with b as ${bounds(p, s.timeZone)},
    x as (
      select (c.paid_at at time zone ${s.timeZone})::date as day, c.currency, 'received' as kind, c.amount_cents as cents
      from payment_charges c, b
      where c.organization_id = ${s.orgId} and c.purpose = 'patient' and c.deleted_at is null and c.paid_at is not null and c.paid_at >= b.lo and c.paid_at < b.hi ${chargeUnit(s)}
        ${split ? sql`and not (c.method = 'card' and coalesce(c.installments, 1) > 1)` : sql``}
      union all
      select w.settled_on, c.currency, 'received', w.amount_cents
      from finance_receivable_resolutions w join payment_charges c on c.id = w.charge_id
      where w.organization_id = ${s.orgId} and w.deleted_at is null and w.kind = 'paid_outside' and w.settled_on between ${p.from}::date and ${p.to}::date
        and c.deleted_at is null ${chargeUnit(s)}
      union all
      select (c.paid_at at time zone ${s.timeZone})::date, c.currency, 'paid_out', (coalesce(c.provider_fee_cents, 0) + c.application_fee_cents)::bigint
      from payment_charges c, b
      where c.organization_id = ${s.orgId} and c.purpose = 'patient' and c.deleted_at is null and c.paid_at is not null and c.paid_at >= b.lo and c.paid_at < b.hi ${chargeUnit(s)}
        and (coalesce(c.provider_fee_cents, 0) + c.application_fee_cents) > 0
      union all
      select (r.created_at at time zone ${s.timeZone})::date, r.currency, 'paid_out', r.amount_cents
      from payment_refunds r join payment_charges c on c.id = r.charge_id, b
      where r.organization_id = ${s.orgId} and r.status = 'succeeded' and r.deleted_at is null and r.created_at >= b.lo and r.created_at < b.hi
        and c.purpose = 'patient' and c.deleted_at is null ${chargeUnit(s)}
      union all
      select e.paid_on, e.currency, 'paid_out', e.amount_cents
      from finance_expenses e
      where e.organization_id = ${s.orgId} and e.deleted_at is null and e.paid_on between ${p.from}::date and ${p.to}::date ${expUnit}
      union all
      select ${dueDate(s.timeZone)}, c.currency, 'expected_in', c.amount_cents
      from payment_charges c
      where ${openReceivable(s.orgId)} ${chargeUnit(s)}
        and c.expires_at >= ((greatest(${p.from}::date, ${today}::date))::timestamp at time zone ${s.timeZone})
        and c.expires_at < (((${p.to}::date) + 1)::timestamp at time zone ${s.timeZone})
      union all
      select e.due_on, e.currency, 'expected_out', e.amount_cents
      from finance_expenses e
      where e.organization_id = ${s.orgId} and e.deleted_at is null and e.paid_on is null
        and e.due_on between greatest(${p.from}::date, ${today}::date) and ${p.to}::date ${expUnit})
    select day::text as day, currency, kind, sum(cents)::bigint as cents from x group by day, currency, kind order by day`);
  for (const x of r.rows)
    days.push({ day: x.day, currency: x.currency, kind: x.kind, cents: Number(x.cents) });

  if (split) {
    // Card payments in installments reach the clinic one part every 30 days (up to 36 parts).
    const c = await tx.execute<{
      paid_on: string;
      currency: string;
      amount: number;
      installments: number;
    }>(sql`
      with b as ${bounds(p, s.timeZone)}
      select (c.paid_at at time zone ${s.timeZone})::date::text as paid_on, c.currency, c.amount_cents as amount, c.installments
      from payment_charges c, b
      where c.organization_id = ${s.orgId} and c.purpose = 'patient' and c.deleted_at is null and c.paid_at is not null
        and c.method = 'card' and coalesce(c.installments, 1) > 1
        and c.paid_at < b.hi and c.paid_at >= b.lo - make_interval(days => 30 * c.installments + 1) ${chargeUnit(s)}`);
    for (const row of c.rows) {
      for (const part of settlementSchedule(
        Number(row.amount),
        row.installments,
        row.paid_on,
        'per_installment',
      )) {
        if (part.date < p.from || part.date > p.to) continue;
        days.push({
          day: part.date,
          currency: row.currency,
          kind: part.date <= today ? 'received' : 'expected_in',
          cents: part.amountCents,
        });
      }
    }
  }

  const overdue = await tx.execute<{ currency: string; kind: 'in' | 'out'; cents: number }>(sql`
    select c.currency, 'in' as kind, sum(c.amount_cents)::bigint as cents from payment_charges c
    where ${openReceivable(s.orgId)} ${chargeUnit(s)} and c.expires_at < ((${today}::date)::timestamp at time zone ${s.timeZone})
    group by c.currency
    union all
    select e.currency, 'out', sum(e.amount_cents)::bigint from finance_expenses e
    where e.organization_id = ${s.orgId} and e.deleted_at is null and e.paid_on is null and e.due_on < ${today}::date ${expUnit}
    group by e.currency`);
  return {
    days,
    overdue: overdue.rows.map((x) => ({ currency: x.currency, kind: x.kind, cents: Number(x.cents) })),
  };
}

/** Future card installments (per-installment settlement): what the providers will still pay. */
export async function loadCardScheduled(
  tx: Tx,
  s: Scope,
  today: string,
): Promise<{ currency: string; cents: number }[]> {
  const c = await tx.execute<{ paid_on: string; currency: string; amount: number; installments: number }>(sql`
    select (c.paid_at at time zone ${s.timeZone})::date::text as paid_on, c.currency, c.amount_cents as amount, c.installments
    from payment_charges c
    where c.organization_id = ${s.orgId} and c.purpose = 'patient' and c.deleted_at is null and c.paid_at is not null
      and c.method = 'card' and coalesce(c.installments, 1) > 1 and c.status in ('paid', 'partially_refunded')
      and c.paid_at >= ((${today}::date - 1081)::timestamp at time zone ${s.timeZone}) ${chargeUnit(s)}`);
  const totals = new Map<string, number>();
  for (const row of c.rows) {
    for (const part of settlementSchedule(
      Number(row.amount),
      row.installments,
      row.paid_on,
      'per_installment',
    )) {
      if (part.date > today) totals.set(row.currency, (totals.get(row.currency) ?? 0) + part.amountCents);
    }
  }
  return [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([currency, cents]) => ({ currency, cents }));
}

/** Unpaid expenses past due (count and amount per currency). */
export async function loadOverdueExpenses(
  tx: Tx,
  s: Scope,
  today: string,
): Promise<{ currency: string; count: number; cents: number }[]> {
  const unit = s.clinicId ? sql`and e.clinic_id = ${s.clinicId}::uuid` : sql``;
  const r = await tx.execute<{ currency: string; count: number; cents: number }>(sql`
    select e.currency, count(*)::int as count, sum(e.amount_cents)::bigint as cents from finance_expenses e
    where e.organization_id = ${s.orgId} and e.deleted_at is null and e.paid_on is null and e.due_on < ${today}::date ${unit}
    group by e.currency order by e.currency`);
  return r.rows.map((x) => ({ currency: x.currency, count: x.count, cents: Number(x.cents) }));
}

/** Expenses paid in the period per currency (the overview's "despesas"). */
export async function loadExpensesPaid(
  tx: Tx,
  s: Scope,
  p: Period,
): Promise<{ currency: string; cents: number }[]> {
  const unit = s.clinicId ? sql`and e.clinic_id = ${s.clinicId}::uuid` : sql``;
  const r = await tx.execute<{ currency: string; cents: number }>(sql`
    select e.currency, sum(e.amount_cents)::bigint as cents from finance_expenses e
    where e.organization_id = ${s.orgId} and e.deleted_at is null and e.paid_on between ${p.from}::date and ${p.to}::date ${unit}
    group by e.currency order by e.currency`);
  return r.rows.map((x) => ({ currency: x.currency, cents: Number(x.cents) }));
}
