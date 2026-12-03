/**
 * Smart Stock & Purchase: the deterministic math (no I/O, fully unit-tested).
 *
 * Quantities are in the product's stock unit (U, ml or vial) with three decimals; packages are whole
 * sealed packages of `perPackage` stock units; money is integer minor units (never floating point).
 *
 * - Consumption rate: what was applied to patients (net of reversals) over the forecast window,
 *   divided by the days of history the unit actually has for the product (at least 7).
 * - FEFO projection: lots are used first-expiry-first-out at the daily rate; a lot that expires
 *   before it is reached (or before it is used up) is projected as waste. The days of stock left are
 *   the days the usable lots cover in that projection, so stock that will expire unused never counts.
 * - Suggestion: the stock position when a new order would arrive (after the lead time, expiry-aware,
 *   plus what is already on order) is compared with the reorder level (the reorder point, the minimum,
 *   the safety stock and — in units that stock hyaluronic-acid products — at least one package of
 *   hyaluronidase). At or below it, the engine refills up to the target (or the reorder level plus the
 *   consumption of one review period), in whole packages.
 */

export const MIN_HISTORY_DAYS = 7;
/** How far the FEFO projection looks ahead (days left are capped here: "365 days or more"). */
export const HORIZON_DAYS = 365;
const EPS = 1e-9;

export const r3 = (n: number): number => Math.round(n * 1000) / 1000;
const r1 = (n: number): number => Math.round(n * 10) / 10;

/** Whole days from `from` to `to` (YYYY-MM-DD, calendar dates; negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  const a = Date.UTC(Number(from.slice(0, 4)), Number(from.slice(5, 7)) - 1, Number(from.slice(8, 10)));
  const b = Date.UTC(Number(to.slice(0, 4)), Number(to.slice(5, 7)) - 1, Number(to.slice(8, 10)));
  return Math.round((b - a) / 86_400_000);
}

/** `date` (YYYY-MM-DD) plus `days`. */
export function addDays(date: string, days: number): string {
  const d = new Date(
    Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)) + days),
  );
  return d.toISOString().slice(0, 10);
}

/**
 * Average daily use: `consumed` over the forecast window, divided by the days of history the unit has
 * (never more than the window, never less than MIN_HISTORY_DAYS so a first busy day is not taken as
 * the rule). No consumption (or no history) is a rate of zero.
 */
export function dailyUse(consumed: number, windowDays: number, historyDays: number): number {
  if (!(consumed > 0) || !(historyDays > 0) || !(windowDays > 0)) return 0;
  const days = Math.max(MIN_HISTORY_DAYS, Math.min(windowDays, historyDays));
  return consumed / days;
}

export interface ProjectedLot {
  readonly id: string;
  readonly code: string;
  /** Last usable day (YYYY-MM-DD). */
  readonly expiresOn: string;
  /** Usable quantity now, in stock units. */
  readonly quantity: number;
}

export interface FefoProjection {
  /** Days the usable lots cover at the daily rate (null: no consumption, the stock does not run out). */
  readonly daysLeft: number | null;
  /** Stock units projected to expire unused (FEFO at the daily rate, within the projection). */
  readonly waste: number;
  /** Lots in FEFO order with what is projected to be used and wasted. */
  readonly lots: {
    readonly id: string;
    readonly code: string;
    readonly expiresOn: string;
    readonly used: number;
    readonly wasted: number;
  }[];
  /** The lot to use first: the earliest-expiring lot that is still usable today. */
  readonly useFirst: ProjectedLot | null;
}

