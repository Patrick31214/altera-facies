import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  encodeCursor,
  newId,
  products,
  purchaseOrderCounters,
  purchaseOrderLines,
  purchaseOrders,
  purchaseReceiptLines,
  purchaseReceipts,
  stockLots,
  supplierProducts,
  suppliers,
  type PurchaseOrderStatus,
} from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { clinicTimeZone, localDate, receiveIntoLot } from '../clinical/stock';
import { clinicOf, orgOf } from '../clinical/shared';
import { S, iso, pageLimit, readCursor, requireActor, zId, zIso, zPageInput, zReason } from '../shared';
import { addDays, costPerStockUnit, totalsByCurrency } from './engine';
import { PURCHASING_PERMISSIONS as P } from './permissions';
import { HREF, isoN, money, TAGS, zDate, zMoney, zMoneyOut } from './shared';
import { loadSupplier } from './suppliers';

/**
 * Purchase orders of a unit: draft → sent → partially received → received → closed, or cancelled
 * with a reason (a draft or a sent order with nothing received). Receiving creates the lots through
 * the stock receiving logic (lot code, expiry, location, cost) and records the invoice; it updates the
 * supplier's last price for each product. Orders are archived (soft delete) and restored, never deleted.
 */
const base = { auth: 'session' as const, tenant: 'clinic' as const, tags: TAGS };
const STATUSES = ['draft', 'sent', 'partially_received', 'received', 'closed', 'cancelled'] as const;
const OPEN: PurchaseOrderStatus[] = ['draft', 'sent', 'partially_received'];

type OrderRow = typeof purchaseOrders.$inferSelect;
type LineRow = typeof purchaseOrderLines.$inferSelect;

const zLine = z.object({
  id: zId(),
  productId: zId(),
  productName: z.string(),
  productKind: z.string(),
  stockUnit: z.string(),
  quantityPerPackage: z.number(),
  packagesOrdered: z.number().int(),
  packagesReceived: z.number().int(),
  packagesPending: z.number().int(),
  unitPrice: zMoneyOut.nullable(),
  lineTotal: zMoneyOut.nullable(),
  notes: z.string().nullable(),
});

const zOrderSummary = z.object({
  id: zId(),
  number: z.number().int(),
  clinicId: zId(),
  status: z.enum(STATUSES),
  supplier: z.object({ id: zId(), name: z.string() }),
  currency: z.string(),
  total: zMoneyOut,
  hasUnpricedLines: z.boolean(),
  lineCount: z.number().int(),
  packagesOrdered: z.number().int(),
  packagesReceived: z.number().int(),
  expectedOn: z.string().nullable(),
  overdue: z.boolean(),
  source: z.enum(['manual', 'suggestion']),
  suggestionId: zId().nullable(),
  sentAt: zIso().nullable(),
  receivedAt: zIso().nullable(),
  closedAt: zIso().nullable(),
  cancelledAt: zIso().nullable(),
  cancelReason: z.string().nullable(),
  closeReason: z.string().nullable(),
  notes: z.string().nullable(),
  archived: z.boolean(),
  createdAt: zIso(),
  href: z.string(),
});

const zReceipt = z.object({
  id: zId(),
  receivedAt: zIso(),
  receivedBy: zId().nullable(),
  invoiceNumber: z.string().nullable(),
  invoiceDate: z.string().nullable(),
  invoiceTotal: zMoneyOut.nullable(),
  notes: z.string().nullable(),
  lines: z.array(
    z.object({
      orderLineId: zId(),
      productId: zId(),
      lotId: zId(),
      lotCode: z.string(),
      expiresOn: z.string(),
      packages: z.number().int(),
      quantity: z.number(),
      unitPrice: zMoneyOut.nullable(),
    }),
  ),
});

export const zOrder = zOrderSummary.extend({ lines: z.array(zLine), receipts: z.array(zReceipt) });

