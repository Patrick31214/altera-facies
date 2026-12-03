'use client';

import { Pill, type PillTone } from '@af/ui';
import type { TFunction } from '@/i18n';
import { useApp } from '@/lib/app-context';
import type { Plan } from './types';
import { useFmt } from './shared';

export function planStatusPill(t: TFunction, plan: Pick<Plan, 'status' | 'visibility' | 'deleted'>): { tone: PillTone; label: string } {
  if (plan.deleted) return { tone: 'line', label: t('founder.plan.status.deleted') };
  if (plan.status === 'archived') return { tone: 'line', label: t('founder.plan.status.archived') };
  if (plan.status === 'draft') return { tone: 'warn', label: t('founder.plan.status.draft') };
  if (plan.visibility === 'promotional') return { tone: 'toxin', label: t('founder.plan.status.promotional') };
  if (plan.visibility === 'hidden') return { tone: 'neutral', label: t('founder.plan.status.hidden') };
  return { tone: 'ok', label: t('founder.plan.status.active') };
}

export function PlanStatusPill({ plan }: { plan: Pick<Plan, 'status' | 'visibility' | 'deleted'> }) {
  const { t } = useApp();
  const s = planStatusPill(t, plan);
  return (
    <Pill tone={s.tone} size="sm">
      {s.label}
    </Pill>
  );
}

/** The benefit of a promo code in words ("30% por 3 meses", "R$ 50 no 1º ciclo"). */
export function useBenefit() {
  const { t } = useApp();
  const fmt = useFmt();
  return (c: { discountKind: 'percent' | 'fixed'; percentBp: number | null; amountOffCents: number | null; durationCycles: number | null }) => {
    const amount = c.discountKind === 'percent' ? fmt.pct(c.percentBp ?? 0) : fmt.money(c.amountOffCents ?? 0);
    if (c.durationCycles === null) return t('founder.promo.benefitForever', { amount });
    return t(c.durationCycles === 1 ? 'founder.promo.benefitOne' : 'founder.promo.benefitCycles', { amount, cycles: c.durationCycles });
  };
}