/** Sorts lots first-expiry-first-out (ties by id, so the order is stable). */
export function fefoOrder<T extends { readonly expiresOn: string; readonly id: string }>(
  lots: readonly T[],
): T[] {
  return [...lots].sort((a, b) =>
    a.expiresOn < b.expiresOn ? -1 : a.expiresOn > b.expiresOn ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
}

/**
 * Projects FEFO consumption of `lots` from `today` at `rate` stock units per day. A lot whose expiry
 * day is `e` days away is usable until the end of that day (time e + 1). Lots already expired, empty
 * or with no quantity are ignored. With `untilDays`, the projection stops at that time and also
 * returns what remains usable then.
 */
export function projectFefo(
  lots: readonly ProjectedLot[],
  rate: number,
  today: string,
  untilDays?: number,
): FefoProjection & { remainingAt: number } {
  const usable = fefoOrder(lots.filter((l) => l.quantity > EPS && daysBetween(today, l.expiresOn) >= 0));
  const limit = untilDays ?? Number.POSITIVE_INFINITY;
  let t = 0;
  let waste = 0;
  let remainingAt = 0;
  const out: FefoProjection['lots'][number][] = [];
  for (const lot of usable) {
    const end = daysBetween(today, lot.expiresOn) + 1;
    if (rate <= 0) {
      // Nothing is used: a lot is wasted if it expires within the projection window.
      const expiresInWindow = end <= limit;
      if (expiresInWindow) waste += lot.quantity;
      else remainingAt += lot.quantity;
      out.push({
        id: lot.id,
        code: lot.code,
        expiresOn: lot.expiresOn,
        used: 0,
        wasted: expiresInWindow ? r3(lot.quantity) : 0,
      });
      continue;
    }
    const start = Math.min(t, limit);
    const stop = Math.min(end, limit);
    const canUse = stop > start ? (stop - start) * rate : 0;
    const used = Math.min(lot.quantity, canUse);
    const left = lot.quantity - used;
    if (used > EPS) t = start + used / rate;
    // What is left either expires within the window (waste) or is still in stock at the limit.
    let wasted = 0;
    if (left > EPS) {
      if (end <= limit) wasted = left;
      else remainingAt += left;
    }
    waste += wasted;
    out.push({ id: lot.id, code: lot.code, expiresOn: lot.expiresOn, used: r3(used), wasted: r3(wasted) });
  }
  const first = usable[0] ?? null;
  return {
    daysLeft: rate > 0 ? r1(Math.min(t, limit)) : null,
    waste: r3(waste),
    lots: out,
    useFirst: first,
    remainingAt: r3(remainingAt),
  };
}

/** The usable lot that holds `quantity` and expires first (FEFO pick), or null. */
export function pickFefo<T extends ProjectedLot>(lots: readonly T[], today: string, quantity = 0): T | null {
  for (const lot of fefoOrder(lots)) {
    if (daysBetween(today, lot.expiresOn) < 0) continue;
    if (lot.quantity > EPS && lot.quantity + EPS >= quantity) return lot;
  }
  return null;
}

// ── Hyaluronidase safety ───────────────────────────────────────────────────────────────
export interface HyaluronidaseProduct {
  readonly productId: string;
  readonly name: string;
  readonly perPackage: number;
  /** Usable (active, not expired) quantity in stock units. */
  readonly usable: number;
  /** The unit's minimum for this product, in packages (rule or product default). */
  readonly minPackages: number;
}

export type HyaluronidaseState = 'ok' | 'low' | 'missing' | 'not_required';

export interface HyaluronidaseStatus {
  readonly state: HyaluronidaseState;
  /** True when the unit stocks hyaluronic-acid products (the rule applies). */
  readonly required: boolean;
  /** The product that best covers the minimum (the most packages above its minimum). */
  readonly best: {
    readonly productId: string;
    readonly name: string;
    readonly usablePackages: number;
    readonly minPackages: number;
  } | null;
  readonly products: {
    readonly productId: string;
    readonly name: string;
    readonly usablePackages: number;
    readonly minPackages: number;
    readonly ok: boolean;
  }[];
}

/**
 * The hard safety rule: a unit that stocks hyaluronic-acid products must keep hyaluronidase at or
 * above its minimum. Each hyaluronidase product's minimum is at least one package (a minimum of zero
 * is never accepted here). The unit is safe when at least one hyaluronidase product holds its minimum.
 */
export function hyaluronidaseStatus(
  products: readonly HyaluronidaseProduct[],
  stocksHyaluronicAcid: boolean,
): HyaluronidaseStatus {
  const rows = products.map((p) => {
    const usablePackages = r3(p.usable / p.perPackage);
    const minPackages = Math.max(1, p.minPackages);
    return {
      productId: p.productId,
      name: p.name,
      usablePackages,
      minPackages,
      ok: usablePackages + EPS >= minPackages,
    };
  });
  const ranked = [...rows].sort(
    (a, b) =>
      b.usablePackages - b.minPackages - (a.usablePackages - a.minPackages) || (a.name < b.name ? -1 : 1),
  );
  const best = ranked[0] ?? null;
  const total = rows.reduce((s, p) => s + p.usablePackages, 0);
  let state: HyaluronidaseState;
  if (!stocksHyaluronicAcid) state = 'not_required';
  else if (rows.some((p) => p.ok)) state = 'ok';
  else if (total > EPS) state = 'low';
  else state = 'missing';
  return {
    state,
    required: stocksHyaluronicAcid,
    best: best
      ? {
          productId: best.productId,
          name: best.name,
          usablePackages: best.usablePackages,
          minPackages: best.minPackages,
        }
      : null,
    products: rows,
  };
}

// ── Purchase suggestions ───────────────────────────────────────────────────────────────
export type SuggestionReason =
  | 'below_minimum'
  | 'reorder_point'
  | 'forecast'
  | 'expiring_stock'
  | 'hyaluronidase_safety'
  | 'out_of_stock'
  | 'on_order';

export interface SuggestionInput {
  readonly perPackage: number;
  readonly lots: readonly ProjectedLot[];
  /** Packages already on order (sent, not yet received). */
  readonly incomingPackages: number;
  /** Stock units per day. */
  readonly dailyUse: number;
  readonly leadTimeDays: number;
  readonly safetyDays: number;
  readonly reviewDays: number;
  readonly minPackages: number;
  readonly reorderPointPackages: number;
  readonly targetPackages: number | null;
  /** Hyaluronidase in a unit that stocks hyaluronic-acid products: at least one package, always. */
  readonly hyaluronidaseGuard: boolean;
  readonly today: string;
}

export interface SuggestionResult {
  /** Whole packages to order (0: nothing to buy). */
  readonly packages: number;
  readonly reasons: SuggestionReason[];
  readonly usableQuantity: number;
  readonly usablePackages: number;
  readonly daysLeft: number | null;
  /** Stock units projected to expire unused. */
  readonly waste: number;
  /** Stock position when an order placed today would arrive (stock units, incl. what is on order). */
  readonly positionAtArrival: number;
  /** The reorder level and the order-up-to level, in stock units. */
  readonly reorderLevel: number;
  readonly orderUpTo: number;
  readonly useFirst: ProjectedLot | null;
}

export function suggest(input: SuggestionInput): SuggestionResult {
  const per = input.perPackage;
  if (!(per > 0)) throw new RangeError('perPackage must be positive');
  const rate = Math.max(0, input.dailyUse);
  const usable = input.lots.filter((l) => l.quantity > EPS && daysBetween(input.today, l.expiresOn) >= 0);
  const usableQuantity = r3(usable.reduce((s, l) => s + l.quantity, 0));
  const full = projectFefo(usable, rate, input.today, HORIZON_DAYS);
  const atArrival = projectFefo(usable, rate, input.today, input.leadTimeDays);
  const incoming = Math.max(0, input.incomingPackages) * per;
  const positionAtArrival = r3(atArrival.remainingAt + incoming);

  const minQty = Math.max(0, input.minPackages) * per;
  const guardQty = input.hyaluronidaseGuard ? Math.max(1, input.minPackages) * per : 0;
  const reorderLevel = r3(
    Math.max(Math.max(0, input.reorderPointPackages) * per, minQty, guardQty, rate * input.safetyDays),
  );
  const orderUpTo = r3(
    input.targetPackages !== null
      ? Math.max(input.targetPackages * per, reorderLevel)
      : Math.max(reorderLevel + rate * input.reviewDays, reorderLevel + per),
  );

  const reasons: SuggestionReason[] = [];
  if (usableQuantity <= EPS && (rate > 0 || reorderLevel > 0)) reasons.push('out_of_stock');
  if (minQty > 0 && usableQuantity + EPS < minQty) reasons.push('below_minimum');
  if (input.hyaluronidaseGuard && usableQuantity + EPS < guardQty) reasons.push('hyaluronidase_safety');
  const triggered = reorderLevel > EPS && positionAtArrival <= reorderLevel + EPS;
  if (
    triggered &&
    input.reorderPointPackages > 0 &&
    positionAtArrival <= input.reorderPointPackages * per + EPS
  )
    reasons.push('reorder_point');
  if (rate > 0 && full.daysLeft !== null && full.daysLeft < input.leadTimeDays + input.safetyDays)
    reasons.push('forecast');
  if (full.waste > EPS) reasons.push('expiring_stock');

  let packages = 0;
  if (triggered) packages = Math.max(0, Math.ceil((orderUpTo - positionAtArrival) / per - EPS));
  if (packages > 0 && input.incomingPackages > 0) reasons.push('on_order');
  return {
    packages,
    reasons: packages > 0 ? reasons : reasons.filter((r) => r === 'expiring_stock'),
    usableQuantity,
    usablePackages: r3(usableQuantity / per),
    daysLeft: full.daysLeft,
    waste: full.waste,
    positionAtArrival,
    reorderLevel,
    orderUpTo,
    useFirst: full.useFirst,
  };
}

/** Totals per currency (integer minor units), ignoring lines without a known price. */
export function totalsByCurrency(
  lines: readonly {
    readonly packages: number;
    readonly unitPriceCents: number | null;
    readonly currency: string | null;
  }[],
): { amountCents: number; currency: string }[] {
  const sums = new Map<string, number>();
  for (const l of lines) {
    if (l.unitPriceCents === null || l.currency === null || l.packages <= 0) continue;
    const amount = l.packages * l.unitPriceCents;
    if (!Number.isSafeInteger(amount)) throw new RangeError('amount out of range');
    sums.set(l.currency, (sums.get(l.currency) ?? 0) + amount);
  }
  return [...sums.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([currency, amountCents]) => ({ amountCents, currency }));
}

/**
 * Cost of one stock unit (one U of toxin, one ml of filler, one vial) from the price of one sealed
 * package: `packageCents ÷ quantityPerPackage`, rounded half up to the minor unit (integer cents).
 * Lots store this per-unit cost (`stock_lots.unit_cost_cents`) so Finance can cost a session as
 * `quantity used × unit cost`; purchase orders and receipts keep their per-package prices.
 */
export function costPerStockUnit(packageCents: number, quantityPerPackage: number): number {
  if (!Number.isSafeInteger(packageCents) || packageCents < 0)
    throw new RangeError('package price must be a non-negative integer of minor units');
  if (!Number.isFinite(quantityPerPackage) || quantityPerPackage <= 0)
    throw new RangeError('quantity per package must be positive');
  return Math.round(packageCents / quantityPerPackage);
}

/** Which expiry threshold (days) a lot falls in, the smallest that holds; 0 = expired; null = none. */
export function expiryBucket(daysToExpiry: number, thresholds: readonly number[]): number | null {
  if (daysToExpiry < 0) return 0;
  const hit = [...thresholds].sort((a, b) => a - b).find((d) => daysToExpiry <= d);
  return hit ?? null;
}
