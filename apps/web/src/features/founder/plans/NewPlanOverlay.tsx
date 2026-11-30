'use client';

import { Button, useToast } from '@af/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { RouteSheet } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { draftFromEntitlements } from '../entitlements';
import { ActionError, useFmt } from '../shared';
import type { Plan, UsageMeter } from '../types';
import { IdentityFields, LimitsFields, ModulesGrid, PricingFields, PromoFields, WhatsappChoice } from './PlanFields';
import { navigateAfterChange, navigateAfterClosing, plansHref } from './PlanEditor';
import { bodyFromDraft, newPlanDraft, previewMarginBp, promoDraftFrom, type PlanDraft } from './planDraft';

/**
 * "Novo plano" (/founder/planos/novo) and "Nova promoção" (/founder/planos/promocao/nova): a promotion is a
 * plan with promotional visibility, a base plan, a label and an availability window.
 */
export function NewPlanOverlay({
  mode,
  promotion = false,
  plans,
  meters,
}: {
  mode: 'intercepted' | 'page';
  promotion?: boolean;
  plans: readonly Plan[];
  meters: readonly UsageMeter[];
}) {
  const { t } = useApp();
  const { call } = useApi();
  const router = useRouter();
  const toast = useToast();
  const fmt = useFmt();
  const nextOrder = plans.reduce((m, p) => Math.max(m, p.displayOrder), 0) + 1;
  const firstBase = plans.find((p) => p.visibility !== 'promotional' && p.status === 'active') ?? null;
  const [d, setD] = useState<PlanDraft>(() => (promotion ? promoDraftFrom(firstBase, nextOrder) : newPlanDraft(nextOrder)));
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const margin = previewMarginBp(d, meters);
  // Intercepted: close the overlay first, then open the new plan; opened directly: go straight there.
  const go = (href: string) => (mode === 'intercepted' ? navigateAfterClosing(router, href) : navigateAfterChange(router, href));
  const formId = promotion ? 'founder-new-promo' : 'founder-new-plan';

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const plan = await call((api) => api.POST('/founder/plans', { body: bodyFromDraft(d) }));
      toast.success(promotion ? t('founder.plan.promoCreated', { name: plan.name }) : t('founder.plan.created', { name: plan.name }));
      go(plansHref(plan.status === 'archived' ? 'arquivados' : 'atuais', plan.id));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <RouteSheet
      mode={mode}
      parentHref="/founder/planos"
      size="xl"
      eyebrow={t('founder.plans.meta')}
      title={promotion ? t('founder.plans.newPromotion') : t('founder.plans.newPlan')}
      description={promotion ? t('founder.plan.newPromoBody') : t('founder.plan.newPlanBody')}
      footer={
        <>
          <p className="muted small">
            {t('founder.plan.marginLabel')} {margin === null ? t('founder.plan.marginUnknown') : fmt.pct(margin, 0)}
          </p>
          <Button type="submit" form={formId} loading={busy} disabled={!d.name.trim() || !d.code.trim()}>
            {promotion ? t('founder.plan.createPromo') : t('founder.plan.create')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="founder-editor"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {promotion && (
          <PromoFields
            d={d}
            set={setD}
            error={error}
            plans={plans}
            onBaseChange={(base) => {
              if (!base) return;
              setD((s) => ({
                ...s,
                priceMonthlyCents: base.priceMonthlyCents,
                priceAnnualCents: base.priceAnnualCents,
                trialDays: base.trialDays,
                ent: draftFromEntitlements(base.entitlements),
              }));
            }}
          />
        )}
        <IdentityFields d={d} set={setD} error={error} autoCode />
        <PricingFields d={d} set={setD} error={error} />
        <ModulesGrid d={d} set={setD} />
        <LimitsFields d={d} set={setD} error={error} />
        <WhatsappChoice d={d} set={setD} meters={meters} />
        <ActionError error={error} />
      </form>
    </RouteSheet>
  );
}
