'use client';

import { Button, Field, MoneyInput, NumberInput, Sheet, Skeleton, Textarea, TextInput, formatMoney, useToast } from '@af/ui';
import { useEffect, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { useUrlParam } from '../studio/urlState';
import { ActionError } from './ActionError';
import type { ApiPlanDraft, ApiPlanInput } from './apiTypes';
import { planTotal, type PlanItemDraft as ItemDraft } from './drafts';

type Tier = 'natural' | 'balance' | 'contour';
const TIERS: readonly Tier[] = ['natural', 'balance', 'contour'];

/**
 * "Montar Beauty Plan com a proposta B" (`?plano=balance`): the proposal as a Beauty Plan draft the professional
 * reviews — title, introduction, items with quantities, sessions and the clinic's prices (they start at zero: the
 * AI never prices) — and saves with Build 2's `beauty_plans.create`. Nothing is sent to the patient here.
 */
export function PlanDraftSheet({
  analysisId,
  patientId,
  currency,
  onCreated,
}: {
  readonly analysisId: string;
  readonly patientId: string;
  readonly currency: string;
  readonly onCreated: (plan: { id: string; title: string; total: { amountCents: number; currency: string } }) => void;
}) {
  const { t } = useApp();
  const [param, , close] = useUrlParam('plano');
  const tier = TIERS.find((x) => x === param) ?? null;
  return (
    <Sheet
      open={param !== null}
      onOpenChange={(o) => !o && close()}
      size="lg"
      eyebrow={t('faceAi.title')}
      title={t('face3dPages.plan.title')}
      description={t('face3dPages.plan.body')}
    >
      {tier ? (
        <PlanForm key={`${analysisId}:${tier}`} analysisId={analysisId} patientId={patientId} tier={tier} currency={currency} onClose={close} onCreated={onCreated} />
      ) : param !== null ? (
        <p className="f3p-muted">{t('face3dPages.plan.unknownTier')}</p>
      ) : null}
    </Sheet>
  );
}

function PlanForm({
  analysisId,
  patientId,
  tier,
  currency,
  onClose,
  onCreated,
}: {
  analysisId: string;
  patientId: string;
  tier: Tier;
  currency: string;
  onClose: () => void;
  onCreated: (plan: { id: string; title: string; total: { amountCents: number; currency: string } }) => void;
}) {
  const { t, locale } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const [draft, setDraft] = useState<ApiPlanDraft | null>(null);
  const [title, setTitle] = useState('');
  const [intro, setIntro] = useState('');
  const [items, setItems] = useState<ItemDraft[]>([]);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    let cancelled = false;
    call((api) => api.GET('/face-ai/analyses/{analysisId}/plan-draft', { params: { path: { analysisId }, query: { tier } } }))
      .then((d) => {
        if (cancelled) return;
        setDraft(d);
        setTitle(d.title);
        setIntro(d.intro);
        setItems(
          d.items.map((i, n) => ({
            key: `${n}`,
            title: i.title,
            quantity: i.quantity,
            unit: i.unit,
            productKind: i.productKind,
            regionIds: i.regionIds,
            sessions: i.sessions,
            priceCents: i.priceCents,
          })),
        );
      })
      .catch((e: unknown) => !cancelled && setLoadError(e));
    return () => {
      cancelled = true;
    };
  }, [call, analysisId, tier]);

  if (loadError) return <ActionError error={loadError} />;
  if (!draft)
    return (
      <div aria-busy="true" className="f3p-form">
        <Skeleton height={44} />
        <Skeleton height={140} />
      </div>
    );

  const set = (key: string, patch: Partial<ItemDraft>) => setItems((list) => list.map((i) => (i.key === key ? { ...i, ...patch } : i)));
  const invalid = !title.trim() || items.some((i) => !i.title.trim() || i.quantity === null || !(i.quantity > 0) || i.sessions === null || i.sessions < 1 || i.priceCents === null);

  const save = async () => {
    setAttempted(true);
    if (invalid || busy) return;
    setBusy(true);
    setError(null);
    const body: ApiPlanInput = {
      patientId,
      title: title.trim(),
      intro: intro.trim() || null,
      items: items.map((i) => ({
        title: i.title.trim(),
        productKind: i.productKind,
        regionIds: [...i.regionIds],
        quantity: i.quantity,
        unit: i.unit,
        sessions: i.sessions!,
        priceCents: i.priceCents!,
      })),
    };
    try {
      const plan = await call((api) => api.POST('/beauty-plans', { body }));
      toast.success(t('common.saved'));
      onCreated({ id: plan.id, title: plan.title, total: plan.investment });
      onClose();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="f3p-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      noValidate
    >
      <Field label={t('face3dPages.plan.planTitle')} error={attempted && !title.trim() ? t('face3dPages.plan.required') : undefined} required>
        <TextInput value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} />
      </Field>
      <Field label={t('face3dPages.plan.intro')} optional>
        <Textarea value={intro} onChange={(e) => setIntro(e.target.value)} maxLength={4000} />
      </Field>
      {items.length === 0 && <p className="f3p-muted">{t('face3dPages.plan.noItems')}</p>}
      {items.map((i) => (
        <fieldset key={i.key} className="f3p-app">
          <legend className="f3p-app__head">
            <strong>{i.title || t('face3dPages.plan.item')}</strong>
          </legend>
          <div className="f3p-grid">
            <Field label={t('face3dPages.plan.itemTitle')} error={attempted && !i.title.trim() ? t('face3dPages.plan.required') : undefined} required>
              <TextInput value={i.title} onChange={(e) => set(i.key, { title: e.target.value })} maxLength={160} />
            </Field>
            <Field label={t('face3dPages.plan.quantity')} hint={t('face3dPages.plan.quantityHint')} error={attempted && !(i.quantity !== null && i.quantity > 0) ? t('face3dPages.plan.required') : undefined} required>
              <NumberInput value={i.quantity} onValueChange={(quantity) => set(i.key, { quantity })} min={0} decimals={i.unit === 'ml' ? 2 : 1} unit={i.unit} inputMode="decimal" />
            </Field>
            <Field label={t('face3dPages.plan.sessions')} required>
              <NumberInput value={i.sessions} onValueChange={(sessions) => set(i.key, { sessions })} min={1} max={50} decimals={0} inputMode="numeric" />
            </Field>
            <Field label={t('face3dPages.plan.price')} hint={t('face3dPages.plan.priceHint')} required>
              <MoneyInput value={i.priceCents} onValueChange={(priceCents) => set(i.key, { priceCents })} currency={currency} />
            </Field>
          </div>
        </fieldset>
      ))}
      <p className="f3p-plan-total">
        <span>{t('face3dPages.plan.total')}</span>
        <span>{formatMoney(planTotal(items), currency, locale)}</span>
      </p>
      <p className="f3p-muted">{t('face3dPages.plan.note')}</p>
      <ActionError error={error} />
      <div className="f3p-aside__actions">
        <Button type="button" variant="ghost" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" loading={busy}>
          {t('face3dPages.plan.save')}
        </Button>
      </div>
    </form>
  );
}
