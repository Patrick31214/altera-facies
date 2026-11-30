'use client';

import { DatePicker, Eyebrow, Field, MoneyInput, NumberInput, RadioCardGroup, SegmentedControl, Select, TextInput, Textarea, ToggleGrid, ToggleRow } from '@af/ui';
import Link from 'next/link';
import type { Dispatch, SetStateAction } from 'react';
import { useApp } from '@/lib/app-context';
import { LIMIT_KEYS, LIMIT_LABEL, MODULE_KEYS, MODULE_LABEL } from '../entitlements';
import { fieldError, useFmt } from '../shared';
import type { Plan, UsageMeter } from '../types';
import { slugCode, type PlanDraft } from './planDraft';

type SetDraft = Dispatch<SetStateAction<PlanDraft>>;

interface SectionProps {
  d: PlanDraft;
  set: SetDraft;
  ro?: boolean;
  error?: unknown;
}

/** Name, internal code and description. */
export function IdentityFields({ d, set, ro, error, autoCode }: SectionProps & { autoCode?: boolean }) {
  const { t } = useApp();
  return (
    <div className="founder-fields founder-fields--wide">
      <Field label={t('founder.plan.name')} required error={fieldError(t, error, 'name')}>
        <TextInput
          value={d.name}
          maxLength={100}
          disabled={ro}
          onChange={(e) => {
            const name = e.target.value;
            set((s) => ({ ...s, name, ...(autoCode && s.code === slugCode(s.name) ? { code: slugCode(name) } : {}) }));
          }}
        />
      </Field>
      <Field label={t('founder.plan.code')} hint={t('founder.plan.codeHint')} required error={fieldError(t, error, 'code')}>
        <TextInput value={d.code} maxLength={60} disabled={ro} spellCheck={false} onChange={(e) => set((s) => ({ ...s, code: e.target.value.toLowerCase() }))} />
      </Field>
      <Field label={t('founder.plan.description')} optional className="founder-span-all" error={fieldError(t, error, 'description')}>
        <Textarea value={d.description} maxLength={1000} rows={2} disabled={ro} onChange={(e) => set((s) => ({ ...s, description: e.target.value }))} />
      </Field>
    </div>
  );
}

/** Prices, trial, visibility, status, availability window and display order. */
export function PricingFields({ d, set, ro, error, archived }: SectionProps & { archived?: boolean }) {
  const { t } = useApp();
  return (
    <div className="founder-fields">
      <Field label={t('founder.plan.monthly')} required error={fieldError(t, error, 'priceMonthlyCents')}>
        <MoneyInput value={d.priceMonthlyCents} maxCents={100_000_000} disabled={ro} onValueChange={(v) => set((s) => ({ ...s, priceMonthlyCents: v }))} />
      </Field>
      <Field label={t('founder.plan.annual')} required error={fieldError(t, error, 'priceAnnualCents')}>
        <MoneyInput value={d.priceAnnualCents} maxCents={1_200_000_000} disabled={ro} onValueChange={(v) => set((s) => ({ ...s, priceAnnualCents: v }))} />
      </Field>
      <Field label={t('founder.plan.trial')} error={fieldError(t, error, 'trialDays')}>
        <NumberInput value={d.trialDays} min={0} max={365} unit={t('founder.plan.days')} disabled={ro} onValueChange={(v) => set((s) => ({ ...s, trialDays: v }))} />
      </Field>
      <Field label={t('founder.plan.order')} hint={t('founder.plan.orderHint')} error={fieldError(t, error, 'displayOrder')}>
        <NumberInput value={d.displayOrder} min={0} max={10_000} disabled={ro} onValueChange={(v) => set((s) => ({ ...s, displayOrder: v }))} />
      </Field>
      <div className="founder-span-2 stack">
        <Eyebrow>{t('founder.plan.visibility')}</Eyebrow>
        <SegmentedControl
          aria-label={t('founder.plan.visibility')}
          value={d.visibility}
          disabled={ro}
          fullWidth
          onValueChange={(v) => set((s) => ({ ...s, visibility: v }))}
          options={[
            { value: 'public', label: t('founder.plan.visibility.public') },
            { value: 'hidden', label: t('founder.plan.visibility.hidden') },
            { value: 'promotional', label: t('founder.plan.visibility.promotional') },
          ]}
        />
      </div>
      <div className="founder-span-2 stack">
        <Eyebrow>{t('founder.plan.status')}</Eyebrow>
        <SegmentedControl
          aria-label={t('founder.plan.status')}
          value={d.status}
          disabled={ro || archived}
          fullWidth
          onValueChange={(v) => set((s) => ({ ...s, status: v }))}
          options={[
            { value: 'draft', label: t('founder.plan.status.draft') },
            { value: 'active', label: t('founder.plan.status.active') },
          ]}
        />
      </div>
      <Field label={t('founder.plan.availableFrom')} optional error={fieldError(t, error, 'availableFrom')}>
        <DatePicker value={d.availableFrom} disabled={ro} onValueChange={(v) => set((s) => ({ ...s, availableFrom: v }))} />
      </Field>
      <Field label={t('founder.plan.availableUntil')} optional error={fieldError(t, error, 'availableUntil')}>
        <DatePicker value={d.availableUntil} min={d.availableFrom ?? undefined} disabled={ro} onValueChange={(v) => set((s) => ({ ...s, availableUntil: v }))} />
      </Field>
    </div>
  );
}

