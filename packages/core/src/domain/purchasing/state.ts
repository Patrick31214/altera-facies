import { and, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import {
  products,
  stockLocations,
  stockLots,
  stockReorderRules,
  supplierProducts,
  suppliers,
  type Tx,
} from '@af/db';
import { clinicTimeZone, localDate } from '../clinical/stock';
import {
  daysBetween,
  dailyUse,
  hyaluronidaseStatus,
  r3,
  suggest,
  type HyaluronidaseStatus,
  type ProjectedLot,
  type SuggestionResult,
} from './engine';
import { loadSettings, type StockSettingsValue } from './shared';

/**
 * A unit's stock as the purchasing engine sees it: every active product of the organization with
 * its lots in stock (FEFO), quantities per location, the unit's rules (or the product defaults),
 * consumption over the forecast window, what is on order, the best supplier and the suggestion
 * figures. One read per table; used by the overview, the suggestions, the watch job and the briefing.
 */
type ProductRow = typeof products.$inferSelect;
type LotRow = typeof stockLots.$inferSelect;
type RuleRow = typeof stockReorderRules.$inferSelect;

export interface LotView extends ProjectedLot {
  readonly productId: string;
  readonly locationId: string | null;
  readonly packagesSealed: number;
  readonly expired: boolean;
  readonly daysToExpiry: number;
}

export interface SupplierChoice {
  readonly supplierId: string;
  readonly name: string;
  readonly leadTimeDays: number;
  readonly unitPriceCents: number | null;
  readonly currency: string | null;
}

export interface ProductState {
  readonly product: ProductRow;
  readonly perPackage: number;
  readonly lots: LotView[];
  readonly usable: number;
  readonly expiredQuantity: number;
  readonly byLocation: {
    locationId: string | null;
    usable: number;
    expired: number;
    minPackages: number | null;
    belowMinimum: boolean;
  }[];
  readonly minPackages: number;
  readonly reorderPointPackages: number;
  readonly targetPackages: number | null;
  readonly hasUnitRule: boolean;
  readonly consumed: number;
  readonly dailyUse: number;
  readonly incomingPackages: number;
  readonly supplier: SupplierChoice | null;
  readonly leadTimeDays: number;
  readonly hyaluronidaseGuard: boolean;
  readonly suggestion: SuggestionResult;
  readonly status: 'ok' | 'reorder' | 'below_minimum' | 'out' | 'idle';
  readonly nextExpiry: string | null;
}

export interface ClinicStock {
  readonly clinicId: string;
  readonly orgId: string;
  readonly timeZone: string;
  readonly today: string;
  readonly settings: StockSettingsValue & { id: string | null };
  readonly stocksHyaluronicAcid: boolean;
  readonly products: ProductState[];
  readonly locations: Map<string, string>;
  readonly hyaluronidase: HyaluronidaseStatus;
}

const num = (v: string | number) => Number(v);

/** Consumption (applications net of their reversals) per product since `since`, and the first movement in that window. */
async function consumption(
  tx: Tx,
  clinicId: string,
  since: Date,
): Promise<Map<string, { consumed: number; first: Date }>> {
  const r = await tx.execute<{ product_id: string; consumed: string; first_at: Date | string }>(sql`
    select m.product_id,
           coalesce(sum(case when m.kind = 'application' then -m.quantity
                             when m.kind = 'reversal' and r.kind = 'application' then -m.quantity
                             else 0 end), 0) as consumed,
           min(m.occurred_at) as first_at
    from stock_movements m
    left join stock_movements r on r.id = m.reverses_id
    where m.clinic_id = ${clinicId} and m.occurred_at >= ${since.toISOString()}::timestamptz
    group by m.product_id`);
  return new Map(
    r.rows.map((x) => [
      x.product_id,
      { consumed: Math.max(0, num(x.consumed)), first: new Date(x.first_at) },
    ]),
  );
}

/** Packages on order (sent or partially received, not yet received) per product. */
async function onOrder(tx: Tx, clinicId: string): Promise<Map<string, number>> {
  const r = await tx.execute<{ product_id: string; packages: string }>(sql`
    select l.product_id, sum(greatest(l.packages_ordered - l.packages_received, 0)) as packages
    from purchase_order_lines l
    join purchase_orders o on o.id = l.order_id
    where o.clinic_id = ${clinicId} and o.status in ('sent', 'partially_received') and o.deleted_at is null and l.deleted_at is null
    group by l.product_id`);
  return new Map(r.rows.map((x) => [x.product_id, Number(x.packages)]));
}

/**
 * The supplier a product is bought from: the unit rule's supplier, the product's preferred supplier,
 * the supplier marked preferred for it, then the one with the lowest last price (active suppliers only).
 */
type Choice = SupplierChoice & { readonly preferred: boolean };

async function supplierChoices(tx: Tx, orgId: string, productIds: string[]): Promise<Map<string, Choice[]>> {
  const out = new Map<string, Choice[]>();
  if (productIds.length === 0) return out;
  const rows = await tx
    .select({ sp: supplierProducts, s: suppliers })
    .from(supplierProducts)
    .innerJoin(suppliers, eq(suppliers.id, supplierProducts.supplierId))
    .where(
      and(
        eq(supplierProducts.organizationId, orgId),
        inArray(supplierProducts.productId, productIds),
        isNull(supplierProducts.deletedAt),
        isNull(suppliers.deletedAt),
        eq(suppliers.active, true),
      ),
    );
  for (const { sp, s } of rows) {
    const list = out.get(sp.productId) ?? [];
    list.push({
      supplierId: s.id,
      name: s.name,
      leadTimeDays: sp.leadTimeDays ?? s.leadTimeDays,
      unitPriceCents: sp.lastPriceCents,
      currency: sp.currency ?? s.currency,
      preferred: sp.preferred,
    });
    out.set(sp.productId, list);
  }
  return out;
}

function pickSupplier(list: Choice[] | undefined, ...preferredIds: (string | null)[]): SupplierChoice | null {
  if (!list || list.length === 0) return null;
  for (const id of preferredIds) {
    const hit = id ? list.find((s) => s.supplierId === id) : undefined;
    if (hit) return hit;
  }
  const marked = list.find((s) => s.preferred);
  if (marked) return marked;
  return [...list].sort(
    (a, b) =>
      (a.unitPriceCents ?? Number.MAX_SAFE_INTEGER) - (b.unitPriceCents ?? Number.MAX_SAFE_INTEGER) ||
      a.name.localeCompare(b.name),
  )[0]!;
}

/** Loads and computes the unit's stock (see the module comment). `productIds` narrows it (suggestions, one product). */
export async function loadClinicStock(
  tx: Tx,
  orgId: string,
  clinicId: string,
  now: Date,
  opts: { productIds?: string[] } = {},
): Promise<ClinicStock> {
  const timeZone = await clinicTimeZone(tx, clinicId);
  const today = localDate(now, timeZone);
  const settings = await loadSettings(tx, clinicId);
  const productRows = await tx
    .select()
    .from(products)
    .where(
      and(
        eq(products.organizationId, orgId),
        isNull(products.deletedAt),
        eq(products.active, true),
        opts.productIds ? inArray(products.id, opts.productIds) : undefined,
      ),
    );
  const lotRows: LotRow[] = await tx
    .select()
    .from(stockLots)
    .where(
      and(
        eq(stockLots.clinicId, clinicId),
        isNull(stockLots.deletedAt),
        eq(stockLots.status, 'active'),
        gt(stockLots.quantityRemaining, '0'),
        opts.productIds ? inArray(stockLots.productId, opts.productIds) : undefined,
      ),
    );
  const ruleRows: RuleRow[] = await tx
    .select()
    .from(stockReorderRules)
    .where(and(eq(stockReorderRules.clinicId, clinicId), isNull(stockReorderRules.deletedAt)));
  const locRows = await tx
    .select({ id: stockLocations.id, name: stockLocations.name })
    .from(stockLocations)
    .where(eq(stockLocations.clinicId, clinicId));
  const since = new Date(now.getTime() - settings.forecastWindowDays * 86_400_000);
  const used = await consumption(tx, clinicId, since);
  const incoming = await onOrder(tx, clinicId);
  const choices = await supplierChoices(
    tx,
    orgId,
    productRows.map((p) => p.id),
  );

  // Hyaluronic-acid products usable in the unit (the hyaluronidase rule applies there).
  const byProduct = new Map<string, LotView[]>();
  for (const l of lotRows) {
    const daysToExpiry = daysBetween(today, l.expiresOn);
    const list = byProduct.get(l.productId) ?? [];
    list.push({
      id: l.id,
      code: l.code,
      expiresOn: l.expiresOn,
      quantity: r3(num(l.quantityRemaining)),
      productId: l.productId,
      locationId: l.locationId,
      packagesSealed: l.packagesSealed,
      expired: daysToExpiry < 0,
      daysToExpiry,
    });
    byProduct.set(l.productId, list);
  }
  const ha = await tx.execute<{ yes: boolean }>(sql`
    select exists (
      select 1 from stock_lots l join products p on p.id = l.product_id
      where l.clinic_id = ${clinicId} and l.deleted_at is null and l.status = 'active' and l.quantity_remaining > 0
        and l.expires_on >= ${today}::date and (p.kind = 'filler' or 'hyaluronic_acid' = any (p.substances))
    ) as yes`);
  const stocksHyaluronicAcid = ha.rows[0]?.yes === true;

  const states: ProductState[] = productRows.map((product) => {
    const perPackage = num(product.quantityPerPackage);
    const lots = (byProduct.get(product.id) ?? []).sort((a, b) =>
      a.expiresOn < b.expiresOn ? -1 : a.expiresOn > b.expiresOn ? 1 : a.id < b.id ? -1 : 1,
    );
    const usableLots = lots.filter((l) => !l.expired);
    const usable = r3(usableLots.reduce((s, l) => s + l.quantity, 0));
    const expiredQuantity = r3(lots.filter((l) => l.expired).reduce((s, l) => s + l.quantity, 0));
    const rules = ruleRows.filter((r) => r.productId === product.id);
    const unitRule = rules.find((r) => r.locationId === null) ?? null;
    const locationRules = rules.filter((r) => r.locationId !== null);
    const minPackages = unitRule
      ? unitRule.minPackages
      : Math.max(
          product.minStockPackages,
          locationRules.reduce((s, r) => s + r.minPackages, 0),
        );
    const reorderPointPackages = unitRule
      ? unitRule.reorderPointPackages
      : Math.max(product.reorderPackages, minPackages);
    const targetPackages = unitRule?.targetPackages ?? null;
    const c = used.get(product.id);
    const historyDays = c ? Math.max(1, daysBetween(localDate(c.first, timeZone), today) + 1) : 0;
    const rate = dailyUse(c?.consumed ?? 0, settings.forecastWindowDays, historyDays);
    const supplier = pickSupplier(
      choices.get(product.id),
      unitRule?.preferredSupplierId ?? null,
      product.preferredSupplierId,
    );
    const leadTimeDays = supplier?.leadTimeDays ?? settings.defaultLeadTimeDays;
    const hyaluronidaseGuard = product.kind === 'hyaluronidase' && stocksHyaluronicAcid;
    const incomingPackages = incoming.get(product.id) ?? 0;
    const suggestion = suggest({
      perPackage,
      lots: usableLots,
      incomingPackages,
      dailyUse: rate,
      leadTimeDays,
      safetyDays: settings.safetyDays,
      reviewDays: settings.reviewDays,
      minPackages,
      reorderPointPackages,
      targetPackages,
      hyaluronidaseGuard,
      today,
    });
    const locIds = new Set<string | null>([
      ...lots.map((l) => l.locationId),
      ...locationRules.map((r) => r.locationId),
    ]);
    const byLocation = [...locIds].map((locationId) => {
      const here = lots.filter((l) => l.locationId === locationId);
      const u = r3(here.filter((l) => !l.expired).reduce((s, l) => s + l.quantity, 0));
      const rule = locationId ? locationRules.find((r) => r.locationId === locationId) : undefined;
      return {
        locationId,
        usable: u,
        expired: r3(here.filter((l) => l.expired).reduce((s, l) => s + l.quantity, 0)),
        minPackages: rule ? rule.minPackages : null,
        belowMinimum: !!rule && rule.minPackages > 0 && u + 1e-9 < rule.minPackages * perPackage,
      };
    });
    // Below the minimum now (whatever is on order): the unit's minimum, or one package of hyaluronidase where it is mandatory.
    const below =
      (minPackages > 0 && usable + 1e-9 < minPackages * perPackage) ||
      (hyaluronidaseGuard && usable + 1e-9 < Math.max(1, minPackages) * perPackage);
    const relevant = minPackages > 0 || reorderPointPackages > 0 || rate > 0 || hyaluronidaseGuard;
    const status: ProductState['status'] =
      usable <= 0 && relevant
        ? 'out'
        : below
          ? 'below_minimum'
          : suggestion.packages > 0
            ? 'reorder'
            : usable <= 0 && lots.length === 0 && !relevant
              ? 'idle'
              : 'ok';
    return {
      product,
      perPackage,
      lots,
      usable,
      expiredQuantity,
      byLocation,
      minPackages,
      reorderPointPackages,
      targetPackages,
      hasUnitRule: !!unitRule,
      consumed: r3(c?.consumed ?? 0),
      dailyUse: r3(rate),
      incomingPackages,
      supplier,
      leadTimeDays,
      hyaluronidaseGuard,
      suggestion,
      status,
      nextExpiry: usableLots[0]?.expiresOn ?? null,
    };
  });

  const hyal = states.filter((s) => s.product.kind === 'hyaluronidase');
  return {
    clinicId,
    orgId,
    timeZone,
    today,
    settings,
    stocksHyaluronicAcid,
    products: states,
    locations: new Map(locRows.map((l) => [l.id, l.name])),
    hyaluronidase: hyaluronidaseStatus(
      hyal.map((s) => ({
        productId: s.product.id,
        name: s.product.name,
        perPackage: s.perPackage,
        usable: s.usable,
        minPackages: s.minPackages,
      })),
      stocksHyaluronicAcid,
    ),
  };
}
