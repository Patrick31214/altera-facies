'use client';

import { Button, Field, NumberInput, Select, Sheet, useToast, useUiText, type SelectOption } from '@af/ui';
import { useState, type FormEvent } from 'react';
import { ErrorText } from '@/components/ErrorText';
import { useApp } from '@/lib/app-context';
import {
  PRODUCT_LABEL_PREFIX,
  type PlannedPointView,
  type PointSide,
  type ProductKind,
  type QuantityUnit,
  type SurfaceAnchor,
} from '../model';
import { kindLabel } from './format';
import { PRODUCT_KIND_ORDER } from './totals';
import type { PointFormValues, StudioMapping } from './types';

const NONE = '__none';
const UNITS: readonly QuantityUnit[] = ['U', 'ml', 'vial'];
const DEFAULT_UNIT: Record<ProductKind, QuantityUnit> = {
  toxin: 'U',
  filler: 'ml',
  biostimulator: 'vial',
  hyaluronidase: 'U',
  other: 'ml',
};

export interface PointFormOverlayProps {
  readonly open: boolean;
  readonly mode: 'new' | 'edit';
  /** The point being edited. */
  readonly point: PlannedPointView | null;
  /** Where the point sits (from the surface pick, or the edited point). */
  readonly anchor: SurfaceAnchor | null;
  readonly regionId: string | null;
  readonly regionName: string | null;
  readonly mapping: StudioMapping;
  readonly onClose: () => void;
  readonly onSubmit: (anchor: SurfaceAnchor, values: PointFormValues) => Promise<void>;
  readonly onRemove: ((id: string) => Promise<void>) | null;
}

interface Draft {
  kind: ProductKind;
  productId: string;
  lotId: string;
  quantity: number | null;
  unit: QuantityUnit;
  depthId: string;
  techniqueId: string;
  muscleId: string;
  depthMm: number | null;
  /** Treatment region of the clinical record (when the mapping offers them), its side, and whether it was chosen. */
  treatmentId: string;
  side: PointSide;
  treatmentChosen: boolean;
}

const SIDES: readonly PointSide[] = ['left', 'right', 'bilateral', 'midline'];

/** The suggestion for a picked surface region, kept only when it names one of the mapping's regions. */
function suggestion(
  mapping: StudioMapping,
  faceRegionId: string | null,
  kind: ProductKind,
): { treatmentId: string; side: PointSide } {
  const s = mapping.suggestTreatmentRegion?.(faceRegionId, kind) ?? null;
  if (!s || !mapping.treatmentRegions?.some((r) => r.id === s.regionId)) return { treatmentId: NONE, side: 'midline' };
  return { treatmentId: s.regionId, side: s.side };
}

function initialDraft(
  point: PlannedPointView | null,
  anchor: SurfaceAnchor | null,
  mapping: StudioMapping,
  faceRegionId: string | null,
): Draft {
  if (point) {
    const product = mapping.products.find(
      (p) => p.kind === point.productKind && p.name === point.productName,
    );
    const lot = product?.lots.find((l) => l.code === point.lotCode);
    return {
      kind: point.productKind,
      productId: product?.id ?? NONE,
      lotId: lot?.id ?? NONE,
      quantity: point.quantity.value,
      unit: point.quantity.unit,
      depthId: mapping.depths.find((d) => d.label === point.depth)?.id ?? NONE,
      techniqueId: mapping.techniques.find((d) => d.label === point.technique)?.id ?? NONE,
      muscleId: point.targetMuscleId ?? NONE,
      depthMm: point.anchor.depthMm,
      treatmentId: mapping.treatmentRegions?.some((r) => r.id === point.regionId) ? point.regionId : NONE,
      side: point.side ?? 'midline',
      treatmentChosen: true,
    };
  }
  const kind: ProductKind = 'toxin';
  const product = mapping.products.find((p) => p.kind === kind);
  return {
    kind,
    productId: product?.id ?? NONE,
    lotId: product?.lots[0]?.id ?? NONE,
    quantity: null,
    unit: product?.unit ?? DEFAULT_UNIT[kind],
    depthId: NONE,
    techniqueId: NONE,
    muscleId: NONE,
    depthMm: anchor?.depthMm ?? 0,
    ...suggestion(mapping, faceRegionId, kind),
    treatmentChosen: false,
  };
}

/**
 * The point form (Planejamento): product family, product and lot, quantity with its unit, depth, technique and
 * target muscle. Opens over the Studio with its own URL; saving closes it and confirms "Alterações salvas".
 */
export function PointFormOverlay(props: PointFormOverlayProps) {
  // Remount the form for every point so the draft starts from that point.
  const key = props.open ? `${props.mode}:${props.point?.id ?? 'new'}` : 'closed';
  return <PointForm key={key} {...props} />;
}

