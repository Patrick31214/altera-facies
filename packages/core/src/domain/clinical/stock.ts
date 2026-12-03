import { and, asc, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { clinics, encodeCursor, newId, products, stockLocations, stockLots, stockMovements, type CursorValue, type Tx } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { clinicChannel, defineRealtimeTopic } from '../../platform/realtime';
import { S, iso, pageLimit, readCursor, requireActor, zId, zIso, zPageInput, zReason } from '../shared';
import { zProductKind, zQty, zStockUnit } from './catalog';
import { normalizeLotCode } from './crypto';
import { clinicOf, orgOf } from './shared';

/**
 * Stock by lot: receiving, FEFO (first expired, first out), consumption by clinical records,
 * adjustments, discards and transfers. Every change is an append-only movement and the lot keeps
 * its remaining quantity; nothing goes below zero and expired lots are never consumed.
 */
export const STOCK_TOPIC = defineRealtimeTopic({ topic: 'stock', level: 'clinic', permission: 'stock.lot.read' });
const TAGS = ['stock'];

/** The UTC instant a lot stops being usable: the end of its expiry day in the clinic's time zone. */
export function expiryInstant(expiresOn: string, timeZone: string): Date {
  const [y, m, d] = expiresOn.split('-').map(Number) as [number, number, number];
  // Start from 23:59:59 UTC of that day and correct by the zone's offset at that moment.
  const guess = new Date(Date.UTC(y, m - 1, d, 23, 59, 59));
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(guess);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asLocal = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return new Date(guess.getTime() - (asLocal - guess.getTime()));
}

/** Today in a time zone, as YYYY-MM-DD. */
export function localDate(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export async function clinicTimeZone(tx: Tx, clinicId: string): Promise<string> {
  const [c] = await tx.select({ tz: clinics.timeZone }).from(clinics).where(eq(clinics.id, clinicId));
  return c?.tz ?? 'America/Sao_Paulo';
}

const num = (v: string | number) => Math.round(Number(v) * 1000) / 1000;

/** The iPhone app's StockLot. */
export const zAppStockLot = z.object({
  id: zId(),
  code: z.string(),
  productId: zId(),
  productName: z.string(),
  productKind: zProductKind(),
  remaining: z.object({ value: z.number(), unit: zStockUnit() }),
  packages: z.number().int(),
  location: z.string().nullable(),
  expiresAt: zIso(),
});

export const zLot = zAppStockLot.extend({
  clinicId: zId(),
  expiresOn: z.string(),
  status: z.enum(['active', 'depleted', 'quarantined', 'recalled', 'discarded']),
  expired: z.boolean(),
  expiringSoon: z.boolean(),
  quantityReceived: z.number(),
  packagesReceived: z.number().int(),
  locationId: zId().nullable(),
  /** Cost of one stock unit (one U, one ml, one vial), in minor units. */
  unitCost: z.object({ amountCents: z.number().int(), currency: z.string() }).nullable(),
  receivedAt: zIso(),
});

type LotRow = { lot: typeof stockLots.$inferSelect; product: typeof products.$inferSelect; location: string | null };

function lotOut(r: LotRow, tz: string, now: Date) {
  const expiresAt = expiryInstant(r.lot.expiresOn, tz);
  return {
    id: r.lot.id,
    code: r.lot.code,
    productId: r.product.id,
    productName: r.product.name,
    productKind: r.product.kind,
    remaining: { value: num(r.lot.quantityRemaining), unit: r.product.stockUnit },
    packages: r.lot.packagesSealed,
    location: r.location,
    expiresAt: iso(expiresAt),
    clinicId: r.lot.clinicId,
    expiresOn: r.lot.expiresOn,
    status: r.lot.status,
    expired: expiresAt <= now,
    expiringSoon: expiresAt > now && expiresAt.getTime() - now.getTime() <= 60 * 86_400_000,
    quantityReceived: num(r.lot.quantityReceived),
    packagesReceived: r.lot.packagesReceived,
    locationId: r.lot.locationId,
    unitCost: r.lot.unitCostCents !== null && r.lot.currency ? { amountCents: r.lot.unitCostCents, currency: r.lot.currency } : null,
    receivedAt: iso(r.lot.receivedAt),
  };
}

async function listLotRows(ctx: ActionContext, clinicId: string, filters: { inStock?: boolean; usableOn?: string; productKind?: string; productId?: string; status?: string; expiringBefore?: string; expired?: string; locationId?: string; codePrefix?: string }, cursor: CursorValue[] | null, limit: number) {
  return ctx.tx
    .select({ lot: stockLots, product: products, location: stockLocations.name })
    .from(stockLots)
    .innerJoin(products, eq(products.id, stockLots.productId))
    .leftJoin(stockLocations, eq(stockLocations.id, stockLots.locationId))
    .where(
      and(
        eq(stockLots.clinicId, clinicId),
        isNull(stockLots.deletedAt),
        filters.inStock ? and(eq(stockLots.status, 'active'), gt(stockLots.quantityRemaining, '0')) : undefined,
        filters.usableOn ? and(eq(stockLots.status, 'active'), gt(stockLots.quantityRemaining, '0'), sql`${stockLots.expiresOn} >= ${filters.usableOn}::date`) : undefined,
        filters.expired ? and(eq(stockLots.status, 'active'), gt(stockLots.quantityRemaining, '0'), sql`${stockLots.expiresOn} < ${filters.expired}::date`) : undefined,
        filters.locationId ? eq(stockLots.locationId, filters.locationId) : undefined,
        // Normalized codes hold only A–Z and 0–9, so the prefix needs no LIKE escaping.
        filters.codePrefix ? sql`${stockLots.codeNormalized} like ${`${filters.codePrefix}%`}` : undefined,
        filters.status ? eq(stockLots.status, filters.status as 'active') : undefined,
        filters.productKind ? eq(products.kind, filters.productKind as 'toxin') : undefined,
        filters.productId ? eq(stockLots.productId, filters.productId) : undefined,
        filters.expiringBefore ? sql`${stockLots.expiresOn} <= ${filters.expiringBefore}::date` : undefined,
        cursor ? sql`(${stockLots.expiresOn}, ${stockLots.id}) > (${cursor[0]}::date, ${cursor[1]}::uuid)` : undefined,
      ),
    )
    .orderBy(asc(stockLots.expiresOn), asc(stockLots.id))
    .limit(limit + 1);
}

/** iPhone: GET /clinics/{clinicId}/stock/lots (FEFO order: soonest expiry first). */
export const appListLots = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'stock.lots.list',
  method: 'GET',
  path: '/clinics/{clinicId}/stock/lots',
  summary: S('Lotes em estoque', 'Lots in stock', 'Lotes en stock'),
  tags: TAGS,
  permission: 'stock.lot.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ clinicId: zId(), ...zPageInput, inStock: z.coerce.boolean().optional(), productKind: zProductKind().optional() }),
  output: z.object({ items: z.array(zAppStockLot), nextCursor: z.string().nullable() }),
  handler: async (ctx, input) => {
    if (input.clinicId !== clinicOf(ctx)) throw new AppError('tenant_invalid', { details: { path: 'clinicId' } });
    const limit = pageLimit(input.limit);
    const rows = await listLotRows(ctx, input.clinicId, { inStock: input.inStock, productKind: input.productKind }, readCursor(input.cursor, 2), limit);
    const tz = await clinicTimeZone(ctx.tx, input.clinicId);
    const now = ctx.services.now();
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map((r) => {
        const o = lotOut(r, tz, now);
        return { id: o.id, code: o.code, productId: o.productId, productName: o.productName, productKind: o.productKind, remaining: o.remaining, packages: o.packages, location: o.location, expiresAt: o.expiresAt };
      }),
      nextCursor: rows.length > limit && last ? encodeCursor([last.lot.expiresOn, last.lot.id]) : null,
    };
  },
});

