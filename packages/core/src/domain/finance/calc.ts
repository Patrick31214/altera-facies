import { allocate, assertCents, currencyExponent, divRound, percentOf } from '../../money/index';

/**
 * Finance arithmetic. Every amount is an integer number of minor units of ONE currency; nothing here
 * converts between currencies, and every total is kept per currency. Quantities of product arrive as
 * PostgreSQL numerics with 3 decimals and are handled as integer thousandths, so no binary floating
 * point ever touches money. Rounding is commercial (half away from zero) on minor units.
 */

const BP = 10_000;

/** "12.345" (or 12.345) → 12345 thousandths. Accepts at most 3 decimals and an optional sign. */
export function quantityMilli(value: string | number): number {
  const s = typeof value === 'number' ? value.toFixed(3) : value.trim();
  const m = /^(-)?(\d+)(?:\.(\d{1,3})\d*)?$/.exec(s);
  if (!m) throw new RangeError(`invalid quantity ${String(value)}`);
  const milli = Number(m[2]) * 1000 + Number((m[3] ?? '').padEnd(3, '0'));
  if (!Number.isSafeInteger(milli)) throw new RangeError(`quantity out of range ${String(value)}`);
  return m[1] ? -milli : milli;
}

/** Cost of a consumed quantity (in thousandths of the stock unit) at a unit cost in minor units. */
export function lineCostCents(quantityThousandths: number, unitCostCents: number): number {
  return divRound(assertCents(quantityThousandths) * assertCents(unitCostCents), 1000);
}

/** Cost of `minutes` of time at an hourly cost in minor units. */
export function timeCostCents(minutes: number, hourlyCostCents: number): number {
  return divRound(assertCents(minutes) * assertCents(hourlyCostCents), 60);
}

/** Margin of revenue over cost in basis points of revenue (null without revenue). */
export function marginBp(revenueCents: number, costCents: number): number | null {
  if (revenueCents <= 0) return null;
  return divRound((assertCents(revenueCents) - assertCents(costCents)) * BP, revenueCents);
}

/** Integer division rounding up (non-negative numerator, positive denominator). */
export function ceilDiv(numerator: number, denominator: number): number {
  assertCents(numerator);
  if (numerator < 0 || !Number.isSafeInteger(denominator) || denominator <= 0)
    throw new RangeError('ceilDiv needs n >= 0 and d > 0');
  return Math.floor((numerator + denominator - 1) / denominator);
}

/** The price whose margin over `cost` is at least `targetMarginBp` (price = cost / (1 − margin)), rounded up. */
export function costPlusPrice(costCents: number, targetMarginBp: number): number {
  if (!Number.isSafeInteger(targetMarginBp) || targetMarginBp < 0 || targetMarginBp >= BP)
    throw new RangeError('target margin must be within [0, 10000)');
  return ceilDiv(assertCents(costCents) * BP, BP - targetMarginBp);
}

/** One whole unit of the currency in minor units (100 for BRL, 1 for JPY, 1000 for KWD). */
export function defaultRoundingMinor(currency: string): number {
  return 10 ** currencyExponent(currency);
}

/** Rounds to a multiple of `step` minor units: nearest (half up), up or down. */
export function roundToStep(cents: number, step: number, mode: 'nearest' | 'up' | 'down'): number {
  assertCents(cents);
  if (!Number.isSafeInteger(step) || step < 1) throw new RangeError('invalid rounding step');
  const down = Math.floor(cents / step) * step;
  if (down === cents || mode === 'down') return down;
  if (mode === 'up') return down + step;
  return cents - down >= step - (cents - down) ? down + step : down;
}

/** Most the demand signal moves a price, either way (5%). */
export const MAX_DEMAND_ADJUST_BP = 500;

/**
 * Price adjustment from demand: a quarter of the growth in bookings between the previous window and
 * the recent one, capped at ±5%. No previous bookings: +5% when there are recent ones, 0 otherwise.
 */
