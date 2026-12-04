import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { encodeCursor } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import type { Locale } from '../../i18n';
import { currencyExponent } from '../../money';
import { readCursor, S } from '../shared';
import { ageing } from './calc';
import { loadSettings, namesOf, periodOf, TAGS, viewOf, viewScope, zPeriodInput, type View } from './context';
import { cashFlowBuckets, procedureEconomics } from './economics';
import { dueDate, loadCashFlow, loadRevenue, loadSessionCosts, openReceivable } from './ledger';
import { FINANCE_PERMISSIONS as PERM } from './permissions';
import { holds } from './reports';

/**
 * CSV export of the finance views. One action returns one page of rows (keyset, so a ledger of
 * millions of lines exports in constant memory); the API's `/v1/finance/export.csv` route streams
 * every page as one CSV file. Exporting needs the export key and the key of the view exported, is
 * audited per page, and money is written in the currency's minor units as a decimal number with its
 * currency in its own column (never converted).
 */

export const EXPORT_KINDS = ['revenue', 'costs', 'cashflow', 'receivables', 'expenses'] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

const READ_KEY: Record<ExportKind, string> = {
  revenue: PERM.REVENUE_READ,
  costs: PERM.COST_READ,
  cashflow: PERM.CASHFLOW_READ,
  receivables: PERM.RECEIVABLE_READ,
  expenses: PERM.EXPENSE_READ,
};

type Cell =
  | { t: 'text'; v: string | null }
  | { t: 'money'; v: number; currency: string }
  | { t: 'int'; v: number }
  | { t: 'pct'; v: number | null }
  | { t: 'date'; v: string | null };

const COLUMNS: Record<ExportKind, readonly string[]> = {
  revenue: [
    'date',
    'type',
    'chargeId',
    'description',
    'payer',
    'unit',
    'professional',
    'procedure',
    'origin',
    'method',
    'installments',
    'currency',
    'gross',
    'fees',
    'refunds',
    'net',
  ],
  costs: [
    'procedure',
    'sessions',
    'minutes',
    'currency',
    'revenue',
    'productCost',
    'professionalTime',
    'roomTime',
    'fees',
    'totalCost',
    'margin',
    'marginPct',
    'costPerSession',
    'untrackedApplications',
    'missingCostApplications',
    'missingRates',
  ],
  cashflow: ['periodStart', 'currency', 'received', 'expectedIn', 'paidOut', 'expectedOut', 'net', 'balance'],
  receivables: [
    'dueOn',
    'daysOverdue',
    'bucket',
    'chargeId',
    'description',
    'payer',
    'unit',
    'status',
    'currency',
    'amount',
  ],
  expenses: [
    'dueOn',
    'paidOn',
    'status',
    'category',
    'description',
    'supplier',
    'documentRef',
    'unit',
    'currency',
    'amount',
  ],
};

