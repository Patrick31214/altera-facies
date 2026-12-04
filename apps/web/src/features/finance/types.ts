import type { paths } from '@af/sdk';

type Json<T> = T extends { content: { 'application/json': infer R } } ? R : never;
type Ok<T> = T extends { responses: { 200: infer R } } ? Json<R> : T extends { responses: { 201: infer R } } ? Json<R> : never;

/** Shapes of the finance API (generated from the action registry's OpenAPI). */
export type Overview = Ok<paths['/finance/overview']['get']>;
export type Kpi = Overview['kpis'][number];
export type Insight = Overview['insights'][number];
export type Sections = Overview['sections'];
export type RevenueReport = Ok<paths['/finance/revenue']['get']>;
export type RevenueGroup = RevenueReport['byUnit'][number];
export type CostsReport = Ok<paths['/finance/costs']['get']>;
export type ProcedureEconomics = CostsReport['procedures'][number];
export type CashFlowReport = Ok<paths['/finance/cash-flow']['get']>;
export type ReceivablesPage = Ok<paths['/finance/receivables']['get']>;
export type Receivable = ReceivablesPage['items'][number];
export type ExpensesPage = Ok<paths['/finance/expenses']['get']>;
export type Expense = ExpensesPage['items'][number];
export type PricingList = Ok<paths['/finance/pricing']['get']>;
export type PricingItem = PricingList['items'][number];
export type Suggestion = NonNullable<PricingItem['suggestion']>;
export type SuggestionDetail = Ok<paths['/finance/pricing/suggestions/{suggestionId}']['get']>;
export type FinanceSettings = Ok<paths['/finance/settings']['get']>;
export type Rate = Ok<paths['/finance/rates']['get']>['items'][number];
export type PatientFinance = Ok<paths['/finance/patients/{patientId}']['get']>;
export type ExportKind = NonNullable<paths['/finance/export']['get']['parameters']['query']>['kind'];

export const EXPENSE_CATEGORIES = ['rent', 'payroll', 'professional_fees', 'supplies', 'equipment', 'marketing', 'software', 'utilities', 'taxes', 'financial', 'maintenance', 'other'] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The finance sections (sub-pages of /financeiro) and the key each needs. */
export const SECTIONS = [
  { slug: '', key: 'finance.revenue.read', label: 'finance.nav.overview' },
  { slug: 'receitas', key: 'finance.revenue.read', label: 'finance.nav.revenue' },
  { slug: 'custos', key: 'finance.cost.read', label: 'finance.nav.costs' },
  { slug: 'fluxo-de-caixa', key: 'finance.cashflow.read', label: 'finance.nav.cashflow' },
  { slug: 'recebiveis', key: 'finance.receivable.read', label: 'finance.nav.receivables' },
  { slug: 'despesas', key: 'finance.expense.read', label: 'finance.nav.expenses' },
  { slug: 'precos', key: 'finance.pricing.read', label: 'finance.nav.pricing' },
  { slug: 'configuracoes', key: 'finance.settings.read', label: 'finance.nav.settings' },
] as const;
export type SectionSlug = (typeof SECTIONS)[number]['slug'];