function PointForm({
  open,
  mode,
  point,
  anchor,
  regionName,
  regionId,
  mapping,
  onClose,
  onSubmit,
  onRemove,
}: PointFormOverlayProps) {
  const { t } = useApp();
  const { intlLocale } = useUiText();
  const toast = useToast();
  // For a new point `regionId` is the picked surface region; for an edited one it is the point's own region.
  const [draft, setDraft] = useState<Draft>(() => initialDraft(point, anchor, mapping, mode === 'new' ? regionId : null));
  const treatmentRegions = mapping.treatmentRegions ?? null;
  const treatment = treatmentRegions?.find((r) => r.id === draft.treatmentId) ?? null;
  const treatmentMissing = treatmentRegions !== null && treatment === null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [attempted, setAttempted] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const products = mapping.products.filter((p) => p.kind === draft.kind);
  const product = products.find((p) => p.id === draft.productId) ?? null;
  const quantityInvalid = draft.quantity === null || !(draft.quantity > 0);
  const productMissing = products.length > 0 && !product;
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const dateFmt = new Intl.DateTimeFormat(intlLocale, { dateStyle: 'short' });

  const choose = (choices: readonly { id: string; label: string }[]): SelectOption[] => [
    { value: NONE, label: t('studio.form.none') },
    ...choices.map((c) => ({ value: c.id, label: c.label })),
  ];

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setAttempted(true);
    if (!anchor || quantityInvalid || productMissing || treatmentMissing || busy) return;
    const depthMm = Math.max(0, draft.depthMm ?? 0);
    const lot = product?.lots.find((l) => l.id === draft.lotId) ?? null;
    const values: PointFormValues = {
      productKind: draft.kind,
      productId: product?.id ?? null,
      productName: product?.name ?? null,
      lotId: lot?.id ?? null,
      lotCode: lot?.code ?? null,
      quantity: { value: draft.quantity!, unit: product?.unit ?? draft.unit },
      depthId: draft.depthId === NONE ? null : draft.depthId,
      techniqueId: draft.techniqueId === NONE ? null : draft.techniqueId,
      targetMuscleId: draft.muscleId === NONE ? null : draft.muscleId,
      depthMm,
      regionId,
      treatmentRegion: treatment
        ? { regionId: treatment.id, side: treatment.lateralised ? (draft.side === 'midline' ? 'bilateral' : draft.side) : 'midline' }
        : null,
    };
    setBusy(true);
    setError(null);
    try {
      await onSubmit({ vertices: anchor.vertices, barycentric: anchor.barycentric, depthMm }, values);
      toast.success(t('common.saved'));
      onClose();
    } catch (caught) {
      setError(caught ?? new Error('failed'));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!point || !onRemove || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onRemove(point.id);
      toast.success(t('studio.form.removed'));
      onClose();
    } catch (caught) {
      setError(caught ?? new Error('failed'));
    } finally {
      setBusy(false);
    }
  };

  const formId = 'studio-point-form';
  return (
    <Sheet
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      className="studio-sheet"
      eyebrow={regionName ?? t('studio.form.regionUnknown')}
      title={
        mode === 'edit' && point
          ? t('studio.form.titleEdit', { label: point.label })
          : t('studio.form.titleNew')
      }
      description={t('studio.form.anchorNote')}
      footer={
        confirmRemove && point ? (
          <div className="studio-form__confirm" role="alert">
            <span>{t('studio.form.removeConfirm', { label: point.label })}</span>
            <Button variant="ghost" size="sm" onClick={() => setConfirmRemove(false)}>
              {t('studio.form.cancel')}
            </Button>
            <Button variant="danger" size="sm" loading={busy} onClick={() => void remove()}>
              {t('studio.form.removeConfirmAction')}
            </Button>
          </div>
        ) : (
          <>
            {mode === 'edit' && point && onRemove && (
              <Button
                variant="quiet"
                size="sm"
                className="studio-form__remove"
                onClick={() => setConfirmRemove(true)}
              >
                {t('studio.form.remove')}
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={onClose}>
              {t('studio.form.cancel')}
            </Button>
            <Button type="submit" form={formId} size="sm" variant="nacre" loading={busy}>
              {t('studio.form.save')}
            </Button>
          </>
        )
      }
    >
      <form id={formId} className="studio-form" onSubmit={(e) => void submit(e)} noValidate>
        <Field label={t('studio.form.kind')}>
          <Select<ProductKind>
            value={draft.kind}
            onValueChange={(kind) => {
              const first = mapping.products.find((p) => p.kind === kind);
              set({
                kind,
                productId: first?.id ?? NONE,
                lotId: first?.lots[0]?.id ?? NONE,
                unit: first?.unit ?? DEFAULT_UNIT[kind],
                // The suggestion depends on the product (toxin around the eyes: crow's feet; filler: tear trough).
                ...(draft.treatmentChosen || mode !== 'new' ? {} : suggestion(mapping, regionId, kind)),
              });
            }}
            options={PRODUCT_KIND_ORDER.map((k) => ({
              value: k,
              label: `${PRODUCT_LABEL_PREFIX[k]} · ${kindLabel(t, k)}`,
            }))}
          />
        </Field>
        {treatmentRegions && (
          <div className="studio-form__row">
            <Field
              label={t('face3dPages.point.treatmentRegion')}
              error={attempted && treatmentMissing ? t('face3dPages.point.treatmentRegionRequired') : undefined}
              hint={!draft.treatmentChosen && treatment ? t('face3dPages.point.suggested') : undefined}
              required
            >
              <Select
                value={treatment ? treatment.id : ''}
                onValueChange={(id) => {
                  const next = treatmentRegions.find((r) => r.id === id);
                  set({
                    treatmentId: id,
                    treatmentChosen: true,
                    side: next?.lateralised ? (draft.side === 'midline' ? 'bilateral' : draft.side) : 'midline',
                  });
                }}
                options={treatmentRegions.map((r) => ({ value: r.id, label: r.label }))}
              />
            </Field>
            <Field label={t('face3dPages.point.side')} disabled={!treatment?.lateralised}>
              <Select<PointSide>
                value={treatment?.lateralised ? draft.side : 'midline'}
                onValueChange={(side) => set({ side, treatmentChosen: true })}
                options={SIDES.filter((x) => (treatment?.lateralised ? x !== 'midline' : x === 'midline')).map((x) => ({
                  value: x,
                  label: t(`face3dPages.side.${x}`),
                }))}
              />
            </Field>
          </div>
        )}
        <Field
          label={t('studio.form.product')}
          error={attempted && productMissing ? t('studio.form.productRequired') : undefined}
          hint={products.length === 0 ? t('studio.form.noProducts') : undefined}
          disabled={products.length === 0}
        >
          <Select
            value={product ? product.id : ''}
            onValueChange={(id) => {
              const next = products.find((p) => p.id === id);
              set({ productId: id, lotId: next?.lots[0]?.id ?? NONE, unit: next?.unit ?? draft.unit });
            }}
            options={products.map((p) => ({ value: p.id, label: p.name }))}
          />
        </Field>
        {product && (
          <Field label={t('studio.form.lot')}>
            <Select
              value={draft.lotId}
              onValueChange={(lotId) => set({ lotId })}
              options={[
                { value: NONE, label: t('studio.form.lotNone') },
                ...product.lots.map((l) => ({
                  value: l.id,
                  label: l.code,
                  ...(l.expiresOn
                    ? {
                        description: t('studio.form.lotExpires', {
                          date: dateFmt.format(new Date(l.expiresOn)),
                        }),
                      }
                    : {}),
                })),
              ]}
            />
          </Field>
        )}
        <div className="studio-form__row">
          <Field
            label={t('studio.form.quantity')}
            error={attempted && quantityInvalid ? t('studio.form.quantityInvalid') : undefined}
            required
          >
            <NumberInput
              value={draft.quantity}
              onValueChange={(quantity) => set({ quantity })}
              min={0}
              step={(product?.unit ?? draft.unit) === 'ml' ? 0.05 : 1}
              decimals={(product?.unit ?? draft.unit) === 'ml' ? 2 : 1}
              unit={product?.unit ?? draft.unit}
              inputMode="decimal"
            />
          </Field>
          <Field label={t('studio.form.unit')} disabled={product !== null}>
            <Select<QuantityUnit>
              value={product?.unit ?? draft.unit}
              onValueChange={(unit) => set({ unit })}
              options={UNITS.map((u) => ({ value: u, label: t(`studio.unitName.${u}`) }))}
            />
          </Field>
        </div>
        <div className="studio-form__row">
          <Field label={t('studio.form.depth')}>
            <Select
              value={draft.depthId}
              onValueChange={(depthId) => set({ depthId })}
              options={choose(mapping.depths)}
            />
          </Field>
          <Field label={t('studio.form.depthMm')} hint={t('studio.form.depthMmHint')}>
            <NumberInput
              value={draft.depthMm}
              onValueChange={(depthMm) => set({ depthMm })}
              min={0}
              max={40}
              step={0.5}
              decimals={1}
              unit="mm"
              inputMode="decimal"
            />
          </Field>
        </div>
        <Field label={t('studio.form.technique')}>
          <Select
            value={draft.techniqueId}
            onValueChange={(techniqueId) => set({ techniqueId })}
            options={choose(mapping.techniques)}
          />
        </Field>
        <Field label={t('studio.form.muscle')}>
          <Select
            value={draft.muscleId}
            onValueChange={(muscleId) => set({ muscleId })}
            options={choose(mapping.muscles)}
          />
        </Field>
        <ErrorText error={error} />
      </form>
    </Sheet>
  );
}
