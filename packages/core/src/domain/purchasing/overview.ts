import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { products, stockAlerts, stockLots } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { zProductKind } from '../clinical/catalog';
import { clinicOf, orgOf } from '../clinical/shared';
import { S, zId, zIso, iso } from '../shared';
import { addDays, daysBetween, expiryBucket, HORIZON_DAYS, pickFefo, projectFefo, r3 } from './engine';
import { HREF, TAGS, zMoneyOut } from './shared';
import { loadClinicStock, type ClinicStock, type ProductState } from './state';

/**
 * The stock overview of a unit (by product and by lot, quantities per location, expiry badges, the
 * hyaluronidase status card), the consumption history and forecast of one product, and the FEFO lot
 * picker (lot pickers default to the usable lot that expires first).
 */
const unit = {
  auth: 'session' as const,
  tenant: 'clinic' as const,
  tags: TAGS,
  permission: 'stock.lot.read',
  audit: 'none' as const,
  ai: 'read' as const,
};

const zStatus = z.enum(['ok', 'reorder', 'below_minimum', 'out', 'idle']);
const zFefoLot = z.object({ id: zId(), code: z.string(), expiresOn: z.string() });

export const zProductOverview = z.object({
  id: zId(),
  name: z.string(),
  kind: zProductKind(),
  stockUnit: z.string(),
  quantityPerPackage: z.number(),
  usable: z.number(),
  usablePackages: z.number(),
  expired: z.number(),
  sealedPackages: z.number().int(),
  lotCount: z.number().int(),
  byLocation: z.array(
    z.object({
      locationId: zId().nullable(),
      locationName: z.string().nullable(),
      usable: z.number(),
      expired: z.number(),
      minPackages: z.number().int().nullable(),
      belowMinimum: z.boolean(),
    }),
  ),
  minPackages: z.number().int(),
  reorderPointPackages: z.number().int(),
  targetPackages: z.number().int().nullable(),
  hasUnitRule: z.boolean(),
  dailyUse: z.number(),
  daysLeft: z.number().nullable(),
  /** True when the days left reach the projection horizon (show "365+"). */
  daysLeftCapped: z.boolean(),
  waste: z.number(),
  incomingPackages: z.number().int(),
  nextExpiry: z.string().nullable(),
  expiring: z.object({ d30: z.number().int(), d60: z.number().int(), d90: z.number().int() }),
  status: zStatus,
  suggestedPackages: z.number().int(),
  supplier: z
    .object({ id: zId(), name: z.string(), leadTimeDays: z.number().int(), lastPrice: zMoneyOut.nullable() })
    .nullable(),
  useFirst: zFefoLot.nullable(),
  hyaluronidaseGuard: z.boolean(),
});

export const zHyaluronidaseCard = z.object({
  state: z.enum(['ok', 'low', 'missing', 'not_required']),
  required: z.boolean(),
  products: z.array(
    z.object({
      productId: zId(),
      name: z.string(),
      usablePackages: z.number(),
      minPackages: z.number().int(),
      ok: z.boolean(),
      nextExpiry: z.string().nullable(),
    }),
  ),
  guardian: z.object({ id: zId(), name: z.string() }).nullable(),
  alert: z
    .object({
      id: zId(),
      status: z.enum(['open', 'acknowledged', 'resolved']),
      escalationLevel: z.number().int(),
      openedAt: zIso(),
      acknowledgedByName: z.string().nullable(),
    })
    .nullable(),
  href: z.string(),
});

function productOverview(s: ProductState, today: string, locations: Map<string, string>) {
  const usableLots = s.lots.filter((l) => !l.expired);
  const bucket = (d: number) =>
    usableLots.filter((l) => expiryBucket(l.daysToExpiry, [30, 60, 90]) === d).length;
  const first = pickFefo(usableLots, today);
  return {
    id: s.product.id,
    name: s.product.name,
    kind: s.product.kind,
    stockUnit: s.product.stockUnit,
    quantityPerPackage: s.perPackage,
    usable: s.usable,
    usablePackages: r3(s.usable / s.perPackage),
    expired: s.expiredQuantity,
    sealedPackages: s.lots.reduce((n, l) => n + l.packagesSealed, 0),
    lotCount: s.lots.length,
    byLocation: s.byLocation.map((b) => ({
      ...b,
      locationName: b.locationId ? (locations.get(b.locationId) ?? null) : null,
    })),
    minPackages: s.minPackages,
    reorderPointPackages: s.reorderPointPackages,
    targetPackages: s.targetPackages,
    hasUnitRule: s.hasUnitRule,
    dailyUse: s.dailyUse,
    daysLeft: s.suggestion.daysLeft,
    daysLeftCapped: s.suggestion.daysLeft !== null && s.suggestion.daysLeft >= HORIZON_DAYS,
    waste: s.suggestion.waste,
    incomingPackages: s.incomingPackages,
    nextExpiry: s.nextExpiry,
    expiring: { d30: bucket(30), d60: bucket(60), d90: bucket(90) },
    status: s.status,
    suggestedPackages: s.suggestion.packages,
    supplier: s.supplier
      ? {
          id: s.supplier.supplierId,
          name: s.supplier.name,
          leadTimeDays: s.supplier.leadTimeDays,
          lastPrice:
            s.supplier.unitPriceCents !== null && s.supplier.currency
              ? { amountCents: s.supplier.unitPriceCents, currency: s.supplier.currency }
              : null,
        }
      : null,
    useFirst: first ? { id: first.id, code: first.code, expiresOn: first.expiresOn } : null,
    hyaluronidaseGuard: s.hyaluronidaseGuard,
  };
}