export function demandAdjustmentBp(recent: number, previous: number): number {
  if (!Number.isSafeInteger(recent) || !Number.isSafeInteger(previous) || recent < 0 || previous < 0)
    throw new RangeError('invalid booking counts');
  if (previous === 0) return recent > 0 ? MAX_DEMAND_ADJUST_BP : 0;
  const growthBp = divRound((recent - previous) * BP, previous);
  return Math.max(-MAX_DEMAND_ADJUST_BP, Math.min(MAX_DEMAND_ADJUST_BP, Math.trunc(growthBp / 4)));
}

export type PriceReason =
  | 'price_missing'
  | 'below_cost'
  | 'increase'
  | 'decrease'
  | 'unchanged'
  | 'demand_up'
  | 'demand_down'
  | 'cost_floor'
  | 'raised_to_market'
  | 'capped_by_market'
  | 'market_below_cost'
  | 'margin_below_target'
  | 'cost_estimated'
  | 'no_cost_data';

export interface PriceInput {
  readonly currency: string;
  /** Full cost of one session (products + time + payment fees), minor units of `currency`. */
  readonly costPerSessionCents: number;
  readonly targetMarginBp: number;
  /** The local market band the clinic configured, in `currency`. */
  readonly band: { readonly minCents: number; readonly maxCents: number } | null;
  readonly demand: { readonly recent: number; readonly previous: number };
  /** Rounding step in minor units (null = one whole unit of the currency). */
  readonly roundingMinor: number | null;
  readonly currentPriceCents: number | null;
  readonly estimated: boolean;
}

export interface PriceSuggestion {
  readonly suggestedCents: number;
  readonly costPlusCents: number;
  readonly demandAdjustBp: number;
  readonly roundingMinor: number;
  readonly marginBp: number | null;
  readonly reasons: PriceReason[];
}

/**
 * Smart Pricing (deterministic): cost-plus at the target margin, moved by demand, kept within the
 * clinic's market band and never below cost, then rounded to a clean price. The AI may explain or
 * refine it later; a person confirms.
 */
export function suggestPrice(input: PriceInput): PriceSuggestion {
  const cost = assertCents(input.costPerSessionCents);
  if (cost < 0) throw new RangeError('negative cost');
  const reasons: PriceReason[] = [];
  if (input.estimated) reasons.push('cost_estimated');
  if (cost === 0) reasons.push('no_cost_data');
  const step = input.roundingMinor ?? defaultRoundingMinor(input.currency);
  const costPlus = costPlusPrice(cost, input.targetMarginBp);
  const adjustBp = demandAdjustmentBp(input.demand.recent, input.demand.previous);
  if (adjustBp > 0) reasons.push('demand_up');
  if (adjustBp < 0) reasons.push('demand_down');
  const adjusted = costPlus + percentOf(costPlus, adjustBp);

  let lower = cost;
  let upper = Number.MAX_SAFE_INTEGER;
  if (input.band) {
    if (input.band.minCents > input.band.maxCents) throw new RangeError('invalid market band');
    if (input.band.maxCents < cost) reasons.push('market_below_cost');
    else {
      lower = Math.max(cost, input.band.minCents);
      upper = input.band.maxCents;
    }
  }
  let price = roundToStep(adjusted, step, 'nearest');
  if (price < lower) {
    price = roundToStep(lower, step, 'up');
    reasons.push(adjusted < cost ? 'cost_floor' : 'raised_to_market');
  }
  if (price > upper) {
    price = roundToStep(upper, step, 'down');
    if (price < lower) price = upper;
    reasons.push('capped_by_market');
  }
  const margin = marginBp(price, cost);
  if (margin !== null && margin < input.targetMarginBp && cost > 0) reasons.push('margin_below_target');
  const current = input.currentPriceCents;
  if (current === null) reasons.push('price_missing');
  else {
    if (current < cost) reasons.push('below_cost');
    reasons.push(price > current ? 'increase' : price < current ? 'decrease' : 'unchanged');
  }
  return {
    suggestedCents: price,
    costPlusCents: costPlus,
    demandAdjustBp: adjustBp,
    roundingMinor: step,
    marginBp: margin,
    reasons,
  };
}