function summarize(o: OrderRow, lines: LineRow[], supplierName: string, today: string) {
  const total = totalsByCurrency(
    lines.map((l) => ({
      packages: l.packagesOrdered,
      unitPriceCents: l.unitPriceCents,
      currency: l.currency,
    })),
  )[0];
  return {
    id: o.id,
    number: o.number,
    clinicId: o.clinicId,
    status: o.status,
    supplier: { id: o.supplierId, name: supplierName },
    currency: o.currency,
    total: { amountCents: total?.amountCents ?? 0, currency: o.currency },
    hasUnpricedLines: lines.some((l) => l.unitPriceCents === null),
    lineCount: lines.length,
    packagesOrdered: lines.reduce((s, l) => s + l.packagesOrdered, 0),
    packagesReceived: lines.reduce((s, l) => s + l.packagesReceived, 0),
    expectedOn: o.expectedOn,
    overdue:
      (o.status === 'sent' || o.status === 'partially_received') &&
      o.expectedOn !== null &&
      o.expectedOn < today,
    source: o.source,
    suggestionId: o.suggestionId,
    sentAt: isoN(o.sentAt),
    receivedAt: isoN(o.receivedAt),
    closedAt: isoN(o.closedAt),
    cancelledAt: isoN(o.cancelledAt),
    cancelReason: o.cancelReason,
    closeReason: o.closeReason,
    notes: o.notes,
    archived: o.deletedAt !== null,
    createdAt: iso(o.createdAt),
    href: HREF.order(o.id),
  };
}

async function linesOf(ctx: ActionContext, orderIds: string[]): Promise<LineRow[]> {
  if (orderIds.length === 0) return [];
  return ctx.tx
    .select()
    .from(purchaseOrderLines)
    .where(and(inArray(purchaseOrderLines.orderId, orderIds), isNull(purchaseOrderLines.deletedAt)))
    .orderBy(asc(purchaseOrderLines.position), asc(purchaseOrderLines.id));
}

async function today(ctx: ActionContext, clinicId: string): Promise<string> {
  return localDate(ctx.services.now(), await clinicTimeZone(ctx.tx, clinicId));
}

export async function loadOrder(
  ctx: ActionContext,
  orderId: string,
  opts: { includeArchived?: boolean; lock?: boolean } = {},
): Promise<OrderRow> {
  const q = ctx.tx
    .select()
    .from(purchaseOrders)
    .where(
      and(
        eq(purchaseOrders.id, orderId),
        eq(purchaseOrders.organizationId, orgOf(ctx)),
        opts.includeArchived ? undefined : isNull(purchaseOrders.deletedAt),
      ),
    );
  const [o] = opts.lock ? await q.for('update') : await q;
  if (!o || o.clinicId !== clinicOf(ctx))
    throw new AppError('not_found', { details: { resource: 'purchase_order' } });
  return o;
}

/** The full order (lines with products, receipts with lots). */
export async function orderDetail(ctx: ActionContext, o: OrderRow): Promise<z.input<typeof zOrder>> {
  const lines = await linesOf(ctx, [o.id]);
  const prods = lines.length
    ? await ctx.tx
        .select()
        .from(products)
        .where(inArray(products.id, [...new Set(lines.map((l) => l.productId))]))
    : [];
  const [sup] = await ctx.tx
    .select({ name: suppliers.name })
    .from(suppliers)
    .where(eq(suppliers.id, o.supplierId));
  const receipts = await ctx.tx
    .select()
    .from(purchaseReceipts)
    .where(eq(purchaseReceipts.orderId, o.id))
    .orderBy(desc(purchaseReceipts.receivedAt), desc(purchaseReceipts.id));
  const rLines = receipts.length
    ? await ctx.tx
        .select({ rl: purchaseReceiptLines, code: stockLots.code, expiresOn: stockLots.expiresOn })
        .from(purchaseReceiptLines)
        .innerJoin(stockLots, eq(stockLots.id, purchaseReceiptLines.lotId))
        .where(
          inArray(
            purchaseReceiptLines.receiptId,
            receipts.map((r) => r.id),
          ),
        )
    : [];
  return {
    ...summarize(o, lines, sup?.name ?? '', await today(ctx, o.clinicId)),
    lines: lines.map((l) => {
      const p = prods.find((x) => x.id === l.productId)!;
      return {
        id: l.id,
        productId: l.productId,
        productName: p.name,
        productKind: p.kind,
        stockUnit: p.stockUnit,
        quantityPerPackage: Number(p.quantityPerPackage),
        packagesOrdered: l.packagesOrdered,
        packagesReceived: l.packagesReceived,
        packagesPending: Math.max(0, l.packagesOrdered - l.packagesReceived),
        unitPrice: money(l.unitPriceCents, l.currency),
        lineTotal:
          l.unitPriceCents === null
            ? null
            : { amountCents: l.unitPriceCents * l.packagesOrdered, currency: l.currency },
        notes: l.notes,
      };
    }),
    receipts: receipts.map((r) => ({
      id: r.id,
      receivedAt: iso(r.receivedAt),
      receivedBy: r.receivedBy,
      invoiceNumber: r.invoiceNumber,
      invoiceDate: r.invoiceDate,
      invoiceTotal: money(r.invoiceTotalCents, r.currency),
      notes: r.notes,
      lines: rLines
        .filter((x) => x.rl.receiptId === r.id)
        .map((x) => ({
          orderLineId: x.rl.orderLineId,
          productId: x.rl.productId,
          lotId: x.rl.lotId,
          lotCode: x.code,
          expiresOn: x.expiresOn,
          packages: x.rl.packages,
          quantity: Number(x.rl.quantity),
          unitPrice: money(x.rl.unitPriceCents, x.rl.currency),
        })),
    })),
  };
}

