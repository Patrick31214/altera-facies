/**
 * Beauty Plan money, as pure functions over integer cents (no floating-point amounts ever leave
 * here): the cash price, how a plan's investment splits over its steps, instalments, credit for
 * what earlier versions already collected, and the payment status.
 */
export type PayOption = 'cash' | 'card' | 'per_step';
export type PlanMethod = 'pix' | 'boleto' | 'card';
export type PaymentStatus = 'none' | 'pending' | 'partially_paid' | 'paid' | 'partially_refunded' | 'refunded';

/** `amount × bps / 10 000`, rounded half up (bps: basis points, 500 = 5%). */
export function bpsOf(amountCents: number, bps: number): number {
  return Math.floor((amountCents * bps + 5_000) / 10_000);
}

/** The price paid at once by Pix or boleto (the cash discount applied). */
export function cashPrice(investmentCents: number, cashDiscountBps: number): number {
  return investmentCents - bpsOf(investmentCents, cashDiscountBps);
}

/**
 * Splits `total` proportionally to `weights` (largest remainder: the parts always add up to the
 * total exactly; ties go to the earlier part). With no weight at all the total splits evenly.
 */
export function prorate(totalCents: number, weights: readonly number[]): number[] {
  if (weights.length === 0) return [];
  const sum = weights.reduce((n, w) => n + w, 0);
  const ws = sum > 0 ? weights : weights.map(() => 1);
  const wsum = sum > 0 ? sum : weights.length;
  const exact = ws.map((w) => (totalCents * w) / wsum);
  const parts = exact.map((x) => Math.floor(x));
  let left = totalCents - parts.reduce((n, p) => n + p, 0);
  const order = exact.map((x, i) => ({ i, r: x - Math.floor(x) })).sort((a, b) => b.r - a.r || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    parts[i]! += 1;
    left -= 1;
  }
  return parts;
}

/** Each step's share of the investment (the plan's discount prorated over the step prices). */
export function stepShares(steps: readonly { id: string; priceCents: number }[], investmentCents: number): { id: string; amountCents: number }[] {
  const parts = prorate(investmentCents, steps.map((s) => s.priceCents));
  return steps.map((s, i) => ({ id: s.id, amountCents: parts[i]! }));
}

/** Takes `creditCents` (already collected) off the parts in order; parts left at zero are dropped. */
export function applyCredit<T extends { amountCents: number }>(parts: readonly T[], creditCents: number): T[] {
  let credit = Math.max(0, creditCents);
  const out: T[] = [];
  for (const p of parts) {
    const used = Math.min(credit, p.amountCents);
    credit -= used;
    if (p.amountCents - used > 0) out.push({ ...p, amountCents: p.amountCents - used });
  }
  return out;
}

/** `n` instalments of a total: the first carries the remainder ("10× de R$ 485"). */
export function installments(totalCents: number, n: number): { count: number; firstCents: number; eachCents: number } {
  const count = Math.max(1, Math.floor(n));
  const each = Math.floor(totalCents / count);
  return { count, firstCents: totalCents - each * (count - 1), eachCents: each };
}

/** The options a plan offers, from the methods and settings the clinic chose. */
export function offeredOptions(methods: readonly PlanMethod[], allowPerStep: boolean, stepCount: number): PayOption[] {
  const out: PayOption[] = [];
  if (methods.includes('pix') || methods.includes('boleto')) out.push('cash');
  if (methods.includes('card')) out.push('card');
  if (allowPerStep && stepCount > 1) out.push('per_step');
  return out;
}

/** The plan's payment status from what its charges collected and refunded against the target. */
export function paymentStatusOf(s: { targetCents: number | null; paidCents: number; refundedCents: number }): PaymentStatus {
  const net = s.paidCents - s.refundedCents;
  if (s.refundedCents > 0 && net <= 0) return 'refunded';
  if (s.targetCents === null || (s.targetCents === 0 && s.paidCents === 0)) return net > 0 ? 'partially_paid' : 'none';
  if (net >= s.targetCents) return 'paid';
  if (s.refundedCents > 0) return 'partially_refunded';
  return net > 0 ? 'partially_paid' : 'pending';
}

/** The idempotency key of one part of a version's payment (`attempt` grows after a link expires). */
export function chargeKey(planId: string, version: number, part: string, attempt: number): string {
  return `bp:${planId}:v${version}:${part}:${attempt}`;
}

/** The version and part a charge key belongs to (null: not a Beauty Plan key). */
export function parseChargeKey(key: string | null): { planId: string; version: number; part: string; attempt: number } | null {
  const m = key ? /^bp:([0-9a-f-]{36}):v(\d+):(cash|card|step-[0-9a-f-]{36}):(\d+)$/.exec(key) : null;
  return m ? { planId: m[1]!, version: Number(m[2]), part: m[3]!, attempt: Number(m[4]) } : null;
}