const HEADERS: Record<Locale, Record<string, string>> = {
  'pt-BR': {
    date: 'Data',
    type: 'Tipo',
    chargeId: 'Cobrança',
    description: 'Descrição',
    payer: 'Pagador',
    unit: 'Unidade',
    professional: 'Profissional',
    procedure: 'Procedimento',
    origin: 'Origem',
    method: 'Forma de pagamento',
    installments: 'Parcelas',
    currency: 'Moeda',
    gross: 'Bruto',
    fees: 'Taxas',
    refunds: 'Estornos',
    net: 'Líquido',
    sessions: 'Sessões',
    minutes: 'Minutos',
    revenue: 'Receita',
    productCost: 'Produtos',
    professionalTime: 'Tempo do profissional',
    roomTime: 'Tempo de sala',
    totalCost: 'Custo total',
    margin: 'Margem',
    marginPct: 'Margem (%)',
    costPerSession: 'Custo por sessão',
    untrackedApplications: 'Aplicações sem lote',
    missingCostApplications: 'Lotes sem custo',
    missingRates: 'Sessões sem custo-hora',
    periodStart: 'Início do período',
    received: 'Recebido',
    expectedIn: 'A receber',
    paidOut: 'Pago',
    expectedOut: 'A pagar',
    balance: 'Saldo acumulado',
    dueOn: 'Vencimento',
    daysOverdue: 'Dias em atraso',
    bucket: 'Faixa',
    status: 'Situação',
    amount: 'Valor',
    paidOn: 'Pago em',
    category: 'Categoria',
    supplier: 'Fornecedor',
    documentRef: 'Documento',
  },
  en: {
    date: 'Date',
    type: 'Type',
    chargeId: 'Charge',
    description: 'Description',
    payer: 'Payer',
    unit: 'Unit',
    professional: 'Professional',
    procedure: 'Procedure',
    origin: 'Origin',
    method: 'Payment method',
    installments: 'Installments',
    currency: 'Currency',
    gross: 'Gross',
    fees: 'Fees',
    refunds: 'Refunds',
    net: 'Net',
    sessions: 'Sessions',
    minutes: 'Minutes',
    revenue: 'Revenue',
    productCost: 'Products',
    professionalTime: 'Professional time',
    roomTime: 'Room time',
    totalCost: 'Total cost',
    margin: 'Margin',
    marginPct: 'Margin (%)',
    costPerSession: 'Cost per session',
    untrackedApplications: 'Applications without lot',
    missingCostApplications: 'Lots without cost',
    missingRates: 'Sessions without hourly cost',
    periodStart: 'Period start',
    received: 'Received',
    expectedIn: 'Expected in',
    paidOut: 'Paid out',
    expectedOut: 'Expected out',
    balance: 'Running balance',
    dueOn: 'Due date',
    daysOverdue: 'Days overdue',
    bucket: 'Ageing',
    status: 'Status',
    amount: 'Amount',
    paidOn: 'Paid on',
    category: 'Category',
    supplier: 'Supplier',
    documentRef: 'Document',
  },
  es: {
    date: 'Fecha',
    type: 'Tipo',
    chargeId: 'Cobro',
    description: 'Descripción',
    payer: 'Pagador',
    unit: 'Unidad',
    professional: 'Profesional',
    procedure: 'Procedimiento',
    origin: 'Origen',
    method: 'Forma de pago',
    installments: 'Cuotas',
    currency: 'Moneda',
    gross: 'Bruto',
    fees: 'Comisiones',
    refunds: 'Reembolsos',
    net: 'Neto',
    sessions: 'Sesiones',
    minutes: 'Minutos',
    revenue: 'Ingresos',
    productCost: 'Productos',
    professionalTime: 'Tiempo del profesional',
    roomTime: 'Tiempo de sala',
    totalCost: 'Costo total',
    margin: 'Margen',
    marginPct: 'Margen (%)',
    costPerSession: 'Costo por sesión',
    untrackedApplications: 'Aplicaciones sin lote',
    missingCostApplications: 'Lotes sin costo',
    missingRates: 'Sesiones sin costo por hora',
    periodStart: 'Inicio del período',
    received: 'Recibido',
    expectedIn: 'Por cobrar',
    paidOut: 'Pagado',
    expectedOut: 'Por pagar',
    balance: 'Saldo acumulado',
    dueOn: 'Vencimiento',
    daysOverdue: 'Días de atraso',
    bucket: 'Tramo',
    status: 'Situación',
    amount: 'Importe',
    paidOn: 'Pagado el',
    category: 'Categoría',
    supplier: 'Proveedor',
    documentRef: 'Documento',
  },
};