export const listLots = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'stock.lots.search',
  method: 'GET',
  path: '/stock/lots',
  summary: S('Lotes', 'Lots', 'Lotes'),
  tags: TAGS,
  permission: 'stock.lot.read',
  audit: 'none',
  ai: 'read',
  input: z.object({
    ...zPageInput,
    inStock: z.coerce.boolean().optional(),
    productKind: zProductKind().optional(),
    productId: zId().optional(),
    status: z.enum(['active', 'depleted', 'quarantined', 'recalled', 'discarded']).optional(),
    expiringBefore: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    /** FEFO pickers: only lots that can be used today (active, in stock, not expired), soonest expiry first. */
    usable: z.coerce.boolean().optional(),
    /** Expired lots still in stock (blocked: to be discarded). */
    expired: z.coerce.boolean().optional(),
    locationId: zId().optional(),
    /** Lots whose printed code starts with this (spaces, dashes and case ignored). */
    code: z.string().trim().min(1).max(80).optional(),
  }),
  output: z.object({ items: z.array(zLot), nextCursor: z.string().nullable() }),
  handler: async (ctx, input) => {
    const clinicId = clinicOf(ctx);
    const limit = pageLimit(input.limit);
    const tz = await clinicTimeZone(ctx.tx, clinicId);
    const today = localDate(ctx.services.now(), tz);
    const rows = await listLotRows(
      ctx,
      clinicId,
      { ...input, usableOn: input.usable ? today : undefined, expired: input.expired ? today : undefined, codePrefix: input.code ? normalizeLotCode(input.code) || undefined : undefined },
      readCursor(input.cursor, 2),
      limit,
    );
    const now = ctx.services.now();
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return { items: page.map((r) => lotOut(r, tz, now)), nextCursor: rows.length > limit && last ? encodeCursor([last.lot.expiresOn, last.lot.id]) : null };
  },
});