export const listOrders = defineAction({
  ...base,
  id: 'purchasing.orders.list',
  method: 'GET',
  path: '/purchasing/orders',
  summary: S('Pedidos de compra da unidade', 'Purchase orders of the unit', 'Pedidos de compra de la unidad'),
  permission: P.ORDER_READ,
  audit: 'none',
  ai: 'read',
  input: z.object({
    ...zPageInput,
    /** `open`: draft, sent or partially received; `overdue`: sent or partially received past the expected date. */
    status: z.enum([...STATUSES, 'open', 'overdue']).optional(),
    supplierId: zId().optional(),
    productId: zId().optional(),
    archived: z.coerce.boolean().optional(),
  }),
  output: z.object({ items: z.array(zOrderSummary), nextCursor: z.string().nullable() }),
  handler: async (ctx, input) => {
    const clinicId = clinicOf(ctx);
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const t = await today(ctx, clinicId);
    const rows = await ctx.tx
      .select({ o: purchaseOrders, supplierName: suppliers.name })
      .from(purchaseOrders)
      .innerJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
      .where(
        and(
          eq(purchaseOrders.clinicId, clinicId),
          input.archived ? isNotNull(purchaseOrders.deletedAt) : isNull(purchaseOrders.deletedAt),
          input.status === 'open'
            ? inArray(purchaseOrders.status, OPEN)
            : input.status === 'overdue'
              ? and(
                  inArray(purchaseOrders.status, ['sent', 'partially_received']),
                  sql`${purchaseOrders.expectedOn} < ${t}::date`,
                )
              : input.status
                ? eq(purchaseOrders.status, input.status)
                : undefined,
          input.supplierId ? eq(purchaseOrders.supplierId, input.supplierId) : undefined,
          input.productId
            ? sql`exists (select 1 from purchase_order_lines l where l.order_id = ${purchaseOrders.id} and l.product_id = ${input.productId} and l.deleted_at is null)`
            : undefined,
          cursor
            ? sql`(${purchaseOrders.createdAt}, ${purchaseOrders.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)`
            : undefined,
        ),
      )
      .orderBy(desc(purchaseOrders.createdAt), desc(purchaseOrders.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const lines = await linesOf(
      ctx,
      page.map((r) => r.o.id),
    );
    const last = page[page.length - 1];
    return {
      items: page.map((r) =>
        summarize(
          r.o,
          lines.filter((l) => l.orderId === r.o.id),
          r.supplierName,
          t,
        ),
      ),
      nextCursor: rows.length > limit && last ? encodeCursor([iso(last.o.createdAt), last.o.id]) : null,
    };
  },
});

export const getOrder = defineAction({
  ...base,
  id: 'purchasing.orders.get',
  method: 'GET',
  path: '/purchasing/orders/{orderId}',
  summary: S(
    'Pedido de compra, itens e recebimentos',
    'Purchase order, lines and receipts',
    'Pedido de compra, ítems y recepciones',
  ),
  permission: P.ORDER_READ,
  audit: 'none',
  ai: 'read',
  input: z.object({ orderId: zId() }),
  output: zOrder,
  handler: async (ctx, input) =>
    orderDetail(ctx, await loadOrder(ctx, input.orderId, { includeArchived: true })),
});

const zLineIn = z.object({
  productId: zId(),
  packages: z.number().int().min(1).max(100_000),
  /** Price of one sealed package (the supplier's last price when omitted). */
  unitPrice: zMoney().nullish(),
  notes: z.string().trim().max(500).nullish(),
});

/** Validates the products and writes the lines of a draft (prices default to the supplier's last price). */
async function writeLines(
  ctx: ActionContext,
  order: OrderRow,
  lines: z.output<typeof zLineIn>[],
): Promise<void> {
  const ids = [...new Set(lines.map((l) => l.productId))];
  if (ids.length !== lines.length)
    throw new AppError('validation_failed', { details: { fields: { lines: 'duplicate_product' } } });
  const prods = await ctx.tx
    .select({ id: products.id })
    .from(products)
    .where(
      and(
        inArray(products.id, ids),
        eq(products.organizationId, order.organizationId),
        isNull(products.deletedAt),
      ),
    );
  if (prods.length !== ids.length) throw new AppError('not_found', { details: { resource: 'product' } });
  const prices = await ctx.tx
    .select()
    .from(supplierProducts)
    .where(
      and(
        eq(supplierProducts.supplierId, order.supplierId),
        inArray(supplierProducts.productId, ids),
        isNull(supplierProducts.deletedAt),
      ),
    );
  const values = lines.map((l, position) => {
    if (l.unitPrice && l.unitPrice.currency !== order.currency)
      throw new AppError('currency_mismatch', {
        details: { fields: { [`lines.${position}.unitPrice`]: 'currency' } },
      });
    const known = prices.find((p) => p.productId === l.productId && p.currency === order.currency);
    return {
      id: newId(),
      organizationId: order.organizationId,
      orderId: order.id,
      productId: l.productId,
      position,
      packagesOrdered: l.packages,
      unitPriceCents:
        l.unitPrice === undefined ? (known?.lastPriceCents ?? null) : (l.unitPrice?.amountCents ?? null),
      currency: order.currency,
      notes: l.notes ?? null,
    };
  });
  if (values.length) await ctx.tx.insert(purchaseOrderLines).values(values);
}

async function nextNumber(ctx: ActionContext, orgId: string): Promise<number> {
  const [c] = await ctx.tx
    .insert(purchaseOrderCounters)
    .values({ organizationId: orgId, lastNumber: 1 })
    .onConflictDoUpdate({
      target: purchaseOrderCounters.organizationId,
      set: { lastNumber: sql`${purchaseOrderCounters.lastNumber} + 1` },
    })
    .returning();
  return c!.lastNumber;
}

/** Creates a draft order (used by the action and by confirming a suggestion). */
export async function createDraftOrder(
  ctx: ActionContext,
  input: {
    supplierId: string;
    expectedOn?: string | null;
    notes?: string | null;
    lines: z.output<typeof zLineIn>[];
    source?: 'manual' | 'suggestion';
    suggestionId?: string | null;
  },
): Promise<OrderRow> {
  const orgId = orgOf(ctx);
  const supplier = await loadSupplier(ctx, input.supplierId);
  if (!supplier.active) throw new AppError('invalid_state', { details: { reason: 'supplier_inactive' } });
  const [order] = await ctx.tx
    .insert(purchaseOrders)
    .values({
      id: newId(),
      organizationId: orgId,
      clinicId: clinicOf(ctx),
      number: await nextNumber(ctx, orgId),
      supplierId: supplier.id,
      status: 'draft',
      currency: supplier.currency,
      expectedOn: input.expectedOn ?? null,
      source: input.source ?? 'manual',
      suggestionId: input.suggestionId ?? null,
      notes: input.notes ?? null,
    })
    .returning();
  await writeLines(ctx, order!, input.lines);
  await ctx.audit({
    action: 'purchasing.orders.create',
    targetType: 'purchase_order',
    targetId: order!.id,
    after: {
      number: order!.number,
      supplierId: supplier.id,
      lines: input.lines.map((l) => ({
        productId: l.productId,
        packages: l.packages,
        unitPriceCents: l.unitPrice?.amountCents ?? null,
      })),
      source: order!.source,
    },
  });
  return order!;
}

export const createOrder = defineAction({
  ...base,
  id: 'purchasing.orders.create',
  method: 'POST',
  path: '/purchasing/orders',
  summary: S(
    'Criar pedido de compra (rascunho)',
    'Create a purchase order (draft)',
    'Crear pedido de compra (borrador)',
  ),
  permission: P.ORDER_WRITE,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    supplierId: zId(),
    expectedOn: zDate().nullish(),
    notes: z.string().trim().max(2000).nullish(),
    lines: z.array(zLineIn).max(200).default([]),
  }),
  output: zOrder,
  handler: async (ctx, input) => orderDetail(ctx, await createDraftOrder(ctx, input)),
});