/** Values written as words (types, statuses, categories, buckets, methods), per language. */
const WORDS: Record<Locale, Record<string, string>> = {
  'pt-BR': {
    payment: 'Pagamento',
    refund: 'Estorno',
    paid_outside: 'Recebido por fora',
    session: 'Sessão',
    beauty_plan: 'Plano de beleza',
    other: 'Outro',
    current: 'A vencer',
    d1_30: '1–30 dias',
    d31_60: '31–60 dias',
    d61_90: '61–90 dias',
    d90_plus: 'Mais de 90 dias',
    open: 'Em aberto',
    overdue: 'Vencida',
    paid: 'Paga',
    pending: 'Pendente',
    processing: 'Processando',
    requires_action: 'Aguardando pagador',
    failed: 'Falhou',
    expired: 'Expirada',
    rent: 'Aluguel',
    payroll: 'Folha de pagamento',
    professional_fees: 'Honorários',
    supplies: 'Insumos',
    equipment: 'Equipamentos',
    marketing: 'Marketing',
    software: 'Software',
    utilities: 'Contas de consumo',
    taxes: 'Impostos',
    financial: 'Despesas financeiras',
    maintenance: 'Manutenção',
    debit: 'Débito',
    pix: 'Pix',
    card: 'Cartão',
    credit_card: 'Cartão de crédito',
    debit_card: 'Cartão de débito',
    boleto: 'Boleto',
    cash: 'Dinheiro',
    bank_transfer: 'Transferência',
    card_machine: 'Maquininha',
  },
  en: {
    payment: 'Payment',
    refund: 'Refund',
    paid_outside: 'Paid outside',
    session: 'Session',
    beauty_plan: 'Beauty Plan',
    other: 'Other',
    current: 'Not yet due',
    d1_30: '1–30 days',
    d31_60: '31–60 days',
    d61_90: '61–90 days',
    d90_plus: 'Over 90 days',
    open: 'Open',
    overdue: 'Overdue',
    paid: 'Paid',
    pending: 'Pending',
    processing: 'Processing',
    requires_action: 'Waiting for payer',
    failed: 'Failed',
    expired: 'Expired',
    rent: 'Rent',
    payroll: 'Payroll',
    professional_fees: 'Professional fees',
    supplies: 'Supplies',
    equipment: 'Equipment',
    marketing: 'Marketing',
    software: 'Software',
    utilities: 'Utilities',
    taxes: 'Taxes',
    financial: 'Financial expenses',
    maintenance: 'Maintenance',
    debit: 'Debit',
    pix: 'Pix',
    card: 'Card',
    credit_card: 'Credit card',
    debit_card: 'Debit card',
    boleto: 'Boleto',
    cash: 'Cash',
    bank_transfer: 'Bank transfer',
    card_machine: 'Card machine',
  },
  es: {
    payment: 'Pago',
    refund: 'Reembolso',
    paid_outside: 'Cobrado por fuera',
    session: 'Sesión',
    beauty_plan: 'Plan de belleza',
    other: 'Otro',
    current: 'Por vencer',
    d1_30: '1–30 días',
    d31_60: '31–60 días',
    d61_90: '61–90 días',
    d90_plus: 'Más de 90 días',
    open: 'Abierta',
    overdue: 'Vencida',
    paid: 'Pagada',
    pending: 'Pendiente',
    processing: 'Procesando',
    requires_action: 'Esperando al pagador',
    failed: 'Falló',
    expired: 'Vencida',
    rent: 'Alquiler',
    payroll: 'Nómina',
    professional_fees: 'Honorarios',
    supplies: 'Insumos',
    equipment: 'Equipos',
    marketing: 'Marketing',
    software: 'Software',
    utilities: 'Servicios',
    taxes: 'Impuestos',
    financial: 'Gastos financieros',
    maintenance: 'Mantenimiento',
    debit: 'Débito',
    pix: 'Pix',
    card: 'Tarjeta',
    credit_card: 'Tarjeta de crédito',
    debit_card: 'Tarjeta de débito',
    boleto: 'Boleto',
    cash: 'Efectivo',
    bank_transfer: 'Transferencia',
    card_machine: 'Datáfono',
  },
};

const FILE_NAMES: Record<ExportKind, Record<Locale, string>> = {
  revenue: { 'pt-BR': 'receitas', en: 'revenue', es: 'ingresos' },
  costs: { 'pt-BR': 'custos-e-margens', en: 'costs-and-margins', es: 'costos-y-margenes' },
  cashflow: { 'pt-BR': 'fluxo-de-caixa', en: 'cash-flow', es: 'flujo-de-caja' },
  receivables: { 'pt-BR': 'contas-a-receber', en: 'receivables', es: 'cuentas-por-cobrar' },
  expenses: { 'pt-BR': 'despesas', en: 'expenses', es: 'gastos' },
};

