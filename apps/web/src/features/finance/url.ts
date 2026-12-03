/**
 * The finance pages keep everything that defines a view in the URL (law 11): the period
 * (`?periodo=` preset or `?de=&ate=`), the series granularity (`?agrupar=`), all units together
 * (`?unidades=todas`) and each page's filters. Pure functions, unit-tested.
 */

export const PRESETS = ['mes', 'mes-anterior', '30d', '90d', 'ano', 'personalizado'] as const;
export type Preset = (typeof PRESETS)[number];
export type Granularity = 'day' | 'week' | 'month';

const GRANULARITY: Record<string, Granularity> = { dia: 'day', semana: 'week', mes: 'month' };
export const GRANULARITY_PARAM: Record<Granularity, string> = { day: 'dia', week: 'semana', month: 'mes' };

type Params = { get(name: string): string | null };

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const DAY = 86_400_000;

export function isIsoDate(v: string | null | undefined): v is string {
  if (!v || !ISO.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
}

/** Today's date in a time zone ("YYYY-MM-DD"). */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export interface PeriodView {
  readonly preset: Preset;
  readonly from: string;
  readonly to: string;
  readonly granularity: Granularity | null;
  readonly allUnits: boolean;
}

/** Longest custom period accepted (the API allows up to 5 years by month). */
const MAX_DAYS = 1830;

export function resolvePeriod(params: Params, today: string): PeriodView {
  const raw = params.get('periodo');
  const agrupar = params.get('agrupar') ?? '';
  const granularity = Object.hasOwn(GRANULARITY, agrupar) ? (GRANULARITY[agrupar] ?? null) : null;
  const allUnits = params.get('unidades') === 'todas';
  const monthStart = `${today.slice(0, 8)}01`;
  const from = params.get('de');
  const to = params.get('ate');
  if ((raw === 'personalizado' || (!raw && (from || to))) && isIsoDate(from) && isIsoDate(to) && from <= to) {
    const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY + 1;
    if (days <= MAX_DAYS) return { preset: 'personalizado', from, to, granularity, allUnits };
  }
  switch (raw) {
    case 'mes-anterior': {
      const end = addDays(monthStart, -1);
      return { preset: 'mes-anterior', from: `${end.slice(0, 8)}01`, to: end, granularity, allUnits };
    }
    case '30d':
      return { preset: '30d', from: addDays(today, -29), to: today, granularity, allUnits };
    case '90d':
      return { preset: '90d', from: addDays(today, -89), to: today, granularity, allUnits };
    case 'ano':
      return { preset: 'ano', from: `${today.slice(0, 4)}-01-01`, to: today, granularity, allUnits };
    default:
      return { preset: 'mes', from: monthStart, to: today, granularity, allUnits };
  }
}

/** The API query of a period view. */
export function periodQuery(p: PeriodView): { from: string; to: string; granularity?: Granularity; allUnits?: 'true' } {
  return { from: p.from, to: p.to, ...(p.granularity ? { granularity: p.granularity } : {}), ...(p.allUnits ? { allUnits: 'true' as const } : {}) };
}

/** `pathname` with some query parameters changed (null removes one). */
export function hrefWith(pathname: string, params: Params & { toString(): string }, changes: Record<string, string | null>): string {
  const next = new URLSearchParams(params.toString());
  for (const [k, v] of Object.entries(changes)) {
    if (v === null || v === '') next.delete(k);
    else next.set(k, v);
  }
  const qs = next.toString();
  return qs ? `${pathname}?${qs}` : pathname;
}

/** The parameters that describe the period and units, to carry from one finance page to another. */
export function carriedQuery(params: Params): string {
  const out = new URLSearchParams();
  for (const k of ['periodo', 'de', 'ate', 'agrupar', 'unidades']) {
    const v = params.get(k);
    if (v) out.set(k, v);
  }
  const qs = out.toString();
  return qs ? `?${qs}` : '';
}

/** A link that keeps the period and units the person is looking at. */
export function withCarried(href: string, carried: string): string {
  if (!carried) return href;
  return href.includes('?') ? `${href}&${carried.slice(1)}` : `${href}${carried}`;
}

/** The streamed CSV export (a plain link: the browser downloads it, the server checks every key). */
export function exportHref(kind: string, p: PeriodView, tenant: { orgId: string | null; clinicId: string | null }): string {
  const q = new URLSearchParams({ kind, from: p.from, to: p.to });
  if (p.granularity) q.set('granularity', p.granularity);
  if (p.allUnits) q.set('allUnits', 'true');
  if (tenant.orgId) q.set('org', tenant.orgId);
  if (tenant.clinicId) q.set('clinic', tenant.clinicId);
  return `/v1/finance/export.csv?${q.toString()}`;
}

// ── Page filters ──────────────────────────────────────────────────────────────────────

export const AGEING_PARAM = { 'a-vencer': 'current', '1-30': 'd1_30', '31-60': 'd31_60', '61-90': 'd61_90', '90-mais': 'd90_plus' } as const;
export type AgeingBucket = (typeof AGEING_PARAM)[keyof typeof AGEING_PARAM];
export const AGEING_ORDER: readonly AgeingBucket[] = ['current', 'd1_30', 'd31_60', 'd61_90', 'd90_plus'];
export const bucketParam = (b: AgeingBucket) => (Object.entries(AGEING_PARAM).find(([, v]) => v === b)?.[0] ?? null);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function receivableFilters(params: Params): { state: 'open' | 'resolved'; bucket: AgeingBucket | null; overdueDays: number | null; patientId: string | null } {
  const faixa = params.get('faixa') as keyof typeof AGEING_PARAM | null;
  const atraso = Number(params.get('atraso'));
  const paciente = params.get('paciente');
  return {
    patientId: paciente && UUID_RE.test(paciente) ? paciente : null,
    state: params.get('situacao') === 'baixados' ? 'resolved' : 'open',
    bucket: faixa && Object.hasOwn(AGEING_PARAM, faixa) ? AGEING_PARAM[faixa] : null,
    overdueDays: params.get('atraso') !== null && Number.isInteger(atraso) && atraso >= 0 && atraso <= 3650 ? atraso : null,
  };
}

export const EXPENSE_STATUS_PARAM = { abertas: 'open', vencidas: 'overdue', pagas: 'paid', arquivadas: 'archived' } as const;
export type ExpenseStatus = (typeof EXPENSE_STATUS_PARAM)[keyof typeof EXPENSE_STATUS_PARAM];

export function expenseStatus(params: Params): ExpenseStatus | null {
  const s = params.get('situacao') as keyof typeof EXPENSE_STATUS_PARAM | null;
  return s && Object.hasOwn(EXPENSE_STATUS_PARAM, s) ? EXPENSE_STATUS_PARAM[s] : null;
}