export const updateOrder = defineAction({
  ...base,
  id: 'purchasing.orders.update',
  method: 'PATCH',
  path: '/purchasing/orders/{orderId}',
  summary: S(
    'Editar pedido de compra (rascunho)',
    'Edit a purchase order (draft)',
    'Editar pedido de compra (borrador)',
  ),
  permission: P.ORDER_WRITE,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    orderId: zId(),
    supplierId: zId().optional(),
    expectedOn: zDate().nullish(),
    notes: z.string().trim().max(2000).nullish(),
    lines: z.array(zLineIn).max(200).optional(),
  }),
  output: zOrder,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const o = await loadOrder(ctx, input.orderId, { lock: true });
    if (o.status !== 'draft') throw new AppError('invalid_state', { details: { status: o.status } });
    const before = {
      supplierId: o.supplierId,
      expectedOn: o.expectedOn,
      notes: o.notes,
      lines: (await linesOf(ctx, [o.id])).map((l) => ({
        productId: l.productId,
        packages: l.packagesOrdered,
        unitPriceCents: l.unitPriceCents,
      })),
    };
    const set: Partial<typeof purchaseOrders.$inferInsert> = {};
    if (input.supplierId !== undefined && input.supplierId !== o.supplierId) {
      const s = await loadSupplier(ctx, input.supplierId);
      if (!s.active) throw new AppError('invalid_state', { details: { reason: 'supplier_inactive' } });
      set.supplierId = s.id;
      set.currency = s.currency;
    }
    if (input.expectedOn !== undefined) set.expectedOn = input.expectedOn ?? null;
    if (input.notes !== undefined) set.notes = input.notes ?? null;
    const [row] = Object.keys(set).length
      ? await ctx.tx.update(purchaseOrders).set(set).where(eq(purchaseOrders.id, o.id)).returning()
      : [o];
    // Lines are replaced as a whole (the old ones are kept, soft-deleted); a new supplier re-prices them.
    const lines =
      input.lines ??
      (set.supplierId
        ? before.lines.map((l) => ({ productId: l.productId, packages: l.packages, notes: null }))
        : undefined);
    if (lines) {
      await ctx.tx
        .update(purchaseOrderLines)
        .set({ deletedAt: ctx.services.now(), deletedBy: actor.userId, deletionReason: 'replaced' })
        .where(and(eq(purchaseOrderLines.orderId, o.id), isNull(purchaseOrderLines.deletedAt)));
      await writeLines(ctx, row!, lines);
    }
    const detail = await orderDetail(ctx, row!);
    await ctx.audit({
      action: 'purchasing.orders.update',
      targetType: 'purchase_order',
      targetId: o.id,
      before,
      after: {
        supplierId: row!.supplierId,
        expectedOn: row!.expectedOn,
        notes: row!.notes,
        lines: detail.lines.map((l) => ({
          productId: l.productId,
          packages: l.packagesOrdered,
          unitPriceCents: l.unitPrice?.amountCents ?? null,
        })),
      },
    });
    return detail;
  },
});

