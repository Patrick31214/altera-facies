import { bucketOf, bucketsBetween, CurrencyTotals, marginBp, perSession, type Granularity } from './calc';
import type { CashDay, DayAmounts, ProcedureSessions, RevenueLine } from './ledger';

/**
 * Pure aggregations of the ledger read models (no database): revenue by dimension, the economics of
 * each procedure (revenue, cost, margin) and the cash-flow buckets. Always per currency.
 */

export interface RevenueGroup {
  key: string | null;
  currency: string;
  gross: number;
  refunds: number;
  fees: number;
  net: number;
  charges: number;
}

const REV_KEYS = ['gross', 'refunds', 'fees', 'charges'] as const;

/** Groups revenue lines by one dimension, largest net first. */
export function groupRevenue(
  lines: readonly RevenueLine[],
  by: 'clinicId' | 'professionalId' | 'procedureId',
): RevenueGroup[] {
  const groups = new Map<string, RevenueGroup>();
  for (const l of lines) {
    const key = l[by];
    const id = `${key ?? ''}|${l.currency}`;
    let g = groups.get(id);
    if (!g) {
      g = { key, currency: l.currency, gross: 0, refunds: 0, fees: 0, net: 0, charges: 0 };
      groups.set(id, g);
    }
    g.gross += l.gross;
    g.refunds += l.refunds;
    g.fees += l.fees;
    g.charges += l.charges;
    g.net = g.gross - g.refunds;
  }
  return [...groups.values()].sort(
    (a, b) =>
      a.currency.localeCompare(b.currency) || b.net - a.net || String(a.key).localeCompare(String(b.key)),
  );
}

export function revenueTotals(lines: readonly RevenueLine[]) {
  const t = new CurrencyTotals(REV_KEYS);
  for (const l of lines) for (const k of REV_KEYS) t.add(l.currency, k, l[k]);
  return t
    .rows()
    .map((r) => ({ ...r, net: r.gross - r.refunds, netAfterFees: r.gross - r.refunds - r.fees }));
}

export function revenueSeries(days: readonly DayAmounts[], from: string, to: string, g: Granularity) {
  const buckets = bucketsBetween(from, to, g);
  const currencies = [...new Set(days.map((d) => d.currency))].sort();
  const cells = new Map<string, { gross: number; refunds: number; fees: number }>();
  for (const d of days) {
    const id = `${bucketOf(d.day, g)}|${d.currency}`;
    const c = cells.get(id) ?? { gross: 0, refunds: 0, fees: 0 };
    c.gross += d.gross;
    c.refunds += d.refunds;
    c.fees += d.fees;
    cells.set(id, c);
  }
  return buckets.flatMap((bucket) =>
    currencies.map((currency) => {
      const c = cells.get(`${bucket}|${currency}`) ?? { gross: 0, refunds: 0, fees: 0 };
      return { bucket, currency, ...c, net: c.gross - c.refunds };
    }),
  );
}

export interface ProcedureAmounts {
  currency: string;
  revenue: number;
  productCost: number;
  professionalTime: number;
  roomTime: number;
  fees: number;
  totalCost: number;
  margin: number;
  marginBp: number | null;
  costPerSession: number;
}

export interface ProcedureEconomics {
  procedureId: string | null;
  sessions: number;
  minutes: number;
  untrackedApplications: number;
  missingCostApplications: number;
  missingProfessionalRate: number;
  missingRoomRate: number;
  amounts: ProcedureAmounts[];
}