const FILTERS = ['all', 'attention', 'below_minimum', 'reorder', 'expiring', 'expired', 'out'] as const;

export const stockOverview = defineAction({
  ...unit,
  id: 'stock.overview',
  method: 'GET',
  path: '/stock/overview',
  summary: S(
    'Estoque da unidade: produtos, locais, validade e hialuronidase',
    'Unit stock: products, locations, expiry and hyaluronidase',
    'Stock de la unidad: productos, ubicaciones, vencimiento e hialuronidasa',
  ),
  input: z.object({
    kind: zProductKind().optional(),
    filter: z.enum(FILTERS).optional(),
    q: z.string().trim().max(160).optional(),
    locationId: zId().optional(),
  }),
  output: z.object({
    today: z.string(),
    timeZone: z.string(),
    hyaluronidase: zHyaluronidaseCard,
    counts: z.object({
      products: z.number().int(),
      belowMinimum: z.number().int(),
      reorder: z.number().int(),
      out: z.number().int(),
      expiredLots: z.number().int(),
      expiring30: z.number().int(),
      expiring60: z.number().int(),
      expiring90: z.number().int(),
      openAlerts: z.number().int(),
      openOrders: z.number().int(),
    }),
    locations: z.array(z.object({ id: zId(), name: z.string() })),
    items: z.array(zProductOverview),
  }),
  handler: async (ctx, input) => {
    const clinicId = clinicOf(ctx);
    const stock = await loadClinicStock(ctx.tx, orgOf(ctx), clinicId, ctx.services.now());
    const all = stock.products.map((s) => productOverview(s, stock.today, stock.locations));
    const q = input.q?.toLowerCase();
    const items = all.filter((p) => {
      if (input.kind && p.kind !== input.kind) return false;
      if (q && !p.name.toLowerCase().includes(q)) return false;
      if (input.locationId && !p.byLocation.some((b) => b.locationId === input.locationId)) return false;
      switch (input.filter ?? 'all') {
        case 'attention':
          return (
            p.status === 'below_minimum' ||
            p.status === 'out' ||
            p.status === 'reorder' ||
            p.expired > 0 ||
            p.expiring.d30 > 0 ||
            p.byLocation.some((b) => b.belowMinimum)
          );
        case 'below_minimum':
          return (
            p.status === 'below_minimum' || p.status === 'out' || p.byLocation.some((b) => b.belowMinimum)
          );
        case 'reorder':
          return p.suggestedPackages > 0;
        case 'expiring':
          return p.expiring.d30 + p.expiring.d60 + p.expiring.d90 > 0;
        case 'expired':
          return p.expired > 0;
        case 'out':
          return p.status === 'out';
        default:
          return true;
      }
    });
    const lotDays = stock.products.flatMap((s) => s.lots.map((l) => l.daysToExpiry));
    const [alerts] = await ctx.tx
      .select({ n: sql<number>`count(*)::int` })
      .from(stockAlerts)
      .where(
        and(
          eq(stockAlerts.clinicId, clinicId),
          eq(stockAlerts.status, 'open'),
          isNull(stockAlerts.deletedAt),
        ),
      );
    const orders = await ctx.tx.execute<{ n: number }>(
      sql`select count(*)::int as n from purchase_orders where clinic_id = ${clinicId} and status in ('draft', 'sent', 'partially_received') and deleted_at is null`,
    );
    return {
      today: stock.today,
      timeZone: stock.timeZone,
      hyaluronidase: await hyaluronidaseCard(ctx, stock),
      counts: {
        products: all.length,
        belowMinimum: all.filter((p) => p.status === 'below_minimum' || p.status === 'out').length,
        reorder: all.filter((p) => p.suggestedPackages > 0).length,
        out: all.filter((p) => p.status === 'out').length,
        expiredLots: lotDays.filter((d) => d < 0).length,
        expiring30: lotDays.filter((d) => d >= 0 && d <= 30).length,
        expiring60: lotDays.filter((d) => d > 30 && d <= 60).length,
        expiring90: lotDays.filter((d) => d > 60 && d <= 90).length,
        openAlerts: alerts?.n ?? 0,
        openOrders: Number(orders.rows[0]?.n ?? 0),
      },
      locations: [...stock.locations.entries()]
        .map(([id, name]) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      items: items.sort((a, b) => rank(a.status) - rank(b.status) || a.name.localeCompare(b.name)),
    };
  },
});

const rank = (s: z.infer<typeof zStatus>) => ({ out: 0, below_minimum: 1, reorder: 2, ok: 3, idle: 4 })[s];

async function hyaluronidaseCard(
  ctx: ActionContext,
  stock: ClinicStock,
): Promise<z.infer<typeof zHyaluronidaseCard>> {
  const [alert] = await ctx.tx
    .select()
    .from(stockAlerts)
    .where(
      and(
        eq(stockAlerts.clinicId, stock.clinicId),
        eq(stockAlerts.kind, 'hyaluronidase_low'),
        sql`${stockAlerts.status} <> 'resolved'`,
        isNull(stockAlerts.deletedAt),
      ),
    )
    .limit(1);
  const names = await ctx.tx.execute<{ id: string; display_name: string }>(
    sql`select id, display_name from users where id in (${sql.join(
      [stock.settings.hyaluronidaseGuardianId, alert?.acknowledgedBy]
        .filter((x): x is string => !!x)
        .map((x) => sql`${x}::uuid`)
        .concat([sql`null::uuid`]),
      sql`, `,
    )})`,
  );
  const nameOf = (id: string | null | undefined) =>
    id ? (names.rows.find((r) => r.id === id)?.display_name ?? null) : null;
  const guardianName = nameOf(stock.settings.hyaluronidaseGuardianId);
  return {
    state: stock.hyaluronidase.state,
    required: stock.hyaluronidase.required,
    products: stock.hyaluronidase.products.map((p) => ({
      ...p,
      nextExpiry: stock.products.find((s) => s.product.id === p.productId)?.nextExpiry ?? null,
    })),
    guardian:
      stock.settings.hyaluronidaseGuardianId && guardianName
        ? { id: stock.settings.hyaluronidaseGuardianId, name: guardianName }
        : null,
    alert: alert
      ? {
          id: alert.id,
          status: alert.status,
          escalationLevel: alert.escalationLevel,
          openedAt: iso(alert.openedAt),
          acknowledgedByName: nameOf(alert.acknowledgedBy),
        }
      : null,
    href: HREF.hyaluronidase,
  };
}

export const hyaluronidaseState = defineAction({
  ...unit,
  id: 'stock.hyaluronidase.status',
  method: 'GET',
  path: '/stock/hyaluronidase',
  summary: S(
    'Hialuronidase da unidade: estoque, mínimo e alerta',
    'The unit’s hyaluronidase: stock, minimum and alert',
    'Hialuronidasa de la unidad: stock, mínimo y alerta',
  ),
  input: z.object({}),
  output: zHyaluronidaseCard,
  handler: async (ctx) => {
    const stock = await loadClinicStock(ctx.tx, orgOf(ctx), clinicOf(ctx), ctx.services.now());
    return hyaluronidaseCard(ctx, stock);
  },
});

export const productForecast = defineAction({
  ...unit,
  id: 'stock.products.forecast',
  method: 'GET',
  path: '/stock/products/{productId}/forecast',
  summary: S(
    'Consumo e previsão de estoque de um produto',
    'Consumption and stock forecast of a product',
    'Consumo y previsión de stock de un producto',
  ),
  input: z.object({ productId: zId(), days: z.coerce.number().int().min(7).max(365).optional() }),
  output: z.object({
    product: zProductOverview,
    windowDays: z.number().int(),
    consumed: z.number(),
    series: z.array(z.object({ date: z.string(), used: z.number(), discarded: z.number() })),
    projection: z.array(
      z.object({
        id: zId(),
        code: z.string(),
        expiresOn: z.string(),
        quantity: z.number(),
        used: z.number(),
        wasted: z.number(),
        expired: z.boolean(),
      }),
    ),
    runsOutOn: z.string().nullable(),
  }),
  handler: async (ctx, input) => {
    const clinicId = clinicOf(ctx);
    const stock = await loadClinicStock(ctx.tx, orgOf(ctx), clinicId, ctx.services.now(), {
      productIds: [input.productId],
    });
    const s = stock.products[0];
    if (!s) throw new AppError('not_found', { details: { resource: 'product' } });
    const days = input.days ?? stock.settings.forecastWindowDays;
    const from = addDays(stock.today, -(days - 1));
    // Daily use and losses in the unit's calendar (application net of reversals; discards and expiry).
    const r = await ctx.tx.execute<{ day: string; used: string; discarded: string }>(sql`
      select to_char((m.occurred_at at time zone ${stock.timeZone})::date, 'YYYY-MM-DD') as day,
             coalesce(sum(case when m.kind = 'application' then -m.quantity
                               when m.kind = 'reversal' and r.kind = 'application' then -m.quantity else 0 end), 0) as used,
             coalesce(sum(case when m.kind in ('discard', 'expiry') then -m.quantity else 0 end), 0) as discarded
      from stock_movements m left join stock_movements r on r.id = m.reverses_id
      where m.clinic_id = ${clinicId} and m.product_id = ${s.product.id}
        and m.occurred_at >= (${from}::date::timestamp at time zone ${stock.timeZone})
      group by 1`);
    const byDay = new Map(r.rows.map((x) => [x.day, x]));
    const series = Array.from({ length: days }, (_, i) => {
      const date = addDays(from, i);
      const row = byDay.get(date);
      return { date, used: r3(Number(row?.used ?? 0)), discarded: r3(Number(row?.discarded ?? 0)) };
    });
    const proj = projectFefo(
      s.lots.filter((l) => !l.expired),
      s.dailyUse,
      stock.today,
      HORIZON_DAYS,
    );
    const overview = productOverview(s, stock.today, stock.locations);
    return {
      product: overview,
      windowDays: days,
      consumed: r3(series.reduce((n, d) => n + d.used, 0)),
      series,
      projection: s.lots.map((l) => {
        const p = proj.lots.find((x) => x.id === l.id);
        return {
          id: l.id,
          code: l.code,
          expiresOn: l.expiresOn,
          quantity: l.quantity,
          used: p?.used ?? 0,
          wasted: l.expired ? l.quantity : (p?.wasted ?? 0),
          expired: l.expired,
        };
      }),
      runsOutOn:
        overview.daysLeft !== null && !overview.daysLeftCapped
          ? addDays(stock.today, Math.floor(overview.daysLeft))
          : null,
    };
  },
});

export const fefoPick = defineAction({
  ...unit,
  id: 'stock.lots.fefo',
  method: 'GET',
  path: '/stock/products/{productId}/fefo',
  summary: S(
    'Lote a usar primeiro (o que vence antes)',
    'Lot to use first (the one expiring first)',
    'Lote a usar primero (el que vence antes)',
  ),
  input: z.object({ productId: zId(), quantity: z.coerce.number().min(0).max(1e9).optional() }),
  output: z.object({
    suggested: zFefoLot.extend({ remaining: z.number() }).nullable(),
    lots: z.array(
      zFefoLot.extend({
        remaining: z.number(),
        locationId: zId().nullable(),
        daysToExpiry: z.number().int(),
      }),
    ),
  }),
  handler: async (ctx, input) => {
    const clinicId = clinicOf(ctx);
    const [product] = await ctx.tx
      .select({ id: products.id })
      .from(products)
      .where(and(eq(products.id, input.productId), eq(products.organizationId, orgOf(ctx))));
    if (!product) throw new AppError('not_found', { details: { resource: 'product' } });
    const tz =
      (await ctx.tx.execute<{ tz: string }>(sql`select time_zone as tz from clinics where id = ${clinicId}`))
        .rows[0]?.tz ?? 'America/Sao_Paulo';
    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(ctx.services.now());
    const rows = await ctx.tx
      .select()
      .from(stockLots)
      .where(
        and(
          eq(stockLots.clinicId, clinicId),
          eq(stockLots.productId, product.id),
          eq(stockLots.status, 'active'),
          isNull(stockLots.deletedAt),
          sql`${stockLots.quantityRemaining} > 0`,
          sql`${stockLots.expiresOn} >= ${today}::date`,
        ),
      )
      .orderBy(asc(stockLots.expiresOn), asc(stockLots.id))
      .limit(200);
    const lots = rows.map((l) => ({
      id: l.id,
      code: l.code,
      expiresOn: l.expiresOn,
      quantity: Number(l.quantityRemaining),
      remaining: r3(Number(l.quantityRemaining)),
      locationId: l.locationId,
      daysToExpiry: daysBetween(today, l.expiresOn),
    }));
    const pick = pickFefo(lots, today, input.quantity ?? 0);
    return {
      suggested: pick
        ? { id: pick.id, code: pick.code, expiresOn: pick.expiresOn, remaining: pick.remaining }
        : null,
      lots: lots.map(({ quantity: _q, ...l }) => l),
    };
  },
});

export const overviewActions = [stockOverview, hyaluronidaseState, productForecast, fefoPick];