async function loadLot(ctx: ActionContext, lotId: string, lock = false): Promise<LotRow> {
  const q = ctx.tx
    .select({ lot: stockLots, product: products, location: stockLocations.name })
    .from(stockLots)
    .innerJoin(products, eq(products.id, stockLots.productId))
    .leftJoin(stockLocations, eq(stockLocations.id, stockLots.locationId))
    .where(and(eq(stockLots.id, lotId), eq(stockLots.organizationId, orgOf(ctx)), isNull(stockLots.deletedAt)));
  const [r] = lock ? await q.for('update', { of: stockLots }) : await q;
  if (!r) throw new AppError('not_found', { details: { resource: 'lot' } });
  return r;
}

const zMovement = z.object({ id: zId(), kind: z.string(), quantity: z.number(), packages: z.number().int(), reason: z.string().nullable(), sourceType: z.string().nullable(), sourceId: zId().nullable(), performedBy: zId().nullable(), occurredAt: zIso() });

export const getLot = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'stock.lots.get',
  method: 'GET',
  path: '/stock/lots/{lotId}',
  summary: S('Lote e movimentações', 'Lot and its movements', 'Lote y sus movimientos'),
  tags: TAGS,
  permission: 'stock.lot.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ lotId: zId() }),
  output: zLot.extend({ movements: z.array(zMovement) }),
  handler: async (ctx, input) => {
    const r = await loadLot(ctx, input.lotId);
    const moves = await ctx.tx.select().from(stockMovements).where(eq(stockMovements.lotId, r.lot.id)).orderBy(desc(stockMovements.occurredAt), desc(stockMovements.id)).limit(200);
    return {
      ...lotOut(r, await clinicTimeZone(ctx.tx, r.lot.clinicId), ctx.services.now()),
      movements: moves.map((m) => ({ id: m.id, kind: m.kind, quantity: num(m.quantity), packages: m.packages, reason: m.reason, sourceType: m.sourceType, sourceId: m.sourceId, performedBy: m.performedBy, occurredAt: iso(m.occurredAt) })),
    };
  },
});

/** The purchasing module's per-unit stock check (minimums, hyaluronidase), run after every stock change. */
export const STOCK_CHECK_JOB = 'purchasing.stock_check';

function publishStock(ctx: ActionContext, clinicId: string, lotId: string, kind: string) {
  const orgId = orgOf(ctx);
  ctx.afterCommit(() => ctx.services.realtime.publish(clinicChannel(orgId, clinicId, 'stock'), { type: 'stock.changed', data: { lotId, kind } }));
  requestStockCheck(ctx, orgId, clinicId);
}

/** Asks the purchasing watch to re-check the unit (minimums, hyaluronidase, expiry) once this change commits. */
export function requestStockCheck(ctx: Pick<ActionContext, 'afterCommit' | 'services'>, orgId: string, clinicId: string): void {
  // Each committed change gets its own check (checks of a unit run one at a time and are idempotent).
  const window = `change-${newId()}`;
  ctx.afterCommit(async () => {
    await ctx.services.jobs.enqueue(STOCK_CHECK_JOB, { organizationId: orgId, clinicId, window });
  });
}

