'use client';

import { ApiError } from '@af/sdk';
import { Button, Checkbox, DatePicker, Field, MoneyInput, NumberInput, Select, Skeleton, TextInput, Textarea, ToggleRow, useToast } from '@af/ui';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { TREATMENT_REGIONS } from '../face3d/pages/treatmentRegions';
import { ActionError, useFmt } from '../founder/shared';
import { draftErrors, draftInput, draftMoney, draftOf, emptyGoal, emptyStep, move, newDraft, todayIso, type Draft, type DraftStep } from './logic';
import { PLAN_METHODS, type Plan, type PlanSettings, type Procedure } from './types';
import './beautyplan.css';

/**
 * The Beauty Plan editor over the patient record (`/pacientes/<id>/planos/novo` and
 * `/pacientes/<id>/planos/<planId>/editar`): goals, steps (procedure, regions, sessions, date,
 * price), discount, payment terms (à vista by Pix or boleto with an optional discount, card in up
 * to the country's maximum instalments, per step), validity, considerations and the closing note.
 * Totals update while typing with the server's rounding. Editing a plan the patient already has
 * returns it to draft as a new version (the accepted one stays in the history).
 */
export function PlanEditorSheet({ mode, patientId, planId }: { mode: 'intercepted' | 'page'; patientId: string; planId?: string }) {
  const { t } = useApp();
  const parent = planId ? `/pacientes/${patientId}/planos/${planId}` : `/pacientes/${patientId}`;
  return (
    <RouteSheet mode={mode} parentHref={parent} size="xl" title={planId ? t('beautyPlan.editor.editTitle') : t('beautyPlan.editor.newTitle')} description={t('beautyPlan.editor.hint')}>
      <EditorBody patientId={patientId} planId={planId} />
    </RouteSheet>
  );
}

