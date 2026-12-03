import { z } from 'zod';
import type { ProcedureEconomics } from './economics';

/**
 * Finance AI insights: deterministic findings on the finance home, each a proposal pointing to the
 * exact place to act (law 13). They never change anything; a person decides.
 */
export const zInsight = z.object({
  id: z.string(),
  code: z.enum([
    'overdue_receivables',
    'negative_margin',
    'margin_drop',
    'price_below_cost',
    'procedure_without_price',
    'missing_rates',
    'missing_lot_costs',
    'overdue_expenses',
    'open_suggestions',
  ]),
  severity: z.enum(['info', 'warn', 'danger']),
  params: z.record(z.string(), z.union([z.string(), z.number()])),
  money: z.object({ amountCents: z.number().int(), currency: z.string() }).nullable(),
  href: z.string(),
});
export type Insight = z.infer<typeof zInsight>;

export interface InsightInputs {
  readonly can: {
    costs: boolean;
    receivables: boolean;
    expenses: boolean;
    pricing: boolean;
    settings: boolean;
  };
  readonly overdueDays: number;
  readonly marginDropAlertBp: number;
  readonly overdue: readonly { currency: string; count: number; cents: number }[];
  readonly overdueExpenses: readonly { currency: string; count: number; cents: number }[];
  readonly economics: readonly ProcedureEconomics[];
  readonly previousEconomics: readonly ProcedureEconomics[];
  readonly prices: ReadonlyMap<
    string,
    { name: string; priceCents: number | null; currency: string | null; active: boolean }
  >;
  readonly openSuggestions: number;
}

const enc = encodeURIComponent;

export function buildInsights(i: InsightInputs): Insight[] {
  const out: Insight[] = [];
  if (i.can.receivables) {
    for (const o of i.overdue) {
      out.push({
        id: `overdue_receivables:${o.currency}`,
        code: 'overdue_receivables',
        severity: 'danger',
        params: { count: o.count, days: i.overdueDays },
        money: { amountCents: o.cents, currency: o.currency },
        href: `/financeiro/recebiveis?atraso=${i.overdueDays}`,
      });
    }
  }
  if (i.can.expenses) {
    for (const o of i.overdueExpenses) {
      out.push({
        id: `overdue_expenses:${o.currency}`,
        code: 'overdue_expenses',
        severity: 'warn',
        params: { count: o.count },
        money: { amountCents: o.cents, currency: o.currency },
        href: '/financeiro/despesas?situacao=vencidas',
      });
    }
  }
  if (i.can.costs) {
    const previous = new Map(i.previousEconomics.map((e) => [e.procedureId, e]));
    for (const e of i.economics) {
      if (!e.procedureId) continue;
      const name = i.prices.get(e.procedureId)?.name ?? '';
      const costsHref = `/financeiro/custos?procedimento=${enc(e.procedureId)}`;
      for (const a of e.amounts) {
        if (a.marginBp === null) continue;
        if (a.marginBp < 0) {
          out.push({
            id: `negative_margin:${e.procedureId}:${a.currency}`,
            code: 'negative_margin',
            severity: 'danger',
            params: { procedure: name, marginBp: a.marginBp },
            money: { amountCents: a.margin, currency: a.currency },
            href: costsHref,
          });
          continue;
        }
        const before =
          previous.get(e.procedureId)?.amounts.find((x) => x.currency === a.currency)?.marginBp ?? null;
        if (before !== null && before - a.marginBp >= i.marginDropAlertBp) {
          out.push({
            id: `margin_drop:${e.procedureId}:${a.currency}`,
            code: 'margin_drop',
            severity: 'warn',
            params: { procedure: name, fromBp: before, toBp: a.marginBp },
            money: null,
            href: costsHref,
          });
        }
      }
      const price = i.prices.get(e.procedureId);
      const cost = price?.currency
        ? e.amounts.find((a) => a.currency === price.currency)?.costPerSession
        : undefined;
      if (
        price &&
        price.priceCents !== null &&
        cost !== undefined &&
        e.sessions > 0 &&
        cost > price.priceCents
      ) {
        out.push({
          id: `price_below_cost:${e.procedureId}`,
          code: 'price_below_cost',
          severity: 'danger',
          params: { procedure: name },
          money: { amountCents: cost, currency: price.currency as string },
          href: i.can.pricing ? `/financeiro/precos?procedimento=${enc(e.procedureId)}` : costsHref,
        });
      }
      if (e.missingCostApplications > 0) {
        out.push({
          id: `missing_lot_costs:${e.procedureId}`,
          code: 'missing_lot_costs',
          severity: 'info',
          params: { procedure: name, count: e.missingCostApplications },
          money: null,
          href: costsHref,
        });
      }
    }
    const missingRates = i.economics.reduce((n, e) => n + e.missingProfessionalRate, 0);
    if (missingRates > 0 && i.can.settings) {
      out.push({
        id: 'missing_rates',
        code: 'missing_rates',
        severity: 'warn',
        params: { count: missingRates },
        money: null,
        href: '/financeiro/configuracoes?secao=custos-hora',
      });
    }
  }
  if (i.can.pricing) {
    for (const [id, p] of i.prices) {
      if (p.active && p.priceCents === null) {
        out.push({
          id: `procedure_without_price:${id}`,
          code: 'procedure_without_price',
          severity: 'info',
          params: { procedure: p.name },
          money: null,
          href: `/financeiro/precos?procedimento=${enc(id)}`,
        });
      }
    }
    if (i.openSuggestions > 0)
      out.push({
        id: 'open_suggestions',
        code: 'open_suggestions',
        severity: 'info',
        params: { count: i.openSuggestions },
        money: null,
        href: '/financeiro/precos?situacao=abertas',
      });
  }
  const rank = { danger: 0, warn: 1, info: 2 } as const;
  return out.sort((a, b) => rank[a.severity] - rank[b.severity] || a.id.localeCompare(b.id));
}