async function recordMovement(ctx: ActionContext, lot: typeof stockLots.$inferSelect, m: { kind: (typeof stockMovements.$inferInsert)['kind']; quantity: number; packages?: number; reason?: string | null; sourceType?: string | null; sourceId?: string | null; reversesId?: string | null }) {
  const id = newId();
  await ctx.tx.insert(stockMovements).values({
    id,
    organizationId: lot.organizationId,
    clinicId: lot.clinicId,
    lotId: lot.id,
    productId: lot.productId,
    kind: m.kind,
    quantity: String(m.quantity),
    packages: m.packages ?? 0,
    reason: m.reason ?? null,
    sourceType: m.sourceType ?? null,
    sourceId: m.sourceId ?? null,
    reversesId: m.reversesId ?? null,
    performedBy: ctx.actor?.userId ?? null,
    occurredAt: ctx.services.now(),
  });
  return id;
}

/** Sealed packages left after `remaining` of a lot that received `received` in packages of `perPackage`. */
function sealedPackages(received: number, remaining: number, perPackage: number, packagesReceived: number): number {
  const consumed = received - remaining;
  return Math.max(0, packagesReceived - Math.ceil(Math.round((consumed / perPackage) * 1000) / 1000));
}

export const zReceiveLotInput = z.object({
  productId: zId(),
  code: z.string().trim().min(1).max(80),
  expiresOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  packages: z.number().int().min(1).max(100_000),
  quantity: zQty().optional(),
  locationId: zId().nullish(),
  /**
   * Cost of one stock unit (one U of toxin, one ml of filler, one vial), in minor units: the
   * package price ÷ the product's content per package, rounded to the minor unit. Finance costs a
   * session as quantity used × this value.
   */
  unitCost: z.object({ amountCents: z.number().int().min(0).max(100_000_000), currency: z.string().regex(/^[A-Z]{3}$/) }).nullish(),
  supplierId: zId().nullish(),
  purchaseOrderId: zId().nullish(),
  notes: z.string().trim().max(500).nullish(),
});
export type ReceiveLotInput = z.output<typeof zReceiveLotInput>;

/**
 * Receives goods into a lot of the caller's unit (the receiving logic shared by "receive goods" and
 * purchase orders): an expired lot is refused, the same printed code adds to the existing lot (its
 * expiry must match), and the receipt is an append-only movement. Returns the lot and the quantity.
 */
