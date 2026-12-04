'use client';

import { EmptyState, Icon, Pill } from '@af/ui';
import { CaretRight, Sparkle } from '@af/ui/icons';
import { useParamOverlay } from '@/lib/overlay';
import { usePortal } from '@/lib/portal';
import { formatMoney, PLAN_TONE, sortPlans, type PortalPlanRow } from '@/lib/records';
import { PlanSheet } from './PlanSheet';

/**
 * "Meu plano": the Beauty Plans the clinics sent, the ones waiting for approval first. Each opens
 * over the list (`?plano=<id>`, also the target of the plan's notifications); closing returns to
 * the same place (law 11).
 */
export function PlanList({ plans }: { plans: readonly PortalPlanRow[] }) {
  const { t, locale } = usePortal();
  const viewer = useParamOverlay('plano');
  const sorted = sortPlans(plans);
  const open = plans.find((p) => p.planId === viewer.value) ?? null;
  const multi = new Set(plans.map((p) => p.clinicName)).size > 1;

  return (
    <>
      {sorted.length === 0 ? (
        <EmptyState icon={<Icon icon={Sparkle} />} description={t('plan.none')} />
      ) : (
        <ul className="portal-list portal-list--cards">
          {sorted.map((p) => (
            <li key={p.planId}>
              <button type="button" className={p.awaitingAcceptance ? 'portal-tile portal-tile--attention' : 'portal-tile'} onClick={() => viewer.open(p.planId)}>
                <Icon icon={Sparkle} size={22} />
                <span className="portal-tile__text">
                  <span className="portal-tile__title">{p.title}</span>
                  <span className="portal-tile__meta">{[multi ? p.clinicName : null, formatMoney(p.investment.amountCents, p.investment.currency, locale)].filter(Boolean).join(' · ')}</span>
                </span>
                {p.awaitingAcceptance ? (
                  <span className="portal-tile__action">{t('plan.review')}</span>
                ) : (
                  <Pill size="sm" tone={p.underRevision ? 'warn' : PLAN_TONE[p.status]}>
                    {p.underRevision ? t('plan.revising') : t(`plan.status.${p.status}`)}
                  </Pill>
                )}
                <Icon icon={CaretRight} size={16} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {open && <PlanSheet patientId={open.patientId} planId={open.planId} onClose={viewer.close} />}
    </>
  );
}
