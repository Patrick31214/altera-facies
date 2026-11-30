import type { MessageKey, TFunction } from '@/i18n';
import { MUSCLE_GROUPS } from '@/features/ar-mirror/muscles';
import type { StudioChoice, StudioProductChoice, StudioTreatmentRegion } from '../studio/types';
import type { ApiLot, ApiProduct } from './apiTypes';
import { studioKind } from './studioData';
import { TREATMENT_REGIONS } from './treatmentRegions';

/** Choices of the point form and the record review, from the clinic's catalogue and the message catalogs. */

export const DEPTHS = ['intradermal', 'subdermal', 'subcutaneous', 'intramuscular', 'supraperiosteal', 'submucosal'] as const;
export const TECHNIQUES = ['bolus', 'retrograde', 'fanning', 'microdroplets', 'cannula', 'linear', 'serial_puncture'] as const;

export function depthChoices(t: TFunction): StudioChoice[] {
  // The record keeps the text the professional saw (free text on the clinical record, as on the iPhone app).
  return DEPTHS.map((d) => {
    const label = t(`face3dPages.depth.${d}` as MessageKey);
    return { id: label, label };
  });
}

export function techniqueChoices(t: TFunction): StudioChoice[] {
  return TECHNIQUES.map((d) => {
    const label = t(`face3dPages.technique.${d}` as MessageKey);
    return { id: label, label };
  });
}

/** Muscle groups of the AR mirror catalogue (same ids as the iPhone app). */
export function muscleChoices(t: TFunction): StudioChoice[] {
  return MUSCLE_GROUPS.map((g) => ({ id: g, label: t(`arMirror.muscle.${g}` as MessageKey) }));
}

export function treatmentRegionLabel(t: TFunction, id: string): string {
  return TREATMENT_REGIONS.some((r) => r.id === id) ? t(`face3dPages.region.${id}` as MessageKey) : id;
}

export function treatmentRegionChoices(t: TFunction): StudioTreatmentRegion[] {
  return TREATMENT_REGIONS.map((r) => ({ id: r.id, label: t(`face3dPages.region.${r.id}` as MessageKey), lateralised: r.lateralised }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** Products the Studio can plan with (its five families), each with the unit's lots in stock. */
export function productChoices(products: readonly ApiProduct[], lots: readonly ApiLot[]): StudioProductChoice[] {
  return products
    .filter((p) => studioKind(p.kind) === p.kind)
    .map((p) => ({
      id: p.id,
      kind: studioKind(p.kind),
      name: p.name,
      unit: p.stockUnit,
      lots: lots
        .filter((l) => l.productId === p.id)
        .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt))
        .map((l) => ({ id: l.id, code: l.code, expiresOn: l.expiresAt.slice(0, 10) })),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