export async function receiveIntoLot(ctx: ActionContext, input: ReceiveLotInput): Promise<{ lot: typeof stockLots.$inferSelect; product: typeof products.$inferSelect; quantity: number; timeZone: string }> {
  const clinicId = clinicOf(ctx);
  const orgId = orgOf(ctx);
  const [product] = await ctx.tx.select().from(products).where(and(eq(products.id, input.productId), eq(products.organizationId, orgId), isNull(products.deletedAt)));
  if (!product) throw new AppError('not_found', { details: { resource: 'product' } });
  const tz = await clinicTimeZone(ctx.tx, clinicId);
  if (input.expiresOn < localDate(ctx.services.now(), tz)) throw new AppError('lot_expired', { details: { expiresOn: input.expiresOn } });
  if (input.locationId) {
    const [loc] = await ctx.tx.select({ id: stockLocations.id }).from(stockLocations).where(and(eq(stockLocations.id, input.locationId), eq(stockLocations.clinicId, clinicId), isNull(stockLocations.deletedAt)));
    if (!loc) throw new AppError('not_found', { details: { resource: 'location' } });
  }
  if (input.supplierId) {
    const found = await ctx.tx.execute(sql`select 1 from suppliers where id = ${input.supplierId} and organization_id = ${orgId} and deleted_at is null`);
    if (found.rows.length === 0) throw new AppError('not_found', { details: { resource: 'supplier' } });
  }
  const quantity = input.quantity ?? Math.round(input.packages * Number(product.quantityPerPackage) * 1000) / 1000;
  const codeNormalized = normalizeLotCode(input.code);
  const [existing] = await ctx.tx
    .select()
    .from(stockLots)
    .where(and(eq(stockLots.clinicId, clinicId), eq(stockLots.productId, product.id), eq(stockLots.codeNormalized, codeNormalized), isNull(stockLots.deletedAt)))
    .for('update');
  let lot: typeof stockLots.$inferSelect;
  if (existing) {
    if (existing.expiresOn !== input.expiresOn) throw new AppError('conflict', { details: { reason: 'lot_expiry_mismatch', expiresOn: existing.expiresOn } });
    const [row] = await ctx.tx
      .update(stockLots)
      .set({
        quantityReceived: sql`${stockLots.quantityReceived} + ${quantity}`,
        quantityRemaining: sql`${stockLots.quantityRemaining} + ${quantity}`,
        packagesReceived: sql`${stockLots.packagesReceived} + ${input.packages}`,
        packagesSealed: sql`${stockLots.packagesSealed} + ${input.packages}`,
        status: existing.status === 'depleted' ? 'active' : existing.status,
      })
      .where(eq(stockLots.id, existing.id))
      .returning();
    lot = row!;
  } else {
    const [row] = await ctx.tx
      .insert(stockLots)
      .values({
        id: newId(),
        organizationId: orgId,
        clinicId,
        productId: product.id,
        code: input.code,
        codeNormalized,
        expiresOn: input.expiresOn,
        locationId: input.locationId ?? null,
        quantityReceived: String(quantity),
        quantityRemaining: String(quantity),
        packagesReceived: input.packages,
        packagesSealed: input.packages,
        unitCostCents: input.unitCost?.amountCents ?? null,
        currency: input.unitCost?.currency ?? null,
        supplierId: input.supplierId ?? null,
        purchaseOrderId: input.purchaseOrderId ?? null,
        receivedAt: ctx.services.now(),
        notes: input.notes ?? null,
      })
      .returning();
    lot = row!;
  }
  await recordMovement(ctx, lot, { kind: 'receipt', quantity, packages: input.packages, sourceType: input.purchaseOrderId ? 'purchase_order' : null, sourceId: input.purchaseOrderId ?? null });
  await ctx.audit({
    action: 'stock.lots.receive',
    targetType: 'stock_lot',
    targetId: lot.id,
    before: existing ? { quantityRemaining: num(existing.quantityRemaining), packagesReceived: existing.packagesReceived } : null,
    after: { productId: product.id, code: input.code, quantity, packages: input.packages, expiresOn: input.expiresOn, purchaseOrderId: input.purchaseOrderId ?? null },
  });
  publishStock(ctx, clinicId, lot.id, 'receipt');
  return { lot, product, quantity, timeZone: tz };
}

export const receiveLot = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'stock.lots.receive',
  method: 'POST',
  path: '/stock/lots',
  summary: S('Receber mercadoria (lote)', 'Receive goods (lot)', 'Recibir mercadería (lote)'),
  tags: TAGS,
  permission: 'stock.lot.receive',
  audit: 'mutation',
  ai: 'propose',
  input: zReceiveLotInput,
  output: zLot,
  handler: async (ctx, input) => {
    const r = await receiveIntoLot(ctx, input);
    const [loc] = r.lot.locationId ? await ctx.tx.select({ name: stockLocations.name }).from(stockLocations).where(eq(stockLocations.id, r.lot.locationId)) : [];
    return lotOut({ lot: r.lot, product: r.product, location: loc?.name ?? null }, r.timeZone, ctx.services.now());
  },
});