export const sendOrder = defineAction({
  ...base,
  id: 'purchasing.orders.send',
  method: 'POST',
  path: '/purchasing/orders/{orderId}/send',
  summary: S(
    'Marcar pedido como enviado ao fornecedor',
    'Mark an order as sent to the supplier',
    'Marcar pedido como enviado al proveedor',
  ),
  permission: P.ORDER_SEND,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ orderId: zId(), expectedOn: zDate().nullish() }),
  output: zOrder,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const o = await loadOrder(ctx, input.orderId, { lock: true });
    if (o.status !== 'draft') throw new AppError('invalid_state', { details: { status: o.status } });
    const lines = await linesOf(ctx, [o.id]);
    if (lines.length === 0)
      throw new AppError('validation_failed', { details: { fields: { lines: 'validation.required' } } });
    const supplier = await loadSupplier(ctx, o.supplierId, { includeArchived: true });
    if (supplier.deletedAt || !supplier.active)
      throw new AppError('invalid_state', { details: { reason: 'supplier_inactive' } });
    const expectedOn =
      input.expectedOn ?? o.expectedOn ?? addDays(await today(ctx, o.clinicId), supplier.leadTimeDays);
    const [row] = await ctx.tx
      .update(purchaseOrders)
      .set({ status: 'sent', sentAt: ctx.services.now(), sentBy: actor.userId, expectedOn })
      .where(eq(purchaseOrders.id, o.id))
      .returning();
    await ctx.audit({
      action: 'purchasing.orders.send',
      targetType: 'purchase_order',
      targetId: o.id,
      before: { status: o.status, expectedOn: o.expectedOn },
      after: { status: 'sent', expectedOn },
    });
    return orderDetail(ctx, row!);
  },
});

