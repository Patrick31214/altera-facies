import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { financePriceSuggestions, procedures } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { S } from '../shared';
import { changeBp, marginBp, previousPeriod, type Granularity, type Period } from './calc';
import { loadSettings, namesOf, periodOf, TAGS, viewOf, viewScope, zPeriodInput, type View } from './context';
import {
  cashFlowBuckets,
  economicsTotals,
  groupRevenue,
  procedureEconomics,
  revenueSeries,
  revenueTotals,
  type RevenueGroup,
} from './economics';
import { buildInsights, zInsight } from './insights';
import {
  loadAgeing,
  loadCashFlow,
  loadExpensesPaid,
  loadOverdue,
  loadOverdueExpenses,
  loadRevenue,
  loadRevenueByDay,
  loadSessionCosts,
} from './ledger';
import { FINANCE_PERMISSIONS as PERM } from './permissions';

/** The finance views (screen /financeiro): overview with insights, revenue, costs and margins, cash flow. */

const zPeriodOut = z.object({
  from: z.string(),
  to: z.string(),
  days: z.number().int(),
  granularity: z.enum(['day', 'week', 'month']),
  timeZone: z.string(),
  allUnits: z.boolean(),
});
const periodOut = (p: Period & { granularity: Granularity }, view: View) => ({
  from: p.from,
  to: p.to,
  days: p.days,
  granularity: p.granularity,
  timeZone: view.timeZone,
  allUnits: view.clinicId === null,
});

const zRevenueAmounts = {
  currency: z.string(),
  gross: z.number().int(),
  refunds: z.number().int(),
  fees: z.number().int(),
  net: z.number().int(),
  charges: z.number().int(),
};
const zGroup = z.object({ id: z.string().nullable(), name: z.string().nullable(), ...zRevenueAmounts });

/** True when the person holds `key` where this view looks (its unit, or the organization). */
export function holds(ctx: ActionContext, key: string, view: View): boolean {
  const perms = ctx.perms;
  if (!perms) return false;
  return view.clinicId
    ? perms.can(key, { kind: 'clinic', orgId: view.orgId, clinicId: view.clinicId })
    : perms.can(key, { kind: 'organization', orgId: view.orgId });
}

const scopeOf = (v: View) => ({ orgId: v.orgId, clinicId: v.clinicId, timeZone: v.timeZone });