/** Promotion details: the base plan and the label shown to clinics. */
export function PromoFields({ d, set, ro, error, plans, onBaseChange }: SectionProps & { plans: readonly Plan[]; onBaseChange?: (plan: Plan | null) => void }) {
  const { t } = useApp();
  const fmt = useFmt();
  const options = plans
    .filter((p) => !p.deleted && p.visibility !== 'promotional')
    .map((p) => ({ value: p.id, label: p.name, description: t('founder.plan.perMonth', { price: fmt.money(p.priceMonthlyCents) }) }));
  return (
    <div className="founder-fields founder-fields--wide">
      <Field label={t('founder.plan.basePlan')} hint={t('founder.plan.basePlanHint')} error={fieldError(t, error, 'basePlanId')}>
        <Select
          value={d.basePlanId ?? ''}
          disabled={ro}
          options={options}
          placeholder={t('founder.plan.basePlanNone')}
          onValueChange={(v) => {
            set((s) => ({ ...s, basePlanId: v }));
            onBaseChange?.(plans.find((p) => p.id === v) ?? null);
          }}
        />
      </Field>
      <Field label={t('founder.plan.promoLabel')} hint={t('founder.plan.promoLabelHint')} error={fieldError(t, error, 'promoLabel')}>
        <TextInput value={d.promoLabel} maxLength={60} disabled={ro} onChange={(e) => set((s) => ({ ...s, promoLabel: e.target.value }))} />
      </Field>
    </div>
  );
}

/** MÓDULOS INCLUÍDOS: one switch per module of the entitlement catalog. */
export function ModulesGrid({ d, set, ro }: SectionProps) {
  const { t } = useApp();
  return (
    <section className="founder-section" aria-labelledby="founder-modules-h">
      <h3 id="founder-modules-h" className="af-eyebrow">
        {t('founder.plan.modules')}
      </h3>
      <ToggleGrid columns={4}>
        {MODULE_KEYS.map((k) => (
          <ToggleRow
            key={k}
            label={t(MODULE_LABEL[k])}
            checked={d.ent.modules[k]}
            disabled={ro}
            onCheckedChange={(on) => set((s) => ({ ...s, ent: { ...s.ent, modules: { ...s.ent.modules, [k]: on } } }))}
          />
        ))}
      </ToggleGrid>
    </section>
  );
}

/** LIMITES E FRANQUIAS: empty = unlimited. */
export function LimitsFields({ d, set, ro, error }: SectionProps) {
  const { t } = useApp();
  return (
    <section className="founder-section" aria-labelledby="founder-limits-h">
      <h3 id="founder-limits-h" className="af-eyebrow">
        {t('founder.plan.limits')}
      </h3>
      <div className="founder-fields">
        {LIMIT_KEYS.map((k, i) => (
          <Field key={k} label={t(LIMIT_LABEL[k].label)} error={fieldError(t, error, `entitlements.${MODULE_KEYS.length + i}.limitValue`)}>
            <NumberInput
              value={d.ent.limits[k]}
              min={0}
              max={1_000_000_000}
              unit={t(LIMIT_LABEL[k].unit)}
              placeholder={t('common.unlimited')}
              disabled={ro}
              onValueChange={(v) => set((s) => ({ ...s, ent: { ...s.ent, limits: { ...s.ent.limits, [k]: v } } }))}
            />
          </Field>
        ))}
      </div>
      <p className="muted small">{t('founder.plan.limitsHint')}</p>
    </section>
  );
}

/** WHATSAPP: included by the platform (with a monthly allowance) or the clinic's own number. */
export function WhatsappChoice({ d, set, ro, meters }: SectionProps & { meters: readonly UsageMeter[] }) {
  const { t } = useApp();
  const fmt = useFmt();
  const price = meters.find((m) => m.key === 'whatsapp.message.utility')?.current;
  const included = d.ent.limits['limit.whatsapp_messages_month'];
  const overage = price ? fmt.money(Math.round(price.unitPriceCents / price.perQuantity)) : null;
  return (
    <section className="founder-section" aria-labelledby="founder-wa-h">
      <h3 id="founder-wa-h" className="af-eyebrow">
        {t('founder.plan.whatsapp')}
      </h3>
      <RadioCardGroup
        aria-label={t('founder.plan.whatsapp')}
        value={d.ent.whatsapp}
        disabled={ro}
        onValueChange={(v) => set((s) => ({ ...s, ent: { ...s.ent, whatsapp: v } }))}
        options={[
          {
            value: 'platform',
            title: t('founder.plan.waPlatform'),
            description: [
              included === null ? t('founder.plan.waUnlimited') : t('founder.plan.waIncluded', { count: fmt.int(included) }),
              overage ? t('founder.plan.waOverage', { price: overage }) : t('founder.plan.waNoPrice'),
            ].join(' · '),
          },
          { value: 'own', title: t('founder.plan.waOwn'), description: t('founder.plan.waOwnBody') },
        ]}
      />
      <p className="muted small">
        <Link className="founder-link" href="/founder/gastos/precos/whatsapp.message.utility">
          {t('founder.plan.waPriceLink')}
        </Link>
      </p>
    </section>
  );
}