export const receiveOrder = defineAction({
  ...base,
  id: 'purchasing.orders.receive',
  method: 'POST',
  path: '/purchasing/orders/{orderId}/receive',
  summary: S(
    'Receber pedido (lotes, validade e nota fiscal)',
    'Receive an order (lots, expiry and invoice)',
    'Recibir pedido (lotes, vencimiento y factura)',
  ),
  permission: P.ORDER_RECEIVE,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({
    orderId: zId(),
    invoice: z
      .object({
        number: z.string().trim().max(60).nullish(),
        date: zDate().nullish(),
        total: zMoney().nullish(),
      })
      .nullish(),
    notes: z.string().trim().max(1000).nullish(),
    lines: z
      .array(
        z.object({
          lineId: zId(),
          code: z.string().trim().min(1).max(80),
          expiresOn: zDate(),
          packages: z.number().int().min(1).max(100_000),
          /** Exact quantity in the product's stock unit when it differs from packages × content. */
          quantity: z.number().positive().max(1e9).optional(),
          locationId: zId().nullish(),
          /** Price of one package on the invoice (the order's price when omitted). */
          unitPrice: zMoney().nullish(),
        }),
      )
      .min(1)
      .max(200),
  }),
  output: zOrder,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const clinicId = clinicOf(ctx);
    const orgId = orgOf(ctx);
    // Receiving creates lots: the person must also be allowed to receive goods in this unit.
    if (!ctx.perms?.can('stock.lot.receive', { kind: 'clinic', orgId, clinicId }))
      throw new AppError('permission_denied', { details: { permission: 'stock.lot.receive' } });
    const o = await loadOrder(ctx, input.orderId, { lock: true });
    if (o.status !== 'sent' && o.status !== 'partially_received')
      throw new AppError('invalid_state', { details: { status: o.status } });
    if (input.invoice?.total && input.invoice.total.currency !== o.currency)
      throw new AppError('currency_mismatch', { details: { fields: { 'invoice.total': 'currency' } } });
    const lines = await ctx.tx
      .select()
      .from(purchaseOrderLines)
      .where(and(eq(purchaseOrderLines.orderId, o.id), isNull(purchaseOrderLines.deletedAt)))
      .for('update');
    // Packages per order line in this receipt (one line may arrive as several lots).
    const receiving = new Map<string, number>();
    for (const [i, l] of input.lines.entries()) {
      const line = lines.find((x) => x.id === l.lineId);
      if (!line)
        throw new AppError('validation_failed', {
          details: { fields: { [`lines.${i}.lineId`]: 'unknown_line' } },
        });
      if (l.unitPrice && l.unitPrice.currency !== o.currency)
        throw new AppError('currency_mismatch', {
          details: { fields: { [`lines.${i}.unitPrice`]: 'currency' } },
        });
      receiving.set(line.id, (receiving.get(line.id) ?? 0) + l.packages);
    }
    for (const [lineId, packages] of receiving) {
      const line = lines.find((x) => x.id === lineId)!;
      const pending = line.packagesOrdered - line.packagesReceived;
      if (packages > pending)
        throw new AppError('validation_failed', {
          details: {
            fields: {
              [`lines.${input.lines.findIndex((l) => l.lineId === lineId)}.packages`]: 'over_receipt',
            },
            pending,
          },
        });
    }
    const now = ctx.services.now();
    const receiptId = newId();
    await ctx.tx.insert(purchaseReceipts).values({
      id: receiptId,
      organizationId: orgId,
      clinicId,
      orderId: o.id,
      receivedAt: now,
      receivedBy: actor.userId,
      invoiceNumber: input.invoice?.number ?? null,
      invoiceDate: input.invoice?.date ?? null,
      invoiceTotalCents: input.invoice?.total?.amountCents ?? null,
      currency: o.currency,
      notes: input.notes ?? null,
      createdBy: actor.userId,
    });
    const lastPrices = new Map<string, number>();
    const content = new Map(
      (
        await ctx.tx
          .select({ id: products.id, quantityPerPackage: products.quantityPerPackage })
          .from(products)
          .where(inArray(products.id, [...new Set(lines.map((l) => l.productId))]))
      ).map((p) => [p.id, Number(p.quantityPerPackage)]),
    );
    for (const l of input.lines) {
      const line = lines.find((x) => x.id === l.lineId)!;
      // Order and receipt lines carry the price of one package; the lot stores the cost of one
      // stock unit (package price ÷ content per package, rounded to the minor unit).
      const priceCents =
        l.unitPrice === undefined || l.unitPrice === null ? line.unitPriceCents : l.unitPrice.amountCents;
      const unitCostCents =
        priceCents === null ? null : costPerStockUnit(priceCents, content.get(line.productId)!);
      const got = await receiveIntoLot(ctx, {
        productId: line.productId,
        code: l.code,
        expiresOn: l.expiresOn,
        packages: l.packages,
        quantity: l.quantity,
        locationId: l.locationId ?? null,
        unitCost: unitCostCents === null ? null : { amountCents: unitCostCents, currency: o.currency },
        supplierId: o.supplierId,
        purchaseOrderId: o.id,
        notes: input.invoice?.number ? `NF ${input.invoice.number}` : null,
      });
      await ctx.tx
        .insert(purchaseReceiptLines)
        .values({
          id: newId(),
          organizationId: orgId,
          receiptId,
          orderLineId: line.id,
          productId: line.productId,
          lotId: got.lot.id,
          packages: l.packages,
          quantity: String(got.quantity),
          unitPriceCents: priceCents,
          currency: o.currency,
          createdBy: actor.userId,
        });
      if (priceCents !== null) lastPrices.set(line.productId, priceCents);
    }
    for (const [lineId, packages] of receiving) {
      await ctx.tx
        .update(purchaseOrderLines)
        .set({ packagesReceived: sql`${purchaseOrderLines.packagesReceived} + ${packages}` })
        .where(eq(purchaseOrderLines.id, lineId));
    }
    // The supplier's last price per product (what was actually paid).
    for (const [productId, cents] of lastPrices) {
      const [sp] = await ctx.tx
        .select()
        .from(supplierProducts)
        .where(
          and(
            eq(supplierProducts.supplierId, o.supplierId),
            eq(supplierProducts.productId, productId),
            isNull(supplierProducts.deletedAt),
          ),
        )
        .for('update');
      if (sp)
        await ctx.tx
          .update(supplierProducts)
          .set({ lastPriceCents: cents, currency: o.currency, lastPricedAt: now })
          .where(eq(supplierProducts.id, sp.id));
      else
        await ctx.tx
          .insert(supplierProducts)
          .values({
            id: newId(),
            organizationId: orgId,
            supplierId: o.supplierId,
            productId,
            lastPriceCents: cents,
            currency: o.currency,
            lastPricedAt: now,
          });
    }
    const after = await ctx.tx
      .select()
      .from(purchaseOrderLines)
      .where(and(eq(purchaseOrderLines.orderId, o.id), isNull(purchaseOrderLines.deletedAt)));
    const complete = after.every((l) => l.packagesReceived >= l.packagesOrdered);
    const status: PurchaseOrderStatus = complete ? 'received' : 'partially_received';
    const [row] = await ctx.tx
      .update(purchaseOrders)
      .set({ status, receivedAt: complete ? now : null })
      .where(eq(purchaseOrders.id, o.id))
      .returning();
    await ctx.audit({
      action: 'purchasing.orders.receive',
      targetType: 'purchase_order',
      targetId: o.id,
      before: {
        status: o.status,
        received: lines.map((l) => ({ lineId: l.id, packages: l.packagesReceived })),
      },
      after: {
        status,
        receiptId,
        invoiceNumber: input.invoice?.number ?? null,
        invoiceTotalCents: input.invoice?.total?.amountCents ?? null,
        received: after.map((l) => ({ lineId: l.id, packages: l.packagesReceived })),
      },
    });
    return orderDetail(ctx, row!);
  },
});