/**
 * Bounds an AI refinement: it may only move the price within the band and never below cost, and
 * by at most 15% from the deterministic suggestion. Returns null when the refinement is outside.
 */
export function acceptRefinement(
  refinedCents: number,
  s: { suggestedCents: number; costCents: number; band: { minCents: number; maxCents: number } | null },
): number | null {
  if (!Number.isSafeInteger(refinedCents) || refinedCents < 0) return null;
  if (refinedCents < s.costCents) return null;
  if (
    s.band &&
    s.band.maxCents >= s.costCents &&
    (refinedCents < s.band.minCents || refinedCents > s.band.maxCents)
  )
    return null;
  const maxMove = percentOf(s.suggestedCents, 1500);
  if (Math.abs(refinedCents - s.suggestedCents) > maxMove) return null;
  return refinedCents;
}

// ── Dates (calendar days, ISO "YYYY-MM-DD") ────────────────────────────────────────────

const DAY = 86_400_000;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function dayNumber(date: string): number {
  const m = ISO_DATE.exec(date);
  if (!m) throw new RangeError(`invalid date ${date}`);
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (new Date(t).toISOString().slice(0, 10) !== date) throw new RangeError(`invalid date ${date}`);
  return t / DAY;
}

export function dateOfDay(day: number): string {
  return new Date(day * DAY).toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  return dateOfDay(dayNumber(date) + days);
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return dayNumber(to) - dayNumber(from);
}

export type Granularity = 'day' | 'week' | 'month';

/** The bucket a date falls in: the day, the Monday of its ISO week, or "YYYY-MM". */
export function bucketOf(date: string, g: Granularity): string {
  if (g === 'day') return dateOfDay(dayNumber(date));
  if (g === 'month') return date.slice(0, 7);
  const day = dayNumber(date);
  const weekday = (new Date(day * DAY).getUTCDay() + 6) % 7; // Monday = 0
  return dateOfDay(day - weekday);
}

/** Every bucket from `from` to `to`, in order. */
export function bucketsBetween(from: string, to: string, g: Granularity): string[] {
  const out: string[] = [];
  let d = dayNumber(from);
  const end = dayNumber(to);
  while (d <= end) {
    const b = bucketOf(dateOfDay(d), g);
    if (out[out.length - 1] !== b) out.push(b);
    d++;
  }
  return out;
}

export interface Period {
  readonly from: string;
  readonly to: string;
  readonly days: number;
}

/** Longest period each granularity may span (keeps every series bounded). */
export const MAX_PERIOD_DAYS: Record<Granularity, number> = { day: 93, week: 371, month: 1830 };

export function period(from: string, to: string, g: Granularity = 'month'): Period {
  const days = daysBetween(from, to) + 1;
  if (days < 1) throw new RangeError('period_inverted');
  if (days > MAX_PERIOD_DAYS[g]) throw new RangeError('period_too_long');
  return { from, to, days };
}

/** The period of the same length that ends the day before `p` starts. */
export function previousPeriod(p: Period): Period {
  const to = addDays(p.from, -1);
  return { from: addDays(to, -(p.days - 1)), to, days: p.days };
}

/** A sensible series granularity for a period length. */
export function granularityFor(days: number): Granularity {
  return days <= 45 ? 'day' : days <= 200 ? 'week' : 'month';
}

// ── Receivables ────────────────────────────────────────────────────────────────────────

export type AgeingBucket = 'current' | 'd1_30' | 'd31_60' | 'd61_90' | 'd90_plus';
export const AGEING_BUCKETS: readonly AgeingBucket[] = ['current', 'd1_30', 'd31_60', 'd61_90', 'd90_plus'];