export const adjustLot = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'stock.lots.adjust',
  method: 'POST',
  path: '/stock/lots/{lotId}/adjust',
  summary: S('Ajustar ou descartar estoque de um lote', 'Adjust or discard stock of a lot', 'Ajustar o descartar stock de un lote'),
  tags: TAGS,
  permission: 'stock.lot.adjust',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    lotId: zId(),
    kind: z.enum(['adjustment', 'discard', 'expiry']),
    /** Signed change in the product's stock unit (negative removes). */
    quantity: z.number().refine((n) => n !== 0 && Math.abs(n) <= 1e9, 'validation.quantity'),
    reason: zReason(),
  }),
  output: zLot,
  handler: async (ctx, input) => {
    const r = await loadLot(ctx, input.lotId, true);
    if (r.lot.clinicId !== clinicOf(ctx)) throw new AppError('tenant_invalid');
    if (input.kind !== 'adjustment' && input.quantity > 0) throw new AppError('validation_failed', { details: { fields: { quantity: 'must_be_negative' } } });
    const remaining = Math.round((num(r.lot.quantityRemaining) + input.quantity) * 1000) / 1000;
    if (remaining < 0) throw new AppError('insufficient_stock', { details: { remaining: num(r.lot.quantityRemaining) } });
    const received = Math.max(num(r.lot.quantityReceived), remaining);
    const [lot] = await ctx.tx
      .update(stockLots)
      .set({
        quantityRemaining: String(remaining),
        quantityReceived: String(received),
        packagesSealed: sealedPackages(received, remaining, Number(r.product.quantityPerPackage), r.lot.packagesReceived),
        status: remaining === 0 ? (input.kind === 'adjustment' ? 'depleted' : 'discarded') : r.lot.status === 'depleted' ? 'active' : r.lot.status,
      })
      .where(eq(stockLots.id, r.lot.id))
      .returning();
    await recordMovement(ctx, lot!, { kind: input.kind, quantity: input.quantity, reason: input.reason });
    publishStock(ctx, lot!.clinicId, lot!.id, input.kind);
    return lotOut({ ...r, lot: lot! }, await clinicTimeZone(ctx.tx, lot!.clinicId), ctx.services.now());
  },
});

export const setLotStatus = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'stock.lots.status',
  method: 'POST',
  path: '/stock/lots/{lotId}/status',
  summary: S('Bloquear ou liberar um lote (quarentena, recall)', 'Block or release a lot (quarantine, recall)', 'Bloquear o liberar un lote (cuarentena, recall)'),
  tags: TAGS,
  permission: 'stock.lot.adjust',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ lotId: zId(), status: z.enum(['active', 'quarantined', 'recalled']), reason: zReason() }),
  output: zLot,
  handler: async (ctx, input) => {
    const r = await loadLot(ctx, input.lotId, true);
    if (r.lot.clinicId !== clinicOf(ctx)) throw new AppError('tenant_invalid');
    if (r.lot.status === 'discarded' || (r.lot.status === 'depleted' && input.status === 'active')) throw new AppError('invalid_state', { details: { status: r.lot.status } });
    const [lot] = await ctx.tx.update(stockLots).set({ status: input.status, notes: input.reason }).where(eq(stockLots.id, r.lot.id)).returning();
    publishStock(ctx, lot!.clinicId, lot!.id, 'status');
    return lotOut({ ...r, lot: lot! }, await clinicTimeZone(ctx.tx, lot!.clinicId), ctx.services.now());
  },
});

