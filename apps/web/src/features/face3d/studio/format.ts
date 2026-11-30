import type { MessageKey, TFunction } from '@/i18n';
import {
  FACE_REGIONS,
  type LayerId,
  type PlannedPointView,
  type ProductKind,
  type QuantityUnit,
} from '../model';
import { formatQuantityNumber } from './totals';

/** Text helpers of the Studio (labels from the message catalogs). Pure. */

export function quantityText(t: TFunction, value: number, unit: QuantityUnit, locale: string): string {
  const v = formatQuantityNumber(value, locale);
  if (unit === 'vial') return t(value === 1 ? 'studio.unit.vialOne' : 'studio.unit.vialMany', { value: v });
  return t(unit === 'U' ? 'studio.unit.U' : 'studio.unit.ml', { value: v });
}

export function layerLabel(t: TFunction, id: LayerId): string {
  return t(`studio.layer.${id}` as MessageKey);
}

export function kindLabel(t: TFunction, kind: ProductKind): string {
  return t(`studio.kind.${kind}` as MessageKey);
}

export function kindShort(t: TFunction, kind: ProductKind): string {
  return t(`studio.kindShort.${kind}` as MessageKey);
}

/** Region label: the catalog for the engine's standard regions, else the region map's own label, else the id. */
export function regionLabel(
  t: TFunction,
  regionId: string | null | undefined,
  fallback?: (id: string) => string | null,
): string | null {
  if (!regionId) return null;
  if ((FACE_REGIONS as readonly string[]).includes(regionId))
    return t(`studio.region.${regionId}` as MessageKey);
  return fallback?.(regionId) ?? regionId;
}

/** "Glabela · Toxina A" */
export function pointTitle(point: PlannedPointView, region: string | null, t: TFunction): string {
  const product = point.productName ?? kindLabel(t, point.productKind);
  return region ? `${region} · ${product}` : product;
}

/** "4 U · intramuscular · prócero · lote AH-23F9" */
export function pointDetail(
  point: PlannedPointView,
  t: TFunction,
  locale: string,
  muscleLabel: (id: string) => string | null,
): string {
  const parts = [quantityText(t, point.quantity.value, point.quantity.unit, locale)];
  if (point.depth) parts.push(point.depth);
  if (point.targetMuscleId) {
    const muscle = muscleLabel(point.targetMuscleId);
    if (muscle) parts.push(muscle);
  }
  if (point.lotCode) parts.push(t('studio.point.lot', { lot: point.lotCode }));
  return parts.join(' · ');
}

/** "a, b e c" in the locale's list style. */
export function listSentence(items: readonly string[], locale: string): string {
  return new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(items);
}

/** Signed millimetre or millilitre value ("+0,38", "−0,2"), with a true minus sign. */
export function signedNumber(value: number, locale: string, digits = 2): string {
  const rounded = Number(value.toFixed(digits));
  const text = new Intl.NumberFormat(locale, {
    maximumFractionDigits: digits,
    minimumFractionDigits: digits,
  }).format(Math.abs(rounded));
  if (rounded > 0) return `+${text}`;
  if (rounded < 0) return `−${text}`;
  return text;
}