export const closeOrder = defineAction({
  ...base,
  id: 'purchasing.orders.close',
  method: 'POST',
  path: '/purchasing/orders/{orderId}/close',
  summary: S(
    'Encerrar pedido (recebido ou recebido em parte)',
    'Close an order (received or partly received)',
    'Cerrar pedido (recibido o recibido en parte)',
  ),
  permission: P.ORDER_CANCEL,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ orderId: zId(), reason: zReason().nullish() }),
  output: zOrder,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const o = await loadOrder(ctx, input.orderId, { lock: true });
    if (o.status !== 'received' && o.status !== 'partially_received')
      throw new AppError('invalid_state', { details: { status: o.status } });
    // Closing with packages still pending (the rest will not come) needs a reason.
    if (o.status === 'partially_received' && !input.reason)
      throw new AppError('validation_failed', { details: { fields: { reason: 'validation.required' } } });
    const [row] = await ctx.tx
      .update(purchaseOrders)
      .set({
        status: 'closed',
        closedAt: ctx.services.now(),
        closedBy: actor.userId,
        closeReason: input.reason ?? null,
      })
      .where(eq(purchaseOrders.id, o.id))
      .returning();
    await ctx.audit({
      action: 'purchasing.orders.close',
      targetType: 'purchase_order',
      targetId: o.id,
      reason: input.reason ?? null,
      before: { status: o.status },
      after: { status: 'closed' },
    });
    return orderDetail(ctx, row!);
  },
});

