'use client';

import { ApiError } from '@af/sdk';
import { Button, Field, NumberInput, Pill, Select, Sheet, Skeleton, Textarea, TextInput, useToast } from '@af/ui';
import { useEffect, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import type { PointSide } from '../model';
import { kindLabel } from '../studio/format';
import { useUrlParam } from '../studio/urlState';
import { ActionError } from './ActionError';
import type { ApiLot, ApiProduct, ApiRecordInput } from './apiTypes';
import { treatmentRegionChoices } from './choices';
import { applicationProblems, initialApplications, LOT_REQUIRED, type AppDraft, type DraftAlert as Alert } from './drafts';
import { studioKind } from './studioData';
import { isLateralised, normaliseSide, POINT_SIDES } from './treatmentRegions';

/**
 * "Registrar no prontuário" (`?prontuario=revisar`): the Smart Face Map's planned points as a record draft the
 * professional reviews — product, mandatory lot, quantity, region and side, depth and technique — and saves with
 * Build 2's `records.create` (stock is deducted then; the applied points are marked applied). Contraindications
 * the patient has must be acknowledged before saving.
 */
export function RecordDraftSheet({
  patientId,
  sessionId,
  sessionLabel,
  products,
  lots,
  onSaved,
}: {
  readonly patientId: string;
  readonly sessionId: string;
  readonly sessionLabel: string;
  readonly products: readonly ApiProduct[];
  readonly lots: readonly ApiLot[];
  readonly onSaved: () => void;
}) {
  const { t } = useApp();
  const [param, , close] = useUrlParam('prontuario');
  const open = param !== null;
  return (
    <Sheet
      open={open}
      onOpenChange={(o) => !o && close()}
      size="lg"
      eyebrow={sessionLabel}
      title={t('face3dPages.record.title')}
      description={t('face3dPages.record.body')}
    >
      {open && <RecordForm key={sessionId} patientId={patientId} sessionId={sessionId} products={products} lots={lots} onClose={close} onSaved={onSaved} />}
    </Sheet>
  );
}

function RecordForm({
  patientId,
  sessionId,
  products,
  lots,
  onClose,
  onSaved,
}: {
  patientId: string;
  sessionId: string;
  products: readonly ApiProduct[];
  lots: readonly ApiLot[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const [apps, setApps] = useState<AppDraft[] | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [notes, setNotes] = useState('');
  const [alerts, setAlerts] = useState<Alert[] | null>(null);
  const [acknowledged, setAcknowledged] = useState<ReadonlySet<string>>(new Set());
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const regions = treatmentRegionChoices(t);

  useEffect(() => {
    let cancelled = false;
    call((api) => api.GET('/sessions/{sessionId}/planned-points/record-draft', { params: { path: { sessionId } } }))
      .then((d) => !cancelled && setApps(initialApplications(d, products, lots)))
      .catch((e: unknown) => !cancelled && setLoadError(e));
    return () => {
      cancelled = true;
    };
  }, [call, sessionId, products, lots]);

  if (loadError) return <ActionError error={loadError} />;
  if (!apps)
    return (
      <div aria-busy="true" className="f3p-form">
        <Skeleton height={120} />
        <Skeleton height={120} />
      </div>
    );
  if (apps.length === 0) return <p className="f3p-muted">{t('face3dPages.record.empty')}</p>;

  const set = (id: string, patch: Partial<AppDraft>) => setApps((list) => list && list.map((a) => (a.id === id ? { ...a, ...patch } : a)));
  const invalid = apps.some((a) => applicationProblems(a).length > 0);
  const unacknowledged = alerts?.some((a) => !acknowledged.has(a.id)) ?? false;

  const save = async () => {
    setAttempted(true);
    if (invalid || busy || unacknowledged) return;
    setBusy(true);
    setError(null);
    const body: ApiRecordInput = {
      patientId,
      sessionId,
      transcript: '',
      applications: apps.map((a) => {
        const product = products.find((p) => p.id === a.productId)!;
        const lot = lots.find((l) => l.id === a.lotId) ?? null;
        return {
          id: a.id,
          productKind: product.kind,
          productName: product.name,
          region: { id: a.regionId, side: normaliseSide(a.regionId, a.side) },
          quantity: { value: a.quantity!, unit: product.stockUnit },
          lot: lot ? { code: lot.code, productId: product.id, productName: product.name, productKind: product.kind } : null,
          depth: a.depth.trim() || null,
          technique: a.technique.trim() || null,
        };
      }),
      ...(notes.trim() ? { notes: notes.trim() } : {}),
      acknowledgedAlertIds: [...acknowledged],
    };
    try {
      await call((api) => api.POST('/records', { body }));
      toast.success(t('common.saved'));
      onClose();
      onSaved();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'acknowledgement_required' && Array.isArray(e.details.alerts)) {
        setAlerts(e.details.alerts as Alert[]);
      } else setError(e);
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
      {apps.map((a, i) => {
        const problems = attempted ? applicationProblems(a) : [];
        const kindProducts = products.filter((p) => p.kind === a.productKind);
        const product = products.find((p) => p.id === a.productId) ?? null;
        const productLots = lots.filter((l) => l.productId === a.productId);
        const lateral = isLateralised(a.regionId);
        return (
          <fieldset key={a.id} className="f3p-app">
            <legend className="f3p-app__head">
              <strong>{t('face3dPages.record.application', { n: i + 1 })}</strong>
              <Pill size="sm" tone={a.productKind === 'toxin' ? 'toxin' : a.productKind === 'filler' ? 'filler' : 'line'}>
                {kindLabel(t, studioKind(a.productKind))}
              </Pill>
            </legend>
            <div className="f3p-grid">
              <Field label={t('face3dPages.record.product')} error={problems.includes('product') ? t('face3dPages.record.productRequired') : undefined} hint={kindProducts.length === 0 ? t('face3dPages.record.noProducts') : undefined} required>
                <Select
                  value={a.productId}
                  onValueChange={(productId) => set(a.id, { productId, lotId: lots.find((l) => l.productId === productId)?.id ?? '' })}
                  options={kindProducts.map((p) => ({ value: p.id, label: p.name }))}
                />
              </Field>
              <Field
                label={t('face3dPages.record.lot')}
                required={LOT_REQUIRED.has(a.productKind)}
                optional={!LOT_REQUIRED.has(a.productKind)}
                error={problems.includes('lot') ? t('face3dPages.record.lotRequired') : undefined}
                hint={product && productLots.length === 0 ? t('face3dPages.record.noLots') : undefined}
                disabled={!product}
              >
                <Select
                  value={a.lotId}
                  onValueChange={(lotId) => set(a.id, { lotId })}
                  options={productLots.map((l) => ({
                    value: l.id,
                    label: l.code,
                    description: t('face3dPages.record.lotDetail', { remaining: `${l.remaining.value} ${l.remaining.unit}`, date: l.expiresAt.slice(0, 10) }),
                  }))}
                />
              </Field>
              <Field label={t('face3dPages.record.quantity')} error={problems.includes('quantity') ? t('face3dPages.record.quantityInvalid') : undefined} required>
                <NumberInput
                  value={a.quantity}
                  onValueChange={(quantity) => set(a.id, { quantity })}
                  min={0}
                  decimals={(product?.stockUnit ?? a.unit) === 'ml' ? 2 : 1}
                  unit={product?.stockUnit ?? a.unit}
                  inputMode="decimal"
                />
              </Field>
              <Field label={t('face3dPages.point.treatmentRegion')} error={problems.includes('region') ? t('face3dPages.point.treatmentRegionRequired') : undefined} required>
                <Select
                  value={a.regionId}
                  onValueChange={(regionId) => set(a.id, { regionId, side: normaliseSide(regionId, a.side) })}
                  options={regions.map((r) => ({ value: r.id, label: r.label }))}
                />
              </Field>
              <Field label={t('face3dPages.point.side')} disabled={!lateral}>
                <Select<PointSide>
                  value={normaliseSide(a.regionId, a.side)}
                  onValueChange={(side) => set(a.id, { side })}
                  options={POINT_SIDES.filter((s) => (lateral ? s !== 'midline' : s === 'midline')).map((s) => ({ value: s, label: t(`face3dPages.side.${s}`) }))}
                />
              </Field>
              <Field label={t('studio.form.depth')} optional>
                <TextInput value={a.depth} onChange={(e) => set(a.id, { depth: e.target.value })} maxLength={80} />
              </Field>
              <Field label={t('studio.form.technique')} optional>
                <TextInput value={a.technique} onChange={(e) => set(a.id, { technique: e.target.value })} maxLength={120} />
              </Field>
            </div>
          </fieldset>
        );
      })}
      <Field label={t('face3dPages.record.notes')} optional>
        <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={10_000} />
      </Field>
      {alerts && alerts.length > 0 && (
        <div className="f3p-step" role="alert">
          <p className="f3p-step__title">{t('face3dPages.record.alertsTitle')}</p>
          <p className="f3p-muted">{t('face3dPages.record.alertsBody')}</p>
          {alerts.map((al) => (
            <label key={al.id} className="f3p-check">
              <input
                type="checkbox"
                checked={acknowledged.has(al.id)}
                onChange={(e) =>
                  setAcknowledged((prev) => {
                    const next = new Set(prev);
                    if (e.target.checked) next.add(al.id);
                    else next.delete(al.id);
                    return next;
                  })
                }
              />
              <span>{al.description}</span>
            </label>
          ))}
        </div>
      )}
      <p className="f3p-muted">{t('face3dPages.record.stockNote')}</p>
      <ActionError error={error} />
      <div className="f3p-aside__actions">
        <Button type="button" variant="ghost" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" loading={busy} disabled={unacknowledged}>
          {t('face3dPages.record.save')}
        </Button>
      </div>
    </form>
  );
}