export const revenueReport = defineAction({
  id: 'finance.revenue.report',
  method: 'GET',
  path: '/finance/revenue',
  summary: S(
    'Receitas por período, unidade, profissional e procedimento',
    'Revenue by period, unit, professional and procedure',
    'Ingresos por período, unidad, profesional y procedimiento',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: PERM.REVENUE_READ,
  scope: viewScope,
  audit: 'none',
  ai: 'read',
  input: z.object(zPeriodInput),
  output: z.object({
    period: zPeriodOut,
    totals: z.array(z.object({ ...zRevenueAmounts, netAfterFees: z.number().int() })),
    series: z.array(
      z.object({
        bucket: z.string(),
        currency: z.string(),
        gross: z.number().int(),
        refunds: z.number().int(),
        fees: z.number().int(),
        net: z.number().int(),
      }),
    ),
    byUnit: z.array(zGroup),
    byProfessional: z.array(zGroup),
    byProcedure: z.array(zGroup),
  }),
  handler: async (ctx, input) => {
    const view = await viewOf(ctx, input.allUnits);
    const p = periodOf(view, input);
    const lines = await loadRevenue(ctx.tx, scopeOf(view), p);
    const days = await loadRevenueByDay(ctx.tx, scopeOf(view), p);
    const byUnit = groupRevenue(lines, 'clinicId');
    const byProfessional = groupRevenue(lines, 'professionalId');
    const byProcedure = groupRevenue(lines, 'procedureId');
    const names = await namesOf(ctx.tx, view.orgId, {
      clinics: byUnit.map((g) => g.key),
      users: byProfessional.map((g) => g.key),
      procedures: byProcedure.map((g) => g.key),
    });
    const named = (groups: RevenueGroup[], map: Map<string, string>) =>
      groups.map(({ key, ...g }) => ({ id: key, name: key ? (map.get(key) ?? null) : null, ...g }));
    return {
      period: periodOut(p, view),
      totals: revenueTotals(lines),
      series: revenueSeries(days, p.from, p.to, p.granularity),
      byUnit: named(byUnit, names.clinic),
      byProfessional: named(byProfessional, names.user),
      byProcedure: named(byProcedure, names.procedure),
    };
  },
});

const zProcedureAmounts = z.object({
  currency: z.string(),
  revenue: z.number().int(),
  productCost: z.number().int(),
  professionalTime: z.number().int(),
  roomTime: z.number().int(),
  fees: z.number().int(),
  totalCost: z.number().int(),
  margin: z.number().int(),
  marginBp: z.number().int().nullable(),
  costPerSession: z.number().int(),
});

export const zProcedureEconomics = z.object({
  procedureId: z.string().nullable(),
  name: z.string().nullable(),
  currentPrice: z.object({ amountCents: z.number().int(), currency: z.string() }).nullable(),
  sessions: z.number().int(),
  minutes: z.number().int(),
  untrackedApplications: z.number().int(),
  missingCostApplications: z.number().int(),
  missingProfessionalRate: z.number().int(),
  missingRoomRate: z.number().int(),
  amounts: z.array(zProcedureAmounts),
});

export const costsReport = defineAction({
  id: 'finance.costs.report',
  method: 'GET',
  path: '/finance/costs',
  summary: S(
    'Custos e margens por procedimento',
    'Costs and margins per procedure',
    'Costos y márgenes por procedimiento',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: PERM.COST_READ,
  scope: viewScope,
  audit: 'none',
  ai: 'read',
  input: z.object(zPeriodInput),
  output: z.object({
    period: zPeriodOut,
    procedures: z.array(zProcedureEconomics),
    totals: z.array(
      z.object({
        currency: z.string(),
        revenue: z.number().int(),
        productCost: z.number().int(),
        professionalTime: z.number().int(),
        roomTime: z.number().int(),
        fees: z.number().int(),
        totalCost: z.number().int(),
        margin: z.number().int(),
        marginBp: z.number().int().nullable(),
      }),
    ),
  }),
  handler: async (ctx, input) => {
    const view = await viewOf(ctx, input.allUnits);
    const p = periodOf(view, input);
    const rows = procedureEconomics(
      await loadSessionCosts(ctx.tx, scopeOf(view), p),
      await loadRevenue(ctx.tx, scopeOf(view), p),
    );
    const prices = await priceMap(ctx, view.orgId);
    return {
      period: periodOut(p, view),
      procedures: rows.map((r) => {
        const pr = r.procedureId ? prices.get(r.procedureId) : undefined;
        return {
          ...r,
          name: pr?.name ?? null,
          currentPrice:
            pr && pr.priceCents !== null && pr.currency
              ? { amountCents: pr.priceCents, currency: pr.currency }
              : null,
        };
      }),
      totals: economicsTotals(rows),
    };
  },
});

async function priceMap(ctx: ActionContext, orgId: string) {
  const rows = await ctx.tx
    .select({
      id: procedures.id,
      name: procedures.name,
      priceCents: procedures.priceCents,
      currency: procedures.currency,
      active: procedures.active,
    })
    .from(procedures)
    .where(and(eq(procedures.organizationId, orgId), isNull(procedures.deletedAt)));
  return new Map(
    rows.map((r) => [
      r.id,
      { name: r.name, priceCents: r.priceCents, currency: r.currency, active: r.active },
    ]),
  );
}

export const cashFlowReport = defineAction({
  id: 'finance.cashflow.report',
  method: 'GET',
  path: '/finance/cash-flow',
  summary: S(
    'Fluxo de caixa: recebido, a receber, pago e a pagar',
    'Cash flow: received, expected, paid and due',
    'Flujo de caja: recibido, por cobrar, pagado y por pagar',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: PERM.CASHFLOW_READ,
  scope: viewScope,
  audit: 'none',
  ai: 'read',
  input: z.object(zPeriodInput),
  output: z.object({
    period: zPeriodOut,
    today: z.string(),
    cardSettlement: z.enum(['upfront', 'per_installment']),
    buckets: z.array(
      z.object({
        bucket: z.string(),
        currency: z.string(),
        received: z.number().int(),
        expectedIn: z.number().int(),
        paidOut: z.number().int(),
        expectedOut: z.number().int(),
        net: z.number().int(),
        balance: z.number().int(),
      }),
    ),
    totals: z.array(
      z.object({
        currency: z.string(),
        received: z.number().int(),
        expectedIn: z.number().int(),
        paidOut: z.number().int(),
        expectedOut: z.number().int(),
        net: z.number().int(),
        overdueIn: z.number().int(),
        overdueOut: z.number().int(),
      }),
    ),
  }),
  handler: async (ctx, input) => {
    const view = await viewOf(ctx, input.allUnits);
    const p = periodOf(view, input);
    const settings = await loadSettings(ctx.tx, view.orgId);
    const flow = await loadCashFlow(ctx.tx, scopeOf(view), p, view.today, settings.cardSettlement);
    const { rows, totals } = cashFlowBuckets(flow.days, p.from, p.to, p.granularity);
    const currencies = [
      ...new Set([...totals.map((t) => t.currency), ...flow.overdue.map((o) => o.currency)]),
    ].sort();
    const zero = { received: 0, expectedIn: 0, paidOut: 0, expectedOut: 0, net: 0 };
    return {
      period: periodOut(p, view),
      today: view.today,
      cardSettlement: settings.cardSettlement,
      buckets: rows,
      totals: currencies.map((currency) => ({
        currency,
        ...zero,
        ...totals.find((t) => t.currency === currency),
        overdueIn: flow.overdue.find((o) => o.currency === currency && o.kind === 'in')?.cents ?? 0,
        overdueOut: flow.overdue.find((o) => o.currency === currency && o.kind === 'out')?.cents ?? 0,
      })),
    };
  },
});

const zKpi = z.object({
  currency: z.string(),
  revenue: z.number().int(),
  revenuePrevious: z.number().int(),
  revenueChangeBp: z.number().int().nullable(),
  fees: z.number().int(),
  /** Null when the person may not see costs. */
  totalCost: z.number().int().nullable(),
  margin: z.number().int().nullable(),
  marginBp: z.number().int().nullable(),
  marginPreviousBp: z.number().int().nullable(),
  receivablesOpen: z.number().int().nullable(),
  receivablesOverdue: z.number().int().nullable(),
  expensesPaid: z.number().int().nullable(),
  series: z.array(z.number().int()),
});

export const overview = defineAction({
  id: 'finance.overview.get',
  method: 'GET',
  path: '/finance/overview',
  summary: S(
    'Visão geral financeira com indicadores e alertas',
    'Finance overview with indicators and alerts',
    'Visión general financiera con indicadores y alertas',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: PERM.REVENUE_READ,
  scope: viewScope,
  audit: 'none',
  ai: 'read',
  input: z.object(zPeriodInput),
  output: z.object({
    period: zPeriodOut,
    previous: z.object({ from: z.string(), to: z.string() }),
    kpis: z.array(zKpi),
    insights: z.array(zInsight),
    sections: z.object({
      costs: z.boolean(),
      cashFlow: z.boolean(),
      receivables: z.boolean(),
      expenses: z.boolean(),
      pricing: z.boolean(),
      settings: z.boolean(),
      export: z.boolean(),
    }),
  }),
  handler: async (ctx, input) => {
    const view = await viewOf(ctx, input.allUnits);
    const p = periodOf(view, input);
    const prev = previousPeriod(p);
    const s = scopeOf(view);
    const settings = await loadSettings(ctx.tx, view.orgId);
    const orgTarget = { kind: 'organization' as const, orgId: view.orgId };
    const can = {
      costs: holds(ctx, PERM.COST_READ, view),
      cashFlow: holds(ctx, PERM.CASHFLOW_READ, view),
      receivables: holds(ctx, PERM.RECEIVABLE_READ, view),
      expenses: holds(ctx, PERM.EXPENSE_READ, view),
      pricing: !!ctx.perms?.can(PERM.PRICING_READ, orgTarget),
      settings: holds(ctx, PERM.SETTINGS_READ, view),
      export: holds(ctx, PERM.EXPORT, view),
    };
    const lines = await loadRevenue(ctx.tx, s, p);
    const prevLines = await loadRevenue(ctx.tx, s, prev);
    const days = await loadRevenueByDay(ctx.tx, s, p);
    const series = revenueSeries(days, p.from, p.to, p.granularity);
    const economics = can.costs ? procedureEconomics(await loadSessionCosts(ctx.tx, s, p), lines) : [];
    const prevEconomics = can.costs
      ? procedureEconomics(await loadSessionCosts(ctx.tx, s, prev), prevLines)
      : [];
    const ageing = can.receivables ? await loadAgeing(ctx.tx, s, view.today) : [];
    const expenses = can.expenses ? await loadExpensesPaid(ctx.tx, s, p) : [];
    const totals = revenueTotals(lines);
    const prevTotals = revenueTotals(prevLines);
    const econ = economicsTotals(economics);
    const prevEcon = economicsTotals(prevEconomics);
    const currencies = [
      ...new Set([...totals, ...prevTotals, ...econ, ...ageing, ...expenses].map((r) => r.currency)),
    ].sort();
    const kpis = currencies.map((currency) => {
      const t = totals.find((x) => x.currency === currency);
      const pt = prevTotals.find((x) => x.currency === currency);
      const e = econ.find((x) => x.currency === currency);
      const pe = prevEcon.find((x) => x.currency === currency);
      const a = ageing.find((x) => x.currency === currency);
      const revenue = t?.net ?? 0;
      const totalCost = e ? e.productCost + e.professionalTime + e.roomTime + e.fees : 0;
      return {
        currency,
        revenue,
        revenuePrevious: pt?.net ?? 0,
        revenueChangeBp: changeBp(revenue, pt?.net ?? 0),
        fees: t?.fees ?? 0,
        totalCost: can.costs ? totalCost : null,
        margin: can.costs ? revenue - totalCost : null,
        marginBp: can.costs ? marginBp(revenue, totalCost) : null,
        marginPreviousBp: can.costs ? (pe?.marginBp ?? null) : null,
        receivablesOpen: can.receivables
          ? a
            ? a.current + a.d1_30 + a.d31_60 + a.d61_90 + a.d90_plus
            : 0
          : null,
        receivablesOverdue: can.receivables ? (a ? a.d1_30 + a.d31_60 + a.d61_90 + a.d90_plus : 0) : null,
        expensesPaid: can.expenses ? (expenses.find((x) => x.currency === currency)?.cents ?? 0) : null,
        series: series.filter((x) => x.currency === currency).map((x) => x.net),
      };
    });
    const prices = await priceMap(ctx, view.orgId);
    const openSuggestions = can.pricing
      ? ((
          await ctx.tx
            .select({ n: sql<number>`count(*)::int` })
            .from(financePriceSuggestions)
            .where(
              and(
                eq(financePriceSuggestions.organizationId, view.orgId),
                eq(financePriceSuggestions.status, 'open'),
                isNull(financePriceSuggestions.deletedAt),
              ),
            )
        )[0]?.n ?? 0)
      : 0;
    const insights = buildInsights({
      can,
      overdueDays: settings.overdueAlertDays,
      marginDropAlertBp: settings.marginDropAlertBp,
      overdue: can.receivables ? await loadOverdue(ctx.tx, s, view.today, settings.overdueAlertDays) : [],
      overdueExpenses: can.expenses ? await loadOverdueExpenses(ctx.tx, s, view.today) : [],
      economics,
      previousEconomics: prevEconomics,
      prices,
      openSuggestions,
    });
    return {
      period: periodOut(p, view),
      previous: { from: prev.from, to: prev.to },
      kpis,
      insights,
      sections: can,
    };
  },
});

export const reportActions = [overview, revenueReport, costsReport, cashFlowReport];
