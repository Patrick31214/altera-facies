'use client';

import type { paths } from '@af/sdk';
import { ApiError } from '@af/sdk';
import { Pill, type PillTone } from '@af/ui';
import type { MessageKey, TFunction } from '@/i18n';
import { ErrorText } from '@/components/ErrorText';
import { useApp } from '@/lib/app-context';
import { type useFmt } from '../founder/shared';

type Get<P extends keyof paths> = paths[P] extends { get: { responses: { 200: { content: { 'application/json': infer R } } } } } ? R : never;

export type PartnersOverview = Get<'/founder/partners/overview'>;
export type PartnerPage = Get<'/founder/partners'>;
export type PartnerRow = PartnerPage['items'][number];
export type PartnerDetail = Get<'/founder/partners/{partnerId}'>;
export type CommissionRule = Get<'/founder/commission-rules'>['items'][number];
export type Program = Get<'/founder/partners/program'>;
export type PayoutPage = Get<'/founder/payouts'>;
export type Payout = PayoutPage['items'][number];
export type PayoutDetail = Get<'/founder/payouts/{payoutId}'>;
export type Portal = Get<'/partner/me'>;
export type LedgerPage = Get<'/partner/ledger'>;
export type LedgerEntry = LedgerPage['items'][number];
export type PartnerKind = 'affiliate' | 'partner';

/** The URL segment of each kind (/founder/afiliados, /founder/parceiros). */
export const KIND_PATH: Record<PartnerKind, string> = { affiliate: '/founder/afiliados', partner: '/founder/parceiros' };

export const PARTNER_STATUS: Record<string, { tone: PillTone; label: MessageKey }> = {
  pending: { tone: 'toxin', label: 'partners.status.pending' },
  active: { tone: 'ok', label: 'partners.status.active' },
  suspended: { tone: 'err', label: 'partners.status.suspended' },
};

export const PAYOUT_STATUS: Record<string, PillTone> = { pending_approval: 'warn', approved: 'toxin', processing: 'toxin', paid: 'ok', failed: 'err', canceled: 'line' };

export function StatusPill({ status, deleted }: { status: string; deleted?: boolean }) {
  const { t } = useApp();
  if (deleted) return <Pill tone="line">{t('partners.status.deleted')}</Pill>;
  const s = PARTNER_STATUS[status] ?? { tone: 'line' as const, label: 'partners.status.pending' as const };
  return <Pill tone={s.tone}>{t(s.label)}</Pill>;
}

export function PayoutPill({ status }: { status: string }) {
  const { t } = useApp();
  return <Pill tone={PAYOUT_STATUS[status] ?? 'line'}>{t(`partners.payouts.status.${status}` as MessageKey)}</Pill>;
}

/** The rule as the chips of screen 16: "20% recorrente por 12 meses → 25% após 50 vendas → 30% após 150". */
export function ruleChips(t: TFunction, fmt: ReturnType<typeof useFmt>, rule: Pick<CommissionRule, 'kind' | 'percentBp' | 'amountCents' | 'currency' | 'duration' | 'recurringMonths' | 'tiers'>): string[] {
  const value = (bp: number | null | undefined, cents: number | null | undefined) => (rule.kind === 'percent' ? fmt.pct(bp ?? 0, 2) : fmt.money(cents ?? 0, rule.currency ?? undefined));
  const base = value(rule.percentBp, rule.amountCents);
  let first: string;
  if (rule.duration === 'one_off') first = t(rule.kind === 'percent' ? 'partners.rule.percentOnce' : 'partners.rule.fixedOnce', { rate: base, amount: base });
  else if (rule.recurringMonths) first = t(rule.kind === 'percent' ? 'partners.rule.percentRecurring' : 'partners.rule.fixedRecurring', { rate: base, amount: base, months: rule.recurringMonths });
  else first = t(rule.kind === 'percent' ? 'partners.rule.percentForever' : 'partners.rule.fixedForever', { rate: base, amount: base });
  return [first, ...rule.tiers.map((tier) => t('partners.rule.tier', { rate: value(tier.percentBp, tier.amountCents), sales: tier.minSales }))];
}

const REASONS: Record<string, MessageKey> = {
  payout_amount: 'partners.err.payout_amount',
  no_payout_method: 'partners.err.no_payout_method',
  partner_not_active: 'partners.err.partner_not_active',
  open_payouts: 'partners.err.open_payouts',
  rule_in_use: 'partners.err.rule_in_use',
  code_taken: 'partners.err.code_taken',
  partner_email: 'partners.err.partner_email',
};

/** API errors with a partner-program explanation when there is one. */
export function PartnerError({ error }: { error: unknown }) {
  const { t } = useApp();
  if (!error) return null;
  const key = error instanceof ApiError && typeof error.details.reason === 'string' ? REASONS[error.details.reason] : undefined;
  if (key) {
    return (
      <p role="alert" className="af-error-text">
        {t(key)}
      </p>
    );
  }
  return <ErrorText error={error} />;
}