export const transferLot = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'stock.lots.transfer',
  method: 'POST',
  path: '/stock/lots/{lotId}/transfer',
  summary: S('Transferir estoque para outra unidade', 'Transfer stock to another unit', 'Transferir stock a otra unidad'),
  tags: TAGS,
  permission: 'stock.lot.adjust',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ lotId: zId(), toClinicId: zId(), packages: z.number().int().min(1), reason: zReason() }),
  output: z.object({ from: zLot, to: zLot }),
  handler: async (ctx, input) => {
    const orgId = orgOf(ctx);
    const r = await loadLot(ctx, input.lotId, true);
    if (r.lot.clinicId !== clinicOf(ctx)) throw new AppError('tenant_invalid');
    if (input.toClinicId === r.lot.clinicId) throw new AppError('validation_failed', { details: { fields: { toClinicId: 'same_unit' } } });
    if (!ctx.perms?.can('stock.lot.receive', { kind: 'clinic', orgId, clinicId: input.toClinicId })) throw new AppError('permission_denied', { details: { permission: 'stock.lot.receive' } });
    const [target] = await ctx.tx.select({ id: clinics.id }).from(clinics).where(and(eq(clinics.id, input.toClinicId), eq(clinics.organizationId, orgId), isNull(clinics.deletedAt)));
    if (!target) throw new AppError('not_found', { details: { resource: 'clinic' } });
    // Expired stock is blocked: it is discarded, never moved to another unit.
    if (expiryInstant(r.lot.expiresOn, await clinicTimeZone(ctx.tx, r.lot.clinicId)) <= ctx.services.now()) throw new AppError('lot_expired', { details: { lot: r.lot.code, expiresOn: r.lot.expiresOn } });
    if (r.lot.status !== 'active') throw new AppError('invalid_state', { details: { lot: r.lot.code, status: r.lot.status } });
    if (input.packages > r.lot.packagesSealed) throw new AppError('insufficient_stock', { details: { sealedPackages: r.lot.packagesSealed } });
    const per = Number(r.product.quantityPerPackage);
    const qty = Math.round(input.packages * per * 1000) / 1000;
    const remaining = Math.round((num(r.lot.quantityRemaining) - qty) * 1000) / 1000;
    const [from] = await ctx.tx
      .update(stockLots)
      .set({
        quantityRemaining: String(remaining),
        quantityReceived: String(Math.round((num(r.lot.quantityReceived) - qty) * 1000) / 1000),
        packagesReceived: r.lot.packagesReceived - input.packages,
        packagesSealed: r.lot.packagesSealed - input.packages,
        status: remaining === 0 ? 'depleted' : r.lot.status,
      })
      .where(eq(stockLots.id, r.lot.id))
      .returning();
    await recordMovement(ctx, from!, { kind: 'transfer_out', quantity: -qty, packages: -input.packages, reason: input.reason, sourceType: 'clinic', sourceId: input.toClinicId });
    const [existing] = await ctx.tx
      .select()
      .from(stockLots)
      .where(and(eq(stockLots.clinicId, input.toClinicId), eq(stockLots.productId, r.lot.productId), eq(stockLots.codeNormalized, r.lot.codeNormalized), isNull(stockLots.deletedAt)))
      .for('update');
    const [to] = existing
      ? await ctx.tx
          .update(stockLots)
          .set({ quantityReceived: sql`${stockLots.quantityReceived} + ${qty}`, quantityRemaining: sql`${stockLots.quantityRemaining} + ${qty}`, packagesReceived: sql`${stockLots.packagesReceived} + ${input.packages}`, packagesSealed: sql`${stockLots.packagesSealed} + ${input.packages}`, status: 'active' })
          .where(eq(stockLots.id, existing.id))
          .returning()
      : await ctx.tx
          .insert(stockLots)
          .values({ id: newId(), organizationId: orgId, clinicId: input.toClinicId, productId: r.lot.productId, code: r.lot.code, codeNormalized: r.lot.codeNormalized, expiresOn: r.lot.expiresOn, quantityReceived: String(qty), quantityRemaining: String(qty), packagesReceived: input.packages, packagesSealed: input.packages, unitCostCents: r.lot.unitCostCents, currency: r.lot.currency, supplierId: r.lot.supplierId, receivedAt: ctx.services.now() })
          .returning();
    await recordMovement(ctx, to!, { kind: 'transfer_in', quantity: qty, packages: input.packages, reason: input.reason, sourceType: 'stock_lot', sourceId: r.lot.id });
    publishStock(ctx, from!.clinicId, from!.id, 'transfer_out');
    publishStock(ctx, to!.clinicId, to!.id, 'transfer_in');
    const now = ctx.services.now();
    return { from: lotOut({ ...r, lot: from! }, await clinicTimeZone(ctx.tx, from!.clinicId), now), to: lotOut({ lot: to!, product: r.product, location: null }, await clinicTimeZone(ctx.tx, to!.clinicId), now) };
  },
});

// ── Consumption (used by clinical records on confirmation) ─────────────────────────────
export interface Consumption {
  readonly lotId: string;
  readonly productId: string;
  readonly quantity: number;
  readonly unit: 'U' | 'ml' | 'vial';
  readonly sourceType: string;
  readonly sourceId: string;
}

/**
 * Deducts an applied quantity from a lot (law: stock deducted by lot on confirmation). The unit
 * must be the product's stock unit, or whole vials. Expired, blocked and insufficient lots refuse.
 */
