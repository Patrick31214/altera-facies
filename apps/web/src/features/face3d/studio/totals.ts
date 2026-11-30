import type { PlannedPointView, ProductKind, QuantityUnit } from '../model';

/** Totals of the Smart Face Map (screen 2: "Toxina 15 U · Ácido hialurônico 1,2 ml"). Pure. */

export const PRODUCT_KIND_ORDER: readonly ProductKind[] = [
  'toxin',
  'filler',
  'biostimulator',
  'hyaluronidase',
  'other',
];

export interface QuantityTotal {
  readonly kind: ProductKind;
  readonly unit: QuantityUnit;
  readonly value: number;
  readonly points: number;
}

/** Quantities are summed in hundredths so 0,1 + 0,2 gives exactly 0,3. */
const SCALE = 100;

function toUnits(value: number) {
  return Math.round(value * SCALE);
}

/** One total per product family and unit, in the family order of the design system. */
export function quantityTotals(points: readonly PlannedPointView[]): QuantityTotal[] {
  const sums = new Map<string, { kind: ProductKind; unit: QuantityUnit; units: number; points: number }>();
  for (const p of points) {
    const key = `${p.productKind}|${p.quantity.unit}`;
    const entry = sums.get(key) ?? { kind: p.productKind, unit: p.quantity.unit, units: 0, points: 0 };
    entry.units += toUnits(p.quantity.value);
    entry.points += 1;
    sums.set(key, entry);
  }
  return [...sums.values()]
    .sort(
      (a, b) =>
        PRODUCT_KIND_ORDER.indexOf(a.kind) - PRODUCT_KIND_ORDER.indexOf(b.kind) ||
        a.unit.localeCompare(b.unit),
    )
    .map((e) => ({ kind: e.kind, unit: e.unit, value: e.units / SCALE, points: e.points }));
}

export interface ProductLine {
  readonly key: string;
  readonly kind: ProductKind;
  readonly productName: string | null;
  readonly unit: QuantityUnit;
  readonly value: number;
  readonly lots: readonly string[];
  readonly pointIds: readonly string[];
}

/** The "Produtos" tab: one line per product (and unit), with its lots and points. */
export function productLines(points: readonly PlannedPointView[]): ProductLine[] {
  const lines = new Map<
    string,
    {
      kind: ProductKind;
      productName: string | null;
      unit: QuantityUnit;
      units: number;
      lots: Set<string>;
      pointIds: string[];
    }
  >();
  for (const p of points) {
    const key = `${p.productKind}|${p.productName ?? ''}|${p.quantity.unit}`;
    const line = lines.get(key) ?? {
      kind: p.productKind,
      productName: p.productName,
      unit: p.quantity.unit,
      units: 0,
      lots: new Set<string>(),
      pointIds: [],
    };
    line.units += toUnits(p.quantity.value);
    if (p.lotCode) line.lots.add(p.lotCode);
    line.pointIds.push(p.id);
    lines.set(key, line);
  }
  return [...lines.entries()]
    .sort(
      ([, a], [, b]) =>
        PRODUCT_KIND_ORDER.indexOf(a.kind) - PRODUCT_KIND_ORDER.indexOf(b.kind) ||
        (a.productName ?? '').localeCompare(b.productName ?? ''),
    )
    .map(([key, l]) => ({
      key,
      kind: l.kind,
      productName: l.productName,
      unit: l.unit,
      value: l.units / SCALE,
      lots: [...l.lots].sort(),
      pointIds: l.pointIds,
    }));
}

/** Formats a quantity number for the locale (0,4 in pt-BR; up to 2 decimals, no trailing zeros). */
export function formatQuantityNumber(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value);
}

/** Points ordered as the map lists them: by family, then label number ("T2" before "T10"). */
export function sortPoints(points: readonly PlannedPointView[]): PlannedPointView[] {
  const num = (label: string) => Number.parseInt(label.replace(/^\D+/, ''), 10);
  return [...points].sort(
    (a, b) =>
      PRODUCT_KIND_ORDER.indexOf(a.productKind) - PRODUCT_KIND_ORDER.indexOf(b.productKind) ||
      (num(a.label) || 0) - (num(b.label) || 0) ||
      a.label.localeCompare(b.label),
  );
}