export const cancelOrder = defineAction({
  ...base,
  id: 'purchasing.orders.cancel',
  method: 'POST',
  path: '/purchasing/orders/{orderId}/cancel',
  summary: S('Cancelar pedido de compra', 'Cancel a purchase order', 'Cancelar pedido de compra'),
  permission: P.ORDER_CANCEL,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ orderId: zId(), reason: zReason() }),
  output: zOrder,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const o = await loadOrder(ctx, input.orderId, { lock: true });
    // Once something arrived the order is closed instead (the receipts stay in the history).
    if (o.status !== 'draft' && o.status !== 'sent')
      throw new AppError('invalid_state', { details: { status: o.status } });
    const [row] = await ctx.tx
      .update(purchaseOrders)
      .set({
        status: 'cancelled',
        cancelledAt: ctx.services.now(),
        cancelledBy: actor.userId,
        cancelReason: input.reason,
      })
      .where(eq(purchaseOrders.id, o.id))
      .returning();
    await ctx.audit({
      action: 'purchasing.orders.cancel',
      targetType: 'purchase_order',
      targetId: o.id,
      reason: input.reason,
      before: { status: o.status },
      after: { status: 'cancelled' },
    });
    return orderDetail(ctx, row!);
  },
});

export const archiveOrder = defineAction({
  ...base,
  id: 'purchasing.orders.archive',
  method: 'POST',
  path: '/purchasing/orders/{orderId}/archive',
  summary: S('Arquivar pedido de compra', 'Archive a purchase order', 'Archivar pedido de compra'),
  permission: P.ORDER_CANCEL,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ orderId: zId(), reason: zReason() }),
  output: zOrder,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const o = await loadOrder(ctx, input.orderId, { lock: true });
    // Orders in progress are cancelled or closed first, so nothing pending disappears from the lists.
    if (o.status === 'sent' || o.status === 'partially_received')
      throw new AppError('invalid_state', { details: { status: o.status } });
    const [row] = await ctx.tx
      .update(purchaseOrders)
      .set({ deletedAt: ctx.services.now(), deletedBy: actor.userId, deletionReason: input.reason })
      .where(eq(purchaseOrders.id, o.id))
      .returning();
    await ctx.audit({
      action: 'purchasing.orders.archive',
      targetType: 'purchase_order',
      targetId: o.id,
      reason: input.reason,
      before: { archived: false, status: o.status },
      after: { archived: true },
    });
    return orderDetail(ctx, row!);
  },
});

export const restoreOrder = defineAction({
  ...base,
  id: 'purchasing.orders.restore',
  method: 'POST',
  path: '/purchasing/orders/{orderId}/restore',
  summary: S('Restaurar pedido de compra', 'Restore a purchase order', 'Restaurar pedido de compra'),
  permission: P.ORDER_CANCEL,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ orderId: zId() }),
  output: zOrder,
  handler: async (ctx, input) => {
    const o = await loadOrder(ctx, input.orderId, { includeArchived: true, lock: true });
    if (!o.deletedAt) return orderDetail(ctx, o);
    const [row] = await ctx.tx
      .update(purchaseOrders)
      .set({ deletedAt: null, deletedBy: null, deletionReason: null })
      .where(eq(purchaseOrders.id, o.id))
      .returning();
    await ctx.audit({
      action: 'purchasing.orders.restore',
      targetType: 'purchase_order',
      targetId: o.id,
      before: { archived: true, reason: o.deletionReason },
      after: { archived: false },
    });
    return orderDetail(ctx, row!);
  },
});

export const orderActions = [
  listOrders,
  getOrder,
  createOrder,
  updateOrder,
  sendOrder,
  receiveOrder,
  closeOrder,
  cancelOrder,
  archiveOrder,
  restoreOrder,
];