export async function consumeLot(ctx: ActionContext, c: Consumption): Promise<{ movementId: string; remaining: number }> {
  const r = await loadLot(ctx, c.lotId, true);
  if (r.lot.productId !== c.productId) throw new AppError('validation_failed', { details: { fields: { lot: 'product_mismatch' } } });
  if (r.lot.status !== 'active') throw new AppError('invalid_state', { details: { lot: r.lot.code, status: r.lot.status } });
  const tz = await clinicTimeZone(ctx.tx, r.lot.clinicId);
  if (expiryInstant(r.lot.expiresOn, tz) <= ctx.services.now()) throw new AppError('lot_expired', { details: { lot: r.lot.code, expiresOn: r.lot.expiresOn } });
  const per = Number(r.product.quantityPerPackage);
  const amount = c.unit === r.product.stockUnit ? c.quantity : c.unit === 'vial' ? c.quantity * per : NaN;
  if (!Number.isFinite(amount)) throw new AppError('validation_failed', { details: { fields: { unit: 'incompatible' }, stockUnit: r.product.stockUnit } });
  const remaining = Math.round((num(r.lot.quantityRemaining) - amount) * 1000) / 1000;
  if (remaining < 0) throw new AppError('insufficient_stock', { details: { lot: r.lot.code, remaining: num(r.lot.quantityRemaining), requested: amount } });
  const [lot] = await ctx.tx
    .update(stockLots)
    .set({ quantityRemaining: String(remaining), packagesSealed: sealedPackages(num(r.lot.quantityReceived), remaining, per, r.lot.packagesReceived), status: remaining === 0 ? 'depleted' : 'active' })
    .where(eq(stockLots.id, r.lot.id))
    .returning();
  const movementId = await recordMovement(ctx, lot!, { kind: 'application', quantity: -amount, sourceType: c.sourceType, sourceId: c.sourceId });
  publishStock(ctx, lot!.clinicId, lot!.id, 'application');
  return { movementId, remaining };
}

/** Finds a lot by its printed code (as dictated) in a unit, optionally for one product. */
export async function findLotByCode(ctx: ActionContext, clinicId: string, code: string, productId?: string | null) {
  return ctx.tx
    .select({ lot: stockLots, product: products })
    .from(stockLots)
    .innerJoin(products, eq(products.id, stockLots.productId))
    .where(and(eq(stockLots.clinicId, clinicId), eq(stockLots.codeNormalized, normalizeLotCode(code)), isNull(stockLots.deletedAt), productId ? eq(stockLots.productId, productId) : undefined))
    .orderBy(asc(stockLots.expiresOn));
}

/** FEFO: the usable lot of a product that expires first and still holds `quantity`. */
export async function fefoLot(ctx: ActionContext, clinicId: string, productId: string, quantity: number) {
  const tz = await clinicTimeZone(ctx.tx, clinicId);
  const today = localDate(ctx.services.now(), tz);
  const [r] = await ctx.tx
    .select()
    .from(stockLots)
    .where(and(eq(stockLots.clinicId, clinicId), eq(stockLots.productId, productId), eq(stockLots.status, 'active'), isNull(stockLots.deletedAt), sql`${stockLots.expiresOn} >= ${today}::date`, sql`${stockLots.quantityRemaining} >= ${quantity}`))
    .orderBy(asc(stockLots.expiresOn), asc(stockLots.id))
    .limit(1);
  return r ?? null;
}

export const reverseMovement = async (ctx: ActionContext, movementId: string, reason: string) => {
  requireActor(ctx);
  const [m] = await ctx.tx.select().from(stockMovements).where(eq(stockMovements.id, movementId));
  if (!m) throw new AppError('not_found', { details: { resource: 'stock_movement' } });
  const r = await loadLot(ctx, m.lotId, true);
  const qty = -num(m.quantity);
  const remaining = Math.round((num(r.lot.quantityRemaining) + qty) * 1000) / 1000;
  if (remaining < 0) throw new AppError('insufficient_stock');
  const [lot] = await ctx.tx
    .update(stockLots)
    .set({ quantityRemaining: String(remaining), packagesSealed: sealedPackages(num(r.lot.quantityReceived), remaining, Number(r.product.quantityPerPackage), r.lot.packagesReceived), status: remaining > 0 && r.lot.status === 'depleted' ? 'active' : r.lot.status })
    .where(eq(stockLots.id, r.lot.id))
    .returning();
  return recordMovement(ctx, lot!, { kind: 'reversal', quantity: qty, reason, reversesId: m.id, sourceType: m.sourceType, sourceId: m.sourceId });
};

export const stockActions = [appListLots, listLots, getLot, receiveLot, adjustLot, setLotStatus, transferLot];

export { zStockUnit };