/** Revenue (net of refunds) and costs (products, time, payment fees) of each procedure, per currency. */
export function procedureEconomics(
  costs: ReadonlyMap<string | null, ProcedureSessions>,
  lines: readonly RevenueLine[],
): ProcedureEconomics[] {
  const revenue = groupRevenue(lines, 'procedureId');
  const ids = new Set<string | null>([...costs.keys(), ...revenue.map((r) => r.key)]);
  const out: ProcedureEconomics[] = [];
  for (const id of ids) {
    const c = costs.get(id);
    const sessions = c?.sessions ?? 0;
    const currencies = new Set<string>([
      ...(c?.amounts.keys() ?? []),
      ...revenue.filter((r) => r.key === id).map((r) => r.currency),
    ]);
    const amounts = [...currencies].sort().map((currency): ProcedureAmounts => {
      const m = c?.amounts.get(currency) ?? { product: 0, professionalTime: 0, roomTime: 0 };
      const r = revenue.find((x) => x.key === id && x.currency === currency);
      const rev = r?.net ?? 0;
      const fees = r?.fees ?? 0;
      const totalCost = m.product + m.professionalTime + m.roomTime + fees;
      return {
        currency,
        revenue: rev,
        productCost: m.product,
        professionalTime: m.professionalTime,
        roomTime: m.roomTime,
        fees,
        totalCost,
        margin: rev - totalCost,
        marginBp: marginBp(rev, totalCost),
        costPerSession: perSession(totalCost, sessions),
      };
    });
    out.push({
      procedureId: id,
      sessions,
      minutes: c?.minutes ?? 0,
      untrackedApplications: c?.untrackedApplications ?? 0,
      missingCostApplications: c?.missingCostApplications ?? 0,
      missingProfessionalRate: c?.missingProfessionalRate ?? 0,
      missingRoomRate: c?.missingRoomRate ?? 0,
      amounts,
    });
  }
  return out.sort(
    (a, b) =>
      b.sessions - a.sessions ||
      (b.amounts[0]?.revenue ?? 0) - (a.amounts[0]?.revenue ?? 0) ||
      String(a.procedureId).localeCompare(String(b.procedureId)),
  );
}

const ECON_KEYS = ['revenue', 'productCost', 'professionalTime', 'roomTime', 'fees', 'totalCost'] as const;

export function economicsTotals(rows: readonly ProcedureEconomics[]) {
  const t = new CurrencyTotals(ECON_KEYS);
  for (const r of rows) for (const a of r.amounts) for (const k of ECON_KEYS) t.add(a.currency, k, a[k]);
  return t
    .rows()
    .map((r) => ({ ...r, margin: r.revenue - r.totalCost, marginBp: marginBp(r.revenue, r.totalCost) }));
}

const CASH_KEYS = ['received', 'expectedIn', 'paidOut', 'expectedOut'] as const;
const KIND_KEY = {
  received: 'received',
  expected_in: 'expectedIn',
  paid_out: 'paidOut',
  expected_out: 'expectedOut',
} as const;

/** Cash flow per bucket and currency with the running balance of the period. */
export function cashFlowBuckets(days: readonly CashDay[], from: string, to: string, g: Granularity) {
  const buckets = bucketsBetween(from, to, g);
  const currencies = [...new Set(days.map((d) => d.currency))].sort();
  const cells = new Map<string, CurrencyTotals<(typeof CASH_KEYS)[number]>>();
  for (const d of days) {
    const b = bucketOf(d.day, g);
    const t = cells.get(b) ?? new CurrencyTotals(CASH_KEYS);
    t.add(d.currency, KIND_KEY[d.kind], d.cents);
    cells.set(b, t);
  }
  const balance = new Map<string, number>();
  const rows = buckets.flatMap((bucket) =>
    currencies.map((currency) => {
      const v = (cells.get(bucket) ?? new CurrencyTotals(CASH_KEYS)).get(currency);
      const net = v.received + v.expectedIn - v.paidOut - v.expectedOut;
      const running = (balance.get(currency) ?? 0) + net;
      balance.set(currency, running);
      return { bucket, currency, ...v, net, balance: running };
    }),
  );
  const totals = new CurrencyTotals(CASH_KEYS);
  for (const d of days) totals.add(d.currency, KIND_KEY[d.kind], d.cents);
  return {
    rows,
    totals: totals.rows().map((r) => ({ ...r, net: r.received + r.expectedIn - r.paidOut - r.expectedOut })),
  };
}