// ── CSV ───────────────────────────────────────────────────────────────────────────────

/** Field separator and decimal mark: what spreadsheets in each language open without a wizard. */
export const csvDialect = (locale: Locale) =>
  locale === 'en' ? { separator: ',', decimal: '.' } : { separator: ';', decimal: ',' };

/** Minor units as a decimal number in the currency's precision ("1234.50", JPY "1234", KWD "1.234"). */
export function decimalOf(cents: number, currency: string, decimal = '.'): string {
  return decimalUnits(cents, currencyExponent(currency), decimal);
}

/** An integer with `exp` implied decimals as text (basis points with exp 2 → percent). */
export function decimalUnits(value: number, exp: number, decimal = '.'): string {
  const cents = value;
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  if (exp === 0) return `${sign}${abs}`;
  const unit = 10 ** exp;
  return `${sign}${Math.trunc(abs / unit)}${decimal}${String(abs % unit).padStart(exp, '0')}`;
}

/** One CSV field: quoted when needed; text that a spreadsheet would run as a formula is neutralised. */
export function csvField(value: string | null, separator: string, text = true): string {
  if (value === null || value === '') return '';
  let v = value;
  if (text && /^[=+\-@\t\r]/.test(v)) v = `'${v}`;
  return v.includes(separator) || /["\r\n]/.test(v) || v !== v.trim() ? `"${v.replace(/"/g, '""')}"` : v;
}

export function csvLine(
  fields: readonly { value: string | null; text: boolean }[],
  separator: string,
): string {
  return `${fields.map((f) => csvField(f.value, separator, f.text)).join(separator)}\r\n`;
}

function render(
  cell: Cell,
  decimal: string,
  words: Record<string, string>,
): { value: string | null; text: boolean } {
  switch (cell.t) {
    case 'money':
      return { value: decimalOf(cell.v, cell.currency, decimal), text: false };
    case 'int':
      return { value: String(cell.v), text: false };
    case 'pct':
      return { value: cell.v === null ? null : decimalUnits(cell.v, 2, decimal), text: false };
    case 'date':
      return { value: cell.v, text: false };
    default:
      return { value: cell.v === null ? null : (words[cell.v] ?? cell.v), text: true };
  }
}

// ── Pages ─────────────────────────────────────────────────────────────────────────────

const MAX_PAGE = 1000;
const txt = (v: string | null | undefined): Cell => ({ t: 'text', v: v ?? null });
/** A value written as a word in the reader's language. */
const word = txt;
const money = (v: number, currency: string): Cell => ({ t: 'money', v, currency });
const int = (v: number): Cell => ({ t: 'int', v });

interface Page {
  rows: Cell[][];
  nextCursor: string | null;
}

interface RevenueRow extends Record<string, unknown> {
  at: Date;
  id: string;
  kind: 'payment' | 'refund' | 'paid_outside';
  day: string;
  charge_id: string;
  description: string;
  payer_name: string | null;
  currency: string;
  method: string | null;
  installments: number | null;
  gross: number;
  fees: number;
  refund: number;
  origin: string | null;
  unit_name: string | null;
  professional_name: string | null;
  procedure_name: string | null;
}

async function revenuePage(
  ctx: ActionContext,
  view: View,
  p: { from: string; to: string },
  cursor: string | undefined,
  limit: number,
): Promise<Page> {
  const c = readCursor(cursor, 2);
  const tz = view.timeZone;
  const unit = view.clinicId ? sql`and c.clinic_id = ${view.clinicId}::uuid` : sql``;
  const after = (at: SQL, id: SQL) =>
    c ? sql`and (${at}, ${id}) > (${c[0]}::timestamptz, ${c[1]}::uuid)` : sql``;
  const r = await ctx.tx.execute<RevenueRow>(sql`
    with b as (select (${p.from}::date)::timestamp at time zone ${tz} as lo, ((${p.to}::date) + 1)::timestamp at time zone ${tz} as hi),
    e as (
      (select c.paid_at as at, c.id, 'payment' as kind, c.id as charge_id, c.method, c.installments,
          c.amount_cents as gross, (coalesce(c.provider_fee_cents, 0) + c.application_fee_cents) as fees, 0::bigint as refund
        from payment_charges c, b
        where c.organization_id = ${view.orgId} and c.purpose = 'patient' and c.deleted_at is null and c.paid_at >= b.lo and c.paid_at < b.hi ${unit}
          ${after(sql`c.paid_at`, sql`c.id`)}
        order by c.paid_at, c.id limit ${limit + 1})
      union all
      (select r.created_at, r.id, 'refund', r.charge_id, c.method, c.installments, 0::bigint, 0::bigint, r.amount_cents
        from payment_refunds r join payment_charges c on c.id = r.charge_id, b
        where r.organization_id = ${view.orgId} and r.status = 'succeeded' and r.deleted_at is null and r.created_at >= b.lo and r.created_at < b.hi
          and c.purpose = 'patient' and c.deleted_at is null ${unit}
          ${after(sql`r.created_at`, sql`r.id`)}
        order by r.created_at, r.id limit ${limit + 1})
      union all
      (select (w.settled_on::timestamp at time zone ${tz}), w.id, 'paid_outside', w.charge_id, w.method, null::int, c.amount_cents, 0::bigint, 0::bigint
        from finance_receivable_resolutions w join payment_charges c on c.id = w.charge_id
        where w.organization_id = ${view.orgId} and w.deleted_at is null and w.kind = 'paid_outside' and w.settled_on between ${p.from}::date and ${p.to}::date
          and c.purpose = 'patient' and c.deleted_at is null ${unit}
          ${after(sql`(w.settled_on::timestamp at time zone ${tz})`, sql`w.id`)}
        order by w.settled_on, w.id limit ${limit + 1})
    )
    select e.at, e.id, e.kind, (e.at at time zone ${tz})::date::text as day, e.charge_id, c.description, c.payer_name, c.currency, e.method, e.installments,
      e.gross::bigint as gross, e.fees::bigint as fees, e.refund::bigint as refund,
      case when ts.id is not null then 'session' when bp.id is not null then 'beauty_plan' else null end as origin,
      cl.name as unit_name, u.display_name as professional_name, pr.name as procedure_name
    from e
    join payment_charges c on c.id = e.charge_id
    left join treatment_sessions ts on c.source_type in ('treatment_session', 'session') and ts.id = c.source_id and ts.organization_id = ${view.orgId}
    left join beauty_plans bp on c.source_type = 'beauty_plan' and bp.id = c.source_id and bp.organization_id = ${view.orgId}
    left join clinics cl on cl.id = coalesce(c.clinic_id, ts.clinic_id, bp.clinic_id)
    left join users u on u.id = coalesce(ts.professional_id, bp.professional_id)
    left join procedures pr on pr.id = ts.procedure_id
    order by e.at, e.id limit ${limit + 1}`);
  const page = r.rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    rows: page.map((x) => {
      const gross = Number(x.gross);
      const fees = Number(x.fees);
      const refund = Number(x.refund);
      return [
        { t: 'date', v: x.day },
        word(x.kind),
        txt(x.charge_id),
        txt(x.description),
        txt(x.payer_name),
        txt(x.unit_name),
        txt(x.professional_name),
        txt(x.procedure_name),
        word(x.origin),
        word(x.method),
        x.installments === null ? txt(null) : int(x.installments),
        txt(x.currency),
        money(gross, x.currency),
        money(fees, x.currency),
        money(refund, x.currency),
        money(gross - fees - refund, x.currency),
      ];
    }),
    nextCursor:
      r.rows.length > limit && last ? encodeCursor([new Date(last.at).toISOString(), last.id]) : null,
  };
}

async function costsPage(
  ctx: ActionContext,
  view: View,
  p: Parameters<typeof loadRevenue>[2],
): Promise<Page> {
  const scope = { orgId: view.orgId, clinicId: view.clinicId, timeZone: view.timeZone };
  const rows = procedureEconomics(
    await loadSessionCosts(ctx.tx, scope, p),
    await loadRevenue(ctx.tx, scope, p),
  );
  const names = await namesOf(ctx.tx, view.orgId, { procedures: rows.map((r) => r.procedureId) });
  const out: Cell[][] = [];
  for (const r of rows) {
    for (const a of r.amounts) {
      out.push([
        txt(r.procedureId ? (names.procedure.get(r.procedureId) ?? r.procedureId) : null),
        int(r.sessions),
        int(r.minutes),
        txt(a.currency),
        money(a.revenue, a.currency),
        money(a.productCost, a.currency),
        money(a.professionalTime, a.currency),
        money(a.roomTime, a.currency),
        money(a.fees, a.currency),
        money(a.totalCost, a.currency),
        money(a.margin, a.currency),
        { t: 'pct', v: a.marginBp },
        money(a.costPerSession, a.currency),
        int(r.untrackedApplications),
        int(r.missingCostApplications),
        int(Math.max(r.missingProfessionalRate, r.missingRoomRate)),
      ]);
    }
  }
  return { rows: out, nextCursor: null };
}

async function cashflowPage(ctx: ActionContext, view: View, p: ReturnType<typeof periodOf>): Promise<Page> {
  const settings = await loadSettings(ctx.tx, view.orgId);
  const flow = await loadCashFlow(
    ctx.tx,
    { orgId: view.orgId, clinicId: view.clinicId, timeZone: view.timeZone },
    p,
    view.today,
    settings.cardSettlement,
  );
  const { rows } = cashFlowBuckets(flow.days, p.from, p.to, p.granularity);
  return {
    rows: rows.map((b) => [
      { t: 'date', v: b.bucket },
      txt(b.currency),
      money(b.received, b.currency),
      money(b.expectedIn, b.currency),
      money(b.paidOut, b.currency),
      money(b.expectedOut, b.currency),
      money(b.net, b.currency),
      money(b.balance, b.currency),
    ]),
    nextCursor: null,
  };
}

interface ReceivableRow extends Record<string, unknown> {
  id: string;
  expires_at: Date;
  due_on: string;
  description: string;
  payer_name: string | null;
  unit_name: string | null;
  status: string;
  currency: string;
  amount_cents: number;
}

async function receivablesPage(
  ctx: ActionContext,
  view: View,
  cursor: string | undefined,
  limit: number,
): Promise<Page> {
  const c = readCursor(cursor, 2);
  const r = await ctx.tx.execute<ReceivableRow>(sql`
    select c.id, c.expires_at, ${dueDate(view.timeZone)}::text as due_on, c.description, c.payer_name, cl.name as unit_name, c.status, c.currency, c.amount_cents
    from payment_charges c left join clinics cl on cl.id = c.clinic_id
    where ${openReceivable(view.orgId)} ${view.clinicId ? sql`and c.clinic_id = ${view.clinicId}::uuid` : sql``}
      ${c ? sql`and (c.expires_at, c.id) > (${c[0]}::timestamptz, ${c[1]}::uuid)` : sql``}
    order by c.expires_at, c.id limit ${limit + 1}`);
  const page = r.rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    rows: page.map((x) => {
      const a = ageing(x.due_on, view.today);
      return [
        { t: 'date', v: x.due_on },
        int(a.daysOverdue),
        word(a.bucket),
        txt(x.id),
        txt(x.description),
        txt(x.payer_name),
        txt(x.unit_name),
        word(x.status),
        txt(x.currency),
        money(Number(x.amount_cents), x.currency),
      ];
    }),
    nextCursor:
      r.rows.length > limit && last ? encodeCursor([new Date(last.expires_at).toISOString(), last.id]) : null,
  };
}

interface ExpenseRow extends Record<string, unknown> {
  id: string;
  due_on: string;
  paid_on: string | null;
  category: string;
  description: string;
  supplier: string | null;
  document_ref: string | null;
  unit_name: string | null;
  currency: string;
  amount_cents: number;
}

async function expensesPage(
  ctx: ActionContext,
  view: View,
  p: { from: string; to: string },
  cursor: string | undefined,
  limit: number,
): Promise<Page> {
  const c = readCursor(cursor, 2);
  const r = await ctx.tx.execute<ExpenseRow>(sql`
    select e.id, e.due_on::text as due_on, e.paid_on::text as paid_on, e.category, e.description, e.supplier, e.document_ref, cl.name as unit_name, e.currency, e.amount_cents
    from finance_expenses e left join clinics cl on cl.id = e.clinic_id
    where e.organization_id = ${view.orgId} and e.deleted_at is null ${view.clinicId ? sql`and e.clinic_id = ${view.clinicId}::uuid` : sql``}
      and e.due_on between ${p.from}::date and ${p.to}::date
      ${c ? sql`and (e.due_on, e.id) > (${c[0]}::date, ${c[1]}::uuid)` : sql``}
    order by e.due_on, e.id limit ${limit + 1}`);
  const page = r.rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    rows: page.map((x) => [
      { t: 'date', v: x.due_on },
      { t: 'date', v: x.paid_on },
      word(x.paid_on ? 'paid' : x.due_on < view.today ? 'overdue' : 'open'),
      word(x.category),
      txt(x.description),
      txt(x.supplier),
      txt(x.document_ref),
      txt(x.unit_name),
      txt(x.currency),
      money(Number(x.amount_cents), x.currency),
    ]),
    nextCursor: r.rows.length > limit && last ? encodeCursor([last.due_on, last.id]) : null,
  };
}

export const exportPage = defineAction({
  id: 'finance.export.page',
  method: 'GET',
  path: '/finance/export',
  summary: S(
    'Exportar uma página de dados financeiros (CSV)',
    'Export one page of finance data (CSV)',
    'Exportar una página de datos financieros (CSV)',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  permission: PERM.EXPORT,
  scope: viewScope,
  audit: 'read',
  ai: 'never',
  input: z.object({
    ...zPeriodInput,
    kind: z.enum(EXPORT_KINDS),
    cursor: z.string().max(1024).optional(),
    limit: z.coerce.number().int().min(1).max(MAX_PAGE).optional(),
  }),
  output: z.object({
    kind: z.enum(EXPORT_KINDS),
    filename: z.string(),
    separator: z.string(),
    header: z.string(),
    /** The page's CSV lines (CRLF-terminated), ready to append after `header`. */
    lines: z.array(z.string()),
    nextCursor: z.string().nullable(),
  }),
  handler: async (ctx, input) => {
    const view = await viewOf(ctx, input.allUnits);
    if (!holds(ctx, READ_KEY[input.kind], view))
      throw new AppError('permission_denied', { details: { permission: READ_KEY[input.kind] } });
    const p = periodOf(view, input);
    const limit = input.limit ?? MAX_PAGE;
    const page =
      input.kind === 'revenue'
        ? await revenuePage(ctx, view, p, input.cursor, limit)
        : input.kind === 'costs'
          ? await costsPage(ctx, view, p)
          : input.kind === 'cashflow'
            ? await cashflowPage(ctx, view, p)
            : input.kind === 'receivables'
              ? await receivablesPage(ctx, view, input.cursor, limit)
              : await expensesPage(ctx, view, p, input.cursor, limit);
    const locale: Locale = ctx.locale;
    const { separator, decimal } = csvDialect(locale);
    const headers = HEADERS[locale];
    const words = WORDS[locale];
    const columns = COLUMNS[input.kind];
    await ctx.audit({
      action: 'finance.export.page',
      targetType: 'organization',
      targetId: view.orgId,
      metadata: {
        kind: input.kind,
        from: p.from,
        to: p.to,
        clinicId: view.clinicId,
        firstPage: !input.cursor,
        rows: page.rows.length,
      },
    });
    const suffix = input.kind === 'receivables' ? view.today : `${p.from}_${p.to}`;
    return {
      kind: input.kind,
      filename: `${FILE_NAMES[input.kind][locale]}_${suffix}.csv`,
      separator,
      header: csvLine(
        columns.map((c) => ({ value: headers[c] ?? c, text: true })),
        separator,
      ),
      lines: page.rows.map((row) =>
        csvLine(
          row.map((cell) => render(cell, decimal, words)),
          separator,
        ),
      ),
      nextCursor: page.nextCursor,
    };
  },
});

export const exportActions = [exportPage];
