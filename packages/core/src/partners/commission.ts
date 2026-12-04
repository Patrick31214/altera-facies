import { divRound, percentOf } from '../money/index';

/**
 * Commission math (pure, integer minor units only). A rule is a percent (basis points) or a fixed
 * amount, paid once (first paid invoice) or recurring for N months after the clinic's first paid
 * invoice, with optional tiers that raise the rate once the partner reaches a number of sales
 * (mockup: "20% recorrente por 12 meses → 25% após 50 vendas → 30% após 150").
 */
export interface Tier {
  readonly minSales: number;
  readonly percentBp?: number;
  readonly amountCents?: number;
}

export interface Rule {
  readonly kind: 'percent' | 'fixed';
  readonly percentBp: number | null;
  readonly amountCents: number | null;
  readonly currency: string | null;
  readonly duration: 'one_off' | 'recurring';
  readonly recurringMonths: number | null;
  readonly tiers: readonly Tier[];
}

export interface InvoiceForCommission {
  readonly amountCents: number;
  readonly currency: string;
  readonly periodStart: Date;
  /** 1 for the subscription's first paid invoice. */
  readonly sequence: number;
}

export interface CommissionResult {
  readonly amountCents: number;
  readonly rateBp: number | null;
  /** -1 = the base rate, 0.. = the tier used. */
  readonly tierIndex: number;
}

/** Adds whole calendar months in UTC (31 Jan + 1 → 28/29 Feb). */
export function addMonths(d: Date, months: number): Date {
  const out = new Date(d);
  const day = out.getUTCDate();
  out.setUTCDate(1);
  out.setUTCMonth(out.getUTCMonth() + months);
  const last = new Date(Date.UTC(out.getUTCFullYear(), out.getUTCMonth() + 1, 0)).getUTCDate();
  out.setUTCDate(Math.min(day, last));
  return out;
}

export function validateTiers(tiers: readonly Tier[], kind: Rule['kind']): string | null {
  let previous = 0;
  for (const t of tiers) {
    if (!Number.isSafeInteger(t.minSales) || t.minSales < 1) return 'tier_min_sales';
    if (t.minSales <= previous) return 'tier_order';
    previous = t.minSales;
    if (kind === 'percent' && (t.percentBp === undefined || t.amountCents !== undefined || t.percentBp < 1 || t.percentBp > 10_000)) return 'tier_rate';
    if (kind === 'fixed' && (t.amountCents === undefined || t.percentBp !== undefined || t.amountCents < 1)) return 'tier_rate';
  }
  return null;
}

/** The tier in force for a partner with `sales` conversions (the highest threshold reached). */
export function tierFor(rule: Rule, sales: number): number {
  let index = -1;
  rule.tiers.forEach((t, i) => {
    if (sales >= t.minSales) index = i;
  });
  return index;
}

/** Whether a recurring rule still pays for an invoice starting at `periodStart`. */
export function withinDuration(rule: Rule, invoice: InvoiceForCommission, firstPaidAt: Date): boolean {
  if (rule.duration === 'one_off') return invoice.sequence === 1;
  if (rule.recurringMonths === null) return true;
  return invoice.periodStart < addMonths(firstPaidAt, rule.recurringMonths);
}

/**
 * The commission on one paid invoice, or null when the rule does not pay it (outside its
 * duration, or a fixed amount in another currency: there is never a currency conversion).
 */
export function commissionFor(rule: Rule, invoice: InvoiceForCommission, ctx: { sales: number; firstPaidAt: Date }): CommissionResult | null {
  if (invoice.amountCents <= 0) return null;
  if (!withinDuration(rule, invoice, ctx.firstPaidAt)) return null;
  const tierIndex = tierFor(rule, ctx.sales);
  const tier = tierIndex >= 0 ? rule.tiers[tierIndex] : undefined;
  if (rule.kind === 'percent') {
    const rate = tier?.percentBp ?? rule.percentBp ?? 0;
    const amount = percentOf(invoice.amountCents, rate);
    return amount > 0 ? { amountCents: amount, rateBp: rate, tierIndex } : null;
  }
  if (rule.currency !== invoice.currency) return null;
  // A fixed commission never exceeds the invoice it comes from.
  const amount = Math.min(tier?.amountCents ?? rule.amountCents ?? 0, invoice.amountCents);
  return amount > 0 ? { amountCents: amount, rateBp: null, tierIndex } : null;
}

/** The share of an accrual a refund takes back (proportional, never more than what remains). */
export function reversalFor(accrualCents: number, invoiceCents: number, refundedCents: number, alreadyReversedCents: number): number {
  if (accrualCents <= 0 || invoiceCents <= 0 || refundedCents <= 0) return 0;
  const share = refundedCents >= invoiceCents ? accrualCents : divRound(accrualCents * refundedCents, invoiceCents);
  return Math.max(0, Math.min(share, accrualCents - alreadyReversedCents));
}

/** Free e-mail domains: sharing one says nothing about who referred whom. */
export const FREE_MAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'hotmail.com', 'hotmail.com.br', 'outlook.com', 'outlook.com.br', 'live.com', 'msn.com',
  'yahoo.com', 'yahoo.com.br', 'icloud.com', 'me.com', 'mac.com', 'uol.com.br', 'bol.com.br', 'terra.com.br', 'ig.com.br',
  'proton.me', 'protonmail.com', 'aol.com', 'gmx.com', 'zoho.com', 'yandex.com', 'mail.com',
]);

export function emailDomain(email: string): string | null {
  const at = email.lastIndexOf('@');
  return at > 0 ? email.slice(at + 1).toLowerCase() : null;
}

/** Two addresses of the same private domain (the referrer's company e-mail): a self-referral signal. */
export function sameCompanyDomain(a: string, b: string): boolean {
  const da = emailDomain(a);
  const db = emailDomain(b);
  return !!da && da === db && !FREE_MAIL_DOMAINS.has(da);
}

/** A device class from a user agent, for click statistics (the user agent itself is not stored). */
export function deviceOf(userAgent: string | null | undefined): 'mobile' | 'tablet' | 'desktop' | 'bot' | 'unknown' {
  if (!userAgent) return 'unknown';
  const ua = userAgent.toLowerCase();
  if (/bot|crawler|spider|preview|curl|wget|headless/.test(ua)) return 'bot';
  if (/ipad|tablet/.test(ua)) return 'tablet';
  if (/mobile|iphone|android/.test(ua)) return 'mobile';
  return 'desktop';
}