function EditorBody({ patientId, planId }: { patientId: string; planId?: string }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const fmt = useFmt();
  const overlay = useOverlay();
  const router = useRouter();
  const toast = useToast();
  const [settings, setSettings] = useState<PlanSettings | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [procedures, setProcedures] = useState<Procedure[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const today = useMemo(() => todayIso(), []);

  useEffect(() => {
    let live = true;
    const procs = can('clinical.procedure.read') ? call((api) => api.GET('/procedures', { params: { query: {} } })).then((r) => r.items, () => []) : Promise.resolve([] as Procedure[]);
    Promise.all([call((api) => api.GET('/beauty-plans/settings', { params: { query: {} } })), planId ? call((api) => api.GET('/beauty-plans/{planId}', { params: { path: { planId } } })) : Promise.resolve(null), procs]).then(
      ([s, p, pr]) => {
        if (!live) return;
        setSettings(s);
        setPlan(p);
        setProcedures(pr);
        setDraft(p ? draftOf(p) : newDraft(s, today));
      },
      (e: unknown) => live && setLoadError(e),
    );
    return () => {
      live = false;
    };
  }, [call, can, planId, today]);

  if (loadError) return <ActionError error={loadError} />;
  if (!draft || !settings) return <Skeleton height={420} />;

  const countryMax = settings.country.maxInstallments;
  const errors = attempted ? draftErrors(draft, countryMax, today) : {};
  const err = (k: string) => (errors[k] ? t(errors[k], { max: countryMax }) : undefined);
  const money = draftMoney(draft);
  const currency = plan?.total.currency ?? settings.country.currency;
  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
  const setStep = (key: string, patch: Partial<DraftStep>) => set({ steps: draft.steps.map((s) => (s.key === key ? { ...s, ...patch } : s)) });

  const save = async () => {
    setAttempted(true);
    if (Object.keys(draftErrors(draft, countryMax, today)).length > 0 || busy) return;
    setBusy(true);
    setError(null);
    try {
      const body = draftInput(draft);
      if (planId) {
        await call((api) => api.PUT('/beauty-plans/{planId}', { params: { path: { planId } }, body }));
        overlay.closeAfterSave();
      } else {
        const created = await call((api) => api.POST('/beauty-plans', { body: { ...body, patientId } }));
        toast.success(t('common.saved'));
        router.replace(`/pacientes/${patientId}/planos/${created.id}`, { scroll: false });
      }
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  };

  const procedureOptions = procedures.map((p) => ({ value: p.id, label: p.name }));
  const priceOf = (id: string) => procedures.find((p) => p.id === id)?.price?.amountCents ?? null;

  return (
    <form
      className="bp-form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {plan && plan.status !== 'draft' && (
        <p className="bp-note" role="status">
          {t('beautyPlan.editor.newVersion', { n: plan.version + 1 })}
        </p>
      )}
      <Field label={t('beautyPlan.editor.title')} error={err('title')} required>
        <TextInput value={draft.title} onChange={(e) => set({ title: e.target.value })} maxLength={160} placeholder={t('beautyPlan.editor.titlePlaceholder')} />
      </Field>
      <Field label={t('beautyPlan.editor.intro')} hint={t('beautyPlan.editor.introHint')} optional>
        <Textarea value={draft.intro} onChange={(e) => set({ intro: e.target.value })} maxLength={4000} rows={3} />
      </Field>

      <fieldset className="bp-fieldset">
        <legend>{t('beautyPlan.editor.goals')}</legend>
        {draft.goals.length === 0 && <p className="muted small">{t('beautyPlan.editor.goalsEmpty')}</p>}
        {draft.goals.map((g, i) => (
          <div key={g.key} className="bp-grid">
            <Field label={t('beautyPlan.editor.goalN', { n: i + 1 })} error={err(`goals.${g.key}.title`)} required>
              <TextInput value={g.title} maxLength={160} onChange={(e) => set({ goals: draft.goals.map((x) => (x.key === g.key ? { ...x, title: e.target.value } : x)) })} />
            </Field>
            <Field label={t('beautyPlan.editor.goalDetail')} optional>
              <TextInput value={g.description} maxLength={1000} onChange={(e) => set({ goals: draft.goals.map((x) => (x.key === g.key ? { ...x, description: e.target.value } : x)) })} />
            </Field>
            <div className="bp-row">
              <Button type="button" size="sm" variant="quiet" disabled={i === 0} onClick={() => set({ goals: move(draft.goals, i, -1) })}>
                {t('beautyPlan.editor.up')}
              </Button>
              <Button type="button" size="sm" variant="quiet" disabled={i === draft.goals.length - 1} onClick={() => set({ goals: move(draft.goals, i, 1) })}>
                {t('beautyPlan.editor.down')}
              </Button>
              <Button type="button" size="sm" variant="quiet" onClick={() => set({ goals: draft.goals.filter((x) => x.key !== g.key) })}>
                {t('beautyPlan.editor.remove')}
              </Button>
            </div>
          </div>
        ))}
        {draft.goals.length < 12 && (
          <Button type="button" size="sm" variant="ghost" onClick={() => set({ goals: [...draft.goals, emptyGoal()] })}>
            {t('beautyPlan.editor.addGoal')}
          </Button>
        )}
      </fieldset>

      <fieldset className="bp-fieldset">
        <legend>{t('beautyPlan.editor.steps')}</legend>
        {draft.steps.map((s, i) => (
          <fieldset key={s.key} className="bp-fieldset">
            <legend>{t('beautyPlan.view.stepN', { n: i + 1 })}</legend>
            <div className="bp-grid">
              <Field label={t('beautyPlan.editor.stepTitle')} error={err(`steps.${s.key}.title`)} required>
                <TextInput value={s.title} maxLength={160} onChange={(e) => setStep(s.key, { title: e.target.value })} />
              </Field>
              {procedureOptions.length > 0 && (
                <Field label={t('beautyPlan.editor.procedure')} optional>
                  <Select
                    value={s.procedureId ?? ''}
                    options={[{ value: '', label: t('beautyPlan.editor.noProcedure') }, ...procedureOptions]}
                    onValueChange={(v) => {
                      const price = v ? priceOf(v) : null;
                      const name = procedures.find((p) => p.id === v)?.name;
                      setStep(s.key, { procedureId: v || null, ...(s.priceCents === null && price !== null ? { priceCents: price } : {}), ...(!s.title.trim() && name ? { title: name } : {}) });
                    }}
                  />
                </Field>
              )}
            </div>
            <Field label={t('beautyPlan.editor.stepDetail')} optional>
              <Textarea value={s.description} maxLength={2000} rows={2} onChange={(e) => setStep(s.key, { description: e.target.value })} />
            </Field>
            <fieldset className="bp-regions" aria-label={t('beautyPlan.editor.regions')}>
              <span className="muted small" aria-hidden>
                {t('beautyPlan.editor.regions')}
              </span>
              {TREATMENT_REGIONS.map((r) => {
                const on = s.regionIds.includes(r.id);
                return (
                  <button
                    key={r.id}
                    type="button"
                    className="bp-region"
                    aria-pressed={on}
                    disabled={!on && s.regionIds.length >= 20}
                    onClick={() => setStep(s.key, { regionIds: on ? s.regionIds.filter((x) => x !== r.id) : [...s.regionIds, r.id] })}
                  >
                    {t(`voice.region.${r.id}`)}
                  </button>
                );
              })}
            </fieldset>
            <div className="bp-grid bp-grid--3">
              <Field label={t('beautyPlan.editor.sessions')} error={err(`steps.${s.key}.sessions`)} required>
                <NumberInput value={s.sessions} onValueChange={(sessions) => setStep(s.key, { sessions })} min={1} max={50} decimals={0} inputMode="numeric" />
              </Field>
              <Field label={t('beautyPlan.editor.plannedFor')} optional>
                <DatePicker value={s.plannedFor} onValueChange={(v) => setStep(s.key, { plannedFor: v })} />
              </Field>
              <Field label={t('beautyPlan.editor.price')} error={err(`steps.${s.key}.price`)} required>
                <MoneyInput value={s.priceCents} onValueChange={(priceCents) => setStep(s.key, { priceCents })} currency={currency} maxCents={100_000_000} />
              </Field>
            </div>
            <div className="bp-row">
              <Button type="button" size="sm" variant="quiet" disabled={i === 0} onClick={() => set({ steps: move(draft.steps, i, -1) })}>
                {t('beautyPlan.editor.up')}
              </Button>
              <Button type="button" size="sm" variant="quiet" disabled={i === draft.steps.length - 1} onClick={() => set({ steps: move(draft.steps, i, 1) })}>
                {t('beautyPlan.editor.down')}
              </Button>
              <Button type="button" size="sm" variant="quiet" disabled={draft.steps.length === 1} onClick={() => set({ steps: draft.steps.filter((x) => x.key !== s.key) })}>
                {t('beautyPlan.editor.remove')}
              </Button>
            </div>
          </fieldset>
        ))}
        {draft.steps.length < 40 && (
          <Button type="button" size="sm" variant="ghost" onClick={() => set({ steps: [...draft.steps, emptyStep()] })}>
            {t('beautyPlan.editor.addStep')}
          </Button>
        )}
      </fieldset>

      <fieldset className="bp-fieldset">
        <legend>{t('beautyPlan.editor.payment')}</legend>
        <div className="bp-grid">
          <Field label={t('beautyPlan.editor.discount')} error={err('discount')} optional>
            <MoneyInput value={draft.discountCents} onValueChange={(discountCents) => set({ discountCents })} currency={currency} maxCents={100_000_000} />
          </Field>
          <Field label={t('beautyPlan.editor.validUntil')} hint={t('beautyPlan.editor.validUntilHint')} error={err('validUntil')} optional>
            <DatePicker value={draft.validUntil} min={today} onValueChange={(v) => set({ validUntil: v })} />
          </Field>
        </div>
        <div className="bp-row" role="group" aria-label={t('beautyPlan.editor.methods')}>
          {PLAN_METHODS.map((m) => (
            <Checkbox
              key={m}
              label={t(`beautyPlan.method.${m}`)}
              checked={draft.methods.includes(m)}
              onCheckedChange={(on) => set({ methods: on ? [...draft.methods, m] : draft.methods.filter((x) => x !== m) })}
            />
          ))}
        </div>
        {errors.methods && (
          <p className="bp-alert small" role="alert">
            {t(errors.methods)}
          </p>
        )}
        <div className="bp-grid">
          {draft.methods.includes('card') && (
            <Field label={t('beautyPlan.editor.maxInstallments')} hint={t('beautyPlan.editor.maxInstallmentsHint', { max: countryMax })} error={err('maxInstallments')} required>
              <NumberInput value={draft.maxInstallments} onValueChange={(maxInstallments) => set({ maxInstallments })} min={1} max={countryMax} decimals={0} inputMode="numeric" unit="×" />
            </Field>
          )}
          {(draft.methods.includes('pix') || draft.methods.includes('boleto')) && (
            <Field label={t('beautyPlan.editor.cashDiscount')} hint={t('beautyPlan.editor.cashDiscountHint')} error={err('cashDiscount')} optional>
              <NumberInput value={draft.cashDiscountPct} onValueChange={(cashDiscountPct) => set({ cashDiscountPct })} min={0} max={50} decimals={2} inputMode="decimal" unit="%" />
            </Field>
          )}
        </div>
        <ToggleRow label={t('beautyPlan.editor.perStep')} description={t('beautyPlan.editor.perStepHint')} checked={draft.allowPerStep} onCheckedChange={(allowPerStep) => set({ allowPerStep })} />
        <div className="bp-totals" aria-live="polite">
          <div>
            <span>{t('beautyPlan.editor.total')}</span>
            <strong>{fmt.money(money.total, currency)}</strong>
          </div>
          {money.discount > 0 && (
            <div>
              <span>{t('beautyPlan.editor.discount')}</span>
              <strong>− {fmt.money(money.discount, currency)}</strong>
            </div>
          )}
          <div>
            <span>{t('beautyPlan.view.investment')}</span>
            <strong>{fmt.money(money.investment, currency)}</strong>
          </div>
          {money.options.includes('cash') && money.cash !== money.investment && (
            <div className="muted small">
              <span>{t('beautyPlan.editor.cashPrice')}</span>
              <span>{fmt.money(money.cash, currency)}</span>
            </div>
          )}
          {money.options.includes('card') && money.card.count > 1 && (
            <div className="muted small">
              <span>{t('beautyPlan.editor.cardPrice')}</span>
              <span>{t('beautyPlan.editor.cardLine', { n: money.card.count, each: fmt.money(money.card.eachCents, currency) })}</span>
            </div>
          )}
        </div>
      </fieldset>

      <Field label={t('beautyPlan.editor.considerations')} hint={t('beautyPlan.editor.considerationsHint')} optional>
        <Textarea value={draft.considerations} onChange={(e) => set({ considerations: e.target.value })} maxLength={4000} rows={3} />
      </Field>
      <Field label={t('beautyPlan.editor.closingNote')} optional>
        <Textarea value={draft.closingNote} onChange={(e) => set({ closingNote: e.target.value })} maxLength={2000} rows={2} />
      </Field>

      {error instanceof ApiError && error.code === 'validation_failed' && error.fields['payment.maxInstallments'] === 'exceeds_country_max' ? (
        <p className="bp-alert" role="alert">
          {t('beautyPlan.err.installmentsMax', { max: countryMax })}
        </p>
      ) : (
        <ActionError error={error} />
      )}
      <div className="bp-row bp-row--between">
        <Button type="button" variant="ghost" onClick={() => overlay.close()}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" loading={busy}>
          {planId ? t('beautyPlan.editor.save') : t('beautyPlan.editor.create')}
        </Button>
      </div>
    </form>
  );
}