export function ageing(dueOn: string, today: string): { daysOverdue: number; bucket: AgeingBucket } {
  const daysOverdue = Math.max(0, daysBetween(dueOn, today));
  const bucket: AgeingBucket =
    daysOverdue === 0
      ? 'current'
      : daysOverdue <= 30
        ? 'd1_30'
        : daysOverdue <= 60
          ? 'd31_60'
          : daysOverdue <= 90
            ? 'd61_90'
            : 'd90_plus';
  return { daysOverdue, bucket };
}

/** Due-date range (inclusive) of an ageing bucket seen from `today`; null bound = open. */
export function ageingRange(bucket: AgeingBucket, today: string): { from: string | null; to: string | null } {
  switch (bucket) {
    case 'current':
      return { from: today, to: null };
    case 'd1_30':
      return { from: addDays(today, -30), to: addDays(today, -1) };
    case 'd31_60':
      return { from: addDays(today, -60), to: addDays(today, -31) };
    case 'd61_90':
      return { from: addDays(today, -90), to: addDays(today, -61) };
    case 'd90_plus':
      return { from: null, to: addDays(today, -91) };
  }
}

/**
 * When the money of a paid charge reaches the clinic: all on the payment day, or — card payments
 * in installments when the clinic receives them as they fall due — one part every 30 days, the
 * parts adding up exactly to the amount.
 */
export function settlementSchedule(
  amountCents: number,
  installments: number | null,
  paidOn: string,
  mode: 'upfront' | 'per_installment',
): { date: string; amountCents: number }[] {
  const n = installments ?? 1;
  if (mode === 'upfront' || n <= 1) return [{ date: paidOn, amountCents: assertCents(amountCents) }];
  return allocate(
    amountCents,
    Array.from({ length: n }, () => 1),
  ).map((part, i) => ({ date: addDays(paidOn, 30 * (i + 1)), amountCents: part }));
}

// ── Totals per currency ────────────────────────────────────────────────────────────────

/** Sums named amounts per currency; never adds two currencies together. */
export class CurrencyTotals<K extends string> {
  private readonly map = new Map<string, Record<K, number>>();
  constructor(private readonly keys: readonly K[]) {}

  add(currency: string, key: K, cents: number): void {
    assertCents(cents);
    let row = this.map.get(currency);
    if (!row) {
      row = Object.fromEntries(this.keys.map((k) => [k, 0])) as Record<K, number>;
      this.map.set(currency, row);
    }
    row[key] = assertCents(row[key] + cents);
  }

  get(currency: string): Record<K, number> {
    return this.map.get(currency) ?? (Object.fromEntries(this.keys.map((k) => [k, 0])) as Record<K, number>);
  }

  currencies(): string[] {
    return [...this.map.keys()].sort();
  }

  rows(): ({ currency: string } & Record<K, number>)[] {
    return this.currencies().map((currency) => ({ currency, ...this.get(currency) }));
  }
}

/** Splits revenue, refunds and fees of one charge over items in proportion to their prices. */
export function prorate(
  amounts: { gross: number; refunds: number; fees: number },
  weights: readonly number[],
): { gross: number; refunds: number; fees: number }[] {
  const total = weights.reduce((a, b) => a + b, 0);
  const w = total > 0 ? weights : weights.map(() => 1);
  const g = allocate(amounts.gross, w);
  const r = allocate(amounts.refunds, w);
  const f = allocate(amounts.fees, w);
  return w.map((_, i) => ({ gross: g[i]!, refunds: r[i]!, fees: f[i]! }));
}

/** Average per session (rounded), 0 without sessions. */
export function perSession(totalCents: number, sessions: number): number {
  return sessions > 0 ? divRound(assertCents(totalCents), sessions) : 0;
}

/** Change between two amounts in basis points of the earlier one (null when it was zero). */
export function changeBp(current: number, previous: number): number | null {
  if (previous === 0) return null;
  return divRound((assertCents(current) - assertCents(previous)) * BP, Math.abs(previous));
}
