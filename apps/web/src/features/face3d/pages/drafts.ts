import type { PointSide } from '../model';
import type { ApiLot, ApiProduct, ApiRecordDraft } from './apiTypes';

/** Pure state of the review overlays: the record draft (Smart Face Map → record) and the Beauty Plan draft. */

/** Products that always need a lot on the clinical record (Build 2's records: traceability). */
export const LOT_REQUIRED = new Set(['toxin', 'filler', 'biostimulator', 'skinbooster', 'hyaluronidase']);

export interface AppDraft {
  readonly id: string;
  readonly productKind: string;
  productId: string;
  lotId: string;
  quantity: number | null;
  unit: 'U' | 'ml' | 'vial';
  regionId: string;
  side: PointSide;
  depth: string;
  technique: string;
}

export interface DraftAlert {
  readonly id: string;
  readonly description: string;
  readonly severity: string;
}

/** The draft's applications, with product and lot resolved from the clinic's catalogue where they match. */
export function initialApplications(draft: ApiRecordDraft, products: readonly ApiProduct[], lots: readonly ApiLot[]): AppDraft[] {
  return draft.applications.map((a) => {
    const product =
      products.find((p) => p.id === a.lot?.productId) ??
      products.find((p) => p.kind === a.productKind && a.productName !== null && p.name === a.productName) ??
      null;
    const lot = lots.find((l) => l.code === a.lot?.code && (!product || l.productId === product.id)) ?? null;
    return {
      id: a.id,
      productKind: a.productKind,
      productId: product?.id ?? lot?.productId ?? '',
      lotId: lot?.id ?? '',
      quantity: a.quantity.value,
      unit: a.quantity.unit,
      regionId: a.region.id,
      side: a.region.side,
      depth: a.depth ?? '',
      technique: a.technique ?? '',
    };
  });
}

/** Problems that keep an application from being recorded (the server checks again). */
export function applicationProblems(a: AppDraft): ('product' | 'lot' | 'quantity' | 'region')[] {
  const out: ('product' | 'lot' | 'quantity' | 'region')[] = [];
  if (!a.productId) out.push('product');
  if (LOT_REQUIRED.has(a.productKind) && !a.lotId) out.push('lot');
  if (a.quantity === null || !(a.quantity > 0)) out.push('quantity');
  if (!a.regionId) out.push('region');
  return out;
}

export interface PlanItemDraft {
  readonly key: string;
  title: string;
  quantity: number | null;
  readonly unit: 'U' | 'ml';
  readonly productKind: 'toxin' | 'filler' | 'biostimulator';
  readonly regionIds: readonly string[];
  sessions: number | null;
  priceCents: number | null;
}

/** The plan's total (items' prices), in cents. */
export function planTotal(items: readonly Pick<PlanItemDraft, 'priceCents'>[]): number {
  return items.reduce((n, i) => n + (i.priceCents ?? 0), 0);
}
