import { and, asc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { encodeCursor, newId, products, supplierProducts, suppliers } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { organizationCurrency } from '../../countries/index';
import { AppError } from '../../errors';
import { normalizePhoneFor } from '../../countries/phone';
import { orgOf, unitScope } from '../clinical/shared';
import {
  OK,
  S,
  okOutput,
  pageLimit,
  partialShape,
  readCursor,
  requireActor,
  zId,
  zPageInput,
  zReason,
} from '../shared';
import { PURCHASING_PERMISSIONS as P } from './permissions';
import { isoN, money, TAGS, zCurrency, zMoney, zMoneyOut } from './shared';

/**
 * Suppliers (shared by the organization's units): contacts, lead time, payment terms, and the products
 * each one supplies with the supplier's code and the last price paid for one sealed package. Suppliers
 * are archived, never deleted, and can be restored.
 */
const base = { auth: 'session' as const, tenant: 'organization' as const, tags: TAGS };

export const zSupplierProduct = z.object({
  id: zId(),
  productId: zId(),
  productName: z.string(),
  productKind: z.string(),
  supplierSku: z.string().nullable(),
  leadTimeDays: z.number().int().nullable(),
  lastPrice: zMoneyOut.nullable(),
  lastPricedAt: z.string().nullable(),
  preferred: z.boolean(),
});

export const zSupplier = z.object({
  id: zId(),
  name: z.string(),
  legalName: z.string().nullable(),
  taxId: z.string().nullable(),
  country: z.string(),
  contactName: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  whatsapp: z.boolean(),
  website: z.string().nullable(),
  leadTimeDays: z.number().int(),
  paymentTerms: z.string().nullable(),
  minOrder: zMoneyOut.nullable(),
  currency: z.string(),
  notes: z.string().nullable(),
  active: z.boolean(),
  archived: z.boolean(),
  archivedReason: z.string().nullable(),
  productCount: z.number().int(),
});

type SupplierRow = typeof suppliers.$inferSelect;

const supplierOut = (s: SupplierRow, productCount: number) => ({
  id: s.id,
  name: s.name,
  legalName: s.legalName,
  taxId: s.taxId,
  country: s.country,
  contactName: s.contactName,
  email: s.email,
  phone: s.phone,
  whatsapp: s.whatsapp,
  website: s.website,
  leadTimeDays: s.leadTimeDays,
  paymentTerms: s.paymentTerms,
  minOrder: money(s.minOrderCents, s.currency),
  currency: s.currency,
  notes: s.notes,
  active: s.active,
  archived: s.deletedAt !== null,
  archivedReason: s.deletionReason,
  productCount,
});

const audited = (s: SupplierRow) => ({
  name: s.name,
  taxId: s.taxId,
  email: s.email,
  phone: s.phone,
  leadTimeDays: s.leadTimeDays,
  paymentTerms: s.paymentTerms,
  minOrderCents: s.minOrderCents,
  currency: s.currency,
  active: s.active,
});

const zSupplierIn = {
  name: z.string().trim().min(1).max(160),
  legalName: z.string().trim().max(200).nullish(),
  taxId: z
    .string()
    .trim()
    .max(60)
    .transform((v) => v.replace(/[^0-9A-Za-z]/g, ''))
    .refine((v) => v.length <= 40, 'validation.tax_id')
    .nullish(),
  country: z
    .string()
    .regex(/^[A-Z]{2}$/)
    .optional(),
  contactName: z.string().trim().max(160).nullish(),
  email: z.email().max(254).nullish(),
  phone: z.string().trim().max(40).nullish(),
  whatsapp: z.boolean().optional(),
  website: z.string().trim().max(300).nullish(),
  leadTimeDays: z.number().int().min(0).max(365).optional(),
  paymentTerms: z.string().trim().max(200).nullish(),
  minOrder: zMoney().nullish(),
  currency: zCurrency().optional(),
  notes: z.string().trim().max(2000).nullish(),
  active: z.boolean().optional(),
};

/** E.164 for a phone typed in any local format (the organization's country by default). */
function phoneOf(value: string | null | undefined, country: string): string | null {
  if (!value) return null;
  const e164 = normalizePhoneFor(value, country);
  if (!e164) throw new AppError('validation_failed', { details: { fields: { phone: 'validation.phone' } } });
  return e164;
}

async function productCounts(ctx: ActionContext, ids: string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const r = await ctx.tx.execute<{ supplier_id: string; n: number }>(
    sql`select supplier_id, count(*)::int as n from supplier_products where supplier_id in ${sql`(${sql.join(
      ids.map((i) => sql`${i}::uuid`),
      sql`, `,
    )})`} and deleted_at is null group by supplier_id`,
  );
  return new Map(r.rows.map((x) => [x.supplier_id, Number(x.n)]));
}

export async function loadSupplier(
  ctx: ActionContext,
  supplierId: string,
  opts: { includeArchived?: boolean; lock?: boolean } = {},
): Promise<SupplierRow> {
  const q = ctx.tx
    .select()
    .from(suppliers)
    .where(
      and(
        eq(suppliers.id, supplierId),
        eq(suppliers.organizationId, orgOf(ctx)),
        opts.includeArchived ? undefined : isNull(suppliers.deletedAt),
      ),
    );
  const [s] = opts.lock ? await q.for('update') : await q;
  if (!s) throw new AppError('not_found', { details: { resource: 'supplier' } });
  return s;
}

export const listSuppliers = defineAction({
  ...base,
  id: 'purchasing.suppliers.list',
  method: 'GET',
  path: '/purchasing/suppliers',
  summary: S('Fornecedores', 'Suppliers', 'Proveedores'),
  permission: P.SUPPLIER_READ,
  scope: unitScope,
  audit: 'none',
  ai: 'read',
  input: z.object({
    ...zPageInput,
    q: z.string().trim().max(160).optional(),
    archived: z.coerce.boolean().optional(),
    productId: zId().optional(),
  }),
  output: z.object({
    items: z.array(
      zSupplier.extend({
        /** With `productId`: what this supplier offers for that product. */
        offer: z
          .object({
            lastPrice: zMoneyOut.nullable(),
            lastPricedAt: z.string().nullable(),
            leadTimeDays: z.number().int().nullable(),
            preferred: z.boolean(),
          })
          .nullable(),
      }),
    ),
    nextCursor: z.string().nullable(),
  }),
  handler: async (ctx, input) => {
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const rows = await ctx.tx
      .select()
      .from(suppliers)
      .where(
        and(
          eq(suppliers.organizationId, orgOf(ctx)),
          input.archived ? isNotNull(suppliers.deletedAt) : isNull(suppliers.deletedAt),
          input.q
            ? sql`lower(${suppliers.name}) like ${`%${input.q.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`}`
            : undefined,
          input.productId
            ? sql`exists (select 1 from supplier_products sp where sp.supplier_id = ${suppliers.id} and sp.product_id = ${input.productId} and sp.deleted_at is null)`
            : undefined,
          cursor
            ? sql`(lower(${suppliers.name}), ${suppliers.id}) > (${cursor[0]}, ${cursor[1]}::uuid)`
            : undefined,
        ),
      )
      .orderBy(sql`lower(${suppliers.name})`, asc(suppliers.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const counts = await productCounts(
      ctx,
      page.map((s) => s.id),
    );
    const offers = new Map<string, typeof supplierProducts.$inferSelect>();
    if (input.productId && page.length) {
      const rows = await ctx.tx
        .select()
        .from(supplierProducts)
        .where(
          and(
            inArray(
              supplierProducts.supplierId,
              page.map((s) => s.id),
            ),
            eq(supplierProducts.productId, input.productId),
            isNull(supplierProducts.deletedAt),
          ),
        );
      for (const r of rows) offers.set(r.supplierId, r);
    }
    const offerOut = (id: string) => {
      const o = offers.get(id);
      return o
        ? {
            lastPrice: money(o.lastPriceCents, o.currency),
            lastPricedAt: isoN(o.lastPricedAt),
            leadTimeDays: o.leadTimeDays,
            preferred: o.preferred,
          }
        : null;
    };
    const last = page[page.length - 1];
    return {
      items: page.map((s) => ({ ...supplierOut(s, counts.get(s.id) ?? 0), offer: offerOut(s.id) })),
      nextCursor: rows.length > limit && last ? encodeCursor([last.name.toLowerCase(), last.id]) : null,
    };
  },
});

async function supplierProductsOf(ctx: ActionContext, supplierId: string) {
  const rows = await ctx.tx
    .select({ sp: supplierProducts, name: products.name, kind: products.kind })
    .from(supplierProducts)
    .innerJoin(products, eq(products.id, supplierProducts.productId))
    .where(and(eq(supplierProducts.supplierId, supplierId), isNull(supplierProducts.deletedAt)))
    .orderBy(asc(products.name));
  return rows.map(({ sp, name, kind }) => ({
    id: sp.id,
    productId: sp.productId,
    productName: name,
    productKind: kind,
    supplierSku: sp.supplierSku,
    leadTimeDays: sp.leadTimeDays,
    lastPrice: money(sp.lastPriceCents, sp.currency),
    lastPricedAt: isoN(sp.lastPricedAt),
    preferred: sp.preferred,
  }));
}

const zSupplierDetail = zSupplier.extend({ products: z.array(zSupplierProduct) });

export const getSupplier = defineAction({
  ...base,
  id: 'purchasing.suppliers.get',
  method: 'GET',
  path: '/purchasing/suppliers/{supplierId}',
  summary: S(
    'Fornecedor e produtos que fornece',
    'Supplier and the products it supplies',
    'Proveedor y los productos que provee',
  ),
  permission: P.SUPPLIER_READ,
  scope: unitScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ supplierId: zId() }),
  output: zSupplierDetail,
  handler: async (ctx, input) => {
    const s = await loadSupplier(ctx, input.supplierId, { includeArchived: true });
    const items = await supplierProductsOf(ctx, s.id);
    return { ...supplierOut(s, items.length), products: items };
  },
});

export const createSupplier = defineAction({
  ...base,
  id: 'purchasing.suppliers.create',
  method: 'POST',
  path: '/purchasing/suppliers',
  summary: S('Cadastrar fornecedor', 'Register a supplier', 'Registrar proveedor'),
  permission: P.SUPPLIER_MANAGE,
  audit: 'mutation',
  ai: 'propose',
  input: z.object(zSupplierIn),
  output: zSupplierDetail,
  handler: async (ctx, input) => {
    const orgId = orgOf(ctx);
    const currency = input.currency ?? (await organizationCurrency(ctx.tx, orgId));
    const country = input.country ?? 'BR';
    if (input.minOrder && input.minOrder.currency !== currency)
      throw new AppError('currency_mismatch', { details: { fields: { minOrder: 'currency' } } });
    const [row] = await ctx.tx
      .insert(suppliers)
      .values({
        id: newId(),
        organizationId: orgId,
        name: input.name,
        legalName: input.legalName ?? null,
        taxId: input.taxId || null,
        country,
        contactName: input.contactName ?? null,
        email: input.email ?? null,
        phone: phoneOf(input.phone, country),
        whatsapp: input.whatsapp ?? false,
        website: input.website ?? null,
        leadTimeDays: input.leadTimeDays ?? 7,
        paymentTerms: input.paymentTerms ?? null,
        minOrderCents: input.minOrder?.amountCents ?? null,
        currency,
        notes: input.notes ?? null,
        active: input.active ?? true,
      })
      .returning();
    await ctx.audit({
      action: 'purchasing.suppliers.create',
      targetType: 'supplier',
      targetId: row!.id,
      after: audited(row!),
    });
    return { ...supplierOut(row!, 0), products: [] };
  },
});

export const updateSupplier = defineAction({
  ...base,
  id: 'purchasing.suppliers.update',
  method: 'PATCH',
  path: '/purchasing/suppliers/{supplierId}',
  summary: S('Editar fornecedor', 'Edit a supplier', 'Editar proveedor'),
  permission: P.SUPPLIER_MANAGE,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ supplierId: zId(), ...partialShape(zSupplierIn) }),
  output: zSupplierDetail,
  handler: async (ctx, input) => {
    const s = await loadSupplier(ctx, input.supplierId, { lock: true });
    const set: Partial<typeof suppliers.$inferInsert> = {};
    if (input.name !== undefined) set.name = input.name;
    for (const k of ['legalName', 'contactName', 'email', 'website', 'paymentTerms', 'notes'] as const)
      if (input[k] !== undefined) set[k] = input[k] ?? null;
    if (input.taxId !== undefined) set.taxId = input.taxId || null;
    if (input.country !== undefined) set.country = input.country;
    if (input.whatsapp !== undefined) set.whatsapp = input.whatsapp;
    if (input.leadTimeDays !== undefined) set.leadTimeDays = input.leadTimeDays;
    if (input.active !== undefined) set.active = input.active;
    if (input.currency !== undefined) set.currency = input.currency;
    if (input.phone !== undefined) set.phone = phoneOf(input.phone, set.country ?? s.country);
    if (input.minOrder !== undefined) {
      if (input.minOrder && input.minOrder.currency !== (set.currency ?? s.currency))
        throw new AppError('currency_mismatch', { details: { fields: { minOrder: 'currency' } } });
      set.minOrderCents = input.minOrder?.amountCents ?? null;
    }
    const [row] = await ctx.tx.update(suppliers).set(set).where(eq(suppliers.id, s.id)).returning();
    await ctx.audit({
      action: 'purchasing.suppliers.update',
      targetType: 'supplier',
      targetId: s.id,
      before: audited(s),
      after: audited(row!),
    });
    const items = await supplierProductsOf(ctx, s.id);
    return { ...supplierOut(row!, items.length), products: items };
  },
});

export const archiveSupplier = defineAction({
  ...base,
  id: 'purchasing.suppliers.archive',
  method: 'POST',
  path: '/purchasing/suppliers/{supplierId}/archive',
  summary: S('Arquivar fornecedor', 'Archive a supplier', 'Archivar proveedor'),
  permission: P.SUPPLIER_MANAGE,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ supplierId: zId(), reason: zReason() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const s = await loadSupplier(ctx, input.supplierId, { lock: true });
    const open = await ctx.tx.execute(
      sql`select 1 from purchase_orders where supplier_id = ${s.id} and status in ('draft', 'sent', 'partially_received') and deleted_at is null limit 1`,
    );
    if (open.rows.length)
      throw new AppError('invalid_state', { details: { reason: 'supplier_has_open_orders' } });
    await ctx.tx
      .update(suppliers)
      .set({ deletedAt: ctx.services.now(), deletedBy: actor.userId, deletionReason: input.reason })
      .where(eq(suppliers.id, s.id));
    await ctx.audit({
      action: 'purchasing.suppliers.archive',
      targetType: 'supplier',
      targetId: s.id,
      reason: input.reason,
      before: { archived: false },
      after: { archived: true },
    });
    return OK;
  },
});

export const restoreSupplier = defineAction({
  ...base,
  id: 'purchasing.suppliers.restore',
  method: 'POST',
  path: '/purchasing/suppliers/{supplierId}/restore',
  summary: S('Restaurar fornecedor', 'Restore a supplier', 'Restaurar proveedor'),
  permission: P.SUPPLIER_MANAGE,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ supplierId: zId() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const s = await loadSupplier(ctx, input.supplierId, { includeArchived: true, lock: true });
    if (!s.deletedAt) return OK;
    const [dup] = await ctx.tx
      .select({ id: suppliers.id })
      .from(suppliers)
      .where(
        and(
          eq(suppliers.organizationId, s.organizationId),
          sql`lower(${suppliers.name}) = ${s.name.toLowerCase()}`,
          isNull(suppliers.deletedAt),
        ),
      );
    if (dup) throw new AppError('already_exists', { details: { resource: 'supplier', supplierId: dup.id } });
    await ctx.tx
      .update(suppliers)
      .set({ deletedAt: null, deletedBy: null, deletionReason: null })
      .where(eq(suppliers.id, s.id));
    await ctx.audit({
      action: 'purchasing.suppliers.restore',
      targetType: 'supplier',
      targetId: s.id,
      before: { archived: true, reason: s.deletionReason },
      after: { archived: false },
    });
    return OK;
  },
});

export const setSupplierProduct = defineAction({
  ...base,
  id: 'purchasing.suppliers.products.set',
  method: 'PUT',
  path: '/purchasing/suppliers/{supplierId}/products/{productId}',
  summary: S(
    'Produto fornecido: código, prazo e último preço',
    'Supplied product: code, lead time and last price',
    'Producto provisto: código, plazo y último precio',
  ),
  permission: P.SUPPLIER_MANAGE,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({
    supplierId: zId(),
    productId: zId(),
    supplierSku: z.string().trim().max(80).nullish(),
    leadTimeDays: z.number().int().min(0).max(365).nullish(),
    /** Price of one sealed package. */
    lastPrice: zMoney().nullish(),
    preferred: z.boolean().optional(),
  }),
  output: zSupplierProduct,
  handler: async (ctx, input) => {
    const s = await loadSupplier(ctx, input.supplierId);
    const [product] = await ctx.tx
      .select()
      .from(products)
      .where(
        and(
          eq(products.id, input.productId),
          eq(products.organizationId, s.organizationId),
          isNull(products.deletedAt),
        ),
      );
    if (!product) throw new AppError('not_found', { details: { resource: 'product' } });
    // Prices are kept in the supplier's currency (the currency its orders are placed in).
    if (input.lastPrice && input.lastPrice.currency !== s.currency)
      throw new AppError('currency_mismatch', {
        details: { fields: { lastPrice: 'currency' }, currency: s.currency },
      });
    const [existing] = await ctx.tx
      .select()
      .from(supplierProducts)
      .where(
        and(
          eq(supplierProducts.supplierId, s.id),
          eq(supplierProducts.productId, product.id),
          isNull(supplierProducts.deletedAt),
        ),
      )
      .for('update');
    const now = ctx.services.now();
    const values = {
      supplierSku: input.supplierSku === undefined ? (existing?.supplierSku ?? null) : input.supplierSku,
      leadTimeDays: input.leadTimeDays === undefined ? (existing?.leadTimeDays ?? null) : input.leadTimeDays,
      lastPriceCents:
        input.lastPrice === undefined
          ? (existing?.lastPriceCents ?? null)
          : (input.lastPrice?.amountCents ?? null),
      currency:
        input.lastPrice === undefined ? (existing?.currency ?? null) : (input.lastPrice?.currency ?? null),
      lastPricedAt:
        input.lastPrice === undefined ? (existing?.lastPricedAt ?? null) : input.lastPrice ? now : null,
      preferred: input.preferred ?? existing?.preferred ?? false,
    };
    // Only one preferred supplier per product.
    if (values.preferred)
      await ctx.tx
        .update(supplierProducts)
        .set({ preferred: false })
        .where(
          and(
            eq(supplierProducts.productId, product.id),
            eq(supplierProducts.preferred, true),
            isNull(supplierProducts.deletedAt),
            sql`${supplierProducts.supplierId} <> ${s.id}`,
          ),
        );
    const [row] = existing
      ? await ctx.tx
          .update(supplierProducts)
          .set(values)
          .where(eq(supplierProducts.id, existing.id))
          .returning()
      : await ctx.tx
          .insert(supplierProducts)
          .values({
            id: newId(),
            organizationId: s.organizationId,
            supplierId: s.id,
            productId: product.id,
            ...values,
          })
          .returning();
    await ctx.audit({
      action: 'purchasing.suppliers.products.set',
      targetType: 'supplier_product',
      targetId: row!.id,
      before: existing
        ? {
            supplierSku: existing.supplierSku,
            leadTimeDays: existing.leadTimeDays,
            lastPriceCents: existing.lastPriceCents,
            currency: existing.currency,
            preferred: existing.preferred,
          }
        : null,
      after: {
        supplierId: s.id,
        productId: product.id,
        supplierSku: row!.supplierSku,
        leadTimeDays: row!.leadTimeDays,
        lastPriceCents: row!.lastPriceCents,
        currency: row!.currency,
        preferred: row!.preferred,
      },
    });
    return {
      id: row!.id,
      productId: product.id,
      productName: product.name,
      productKind: product.kind,
      supplierSku: row!.supplierSku,
      leadTimeDays: row!.leadTimeDays,
      lastPrice: money(row!.lastPriceCents, row!.currency),
      lastPricedAt: isoN(row!.lastPricedAt),
      preferred: row!.preferred,
    };
  },
});

export const removeSupplierProduct = defineAction({
  ...base,
  id: 'purchasing.suppliers.products.remove',
  method: 'POST',
  path: '/purchasing/suppliers/{supplierId}/products/{productId}/remove',
  summary: S(
    'Deixar de comprar um produto deste fornecedor',
    'Stop buying a product from this supplier',
    'Dejar de comprar un producto a este proveedor',
  ),
  permission: P.SUPPLIER_MANAGE,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ supplierId: zId(), productId: zId(), reason: zReason() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const s = await loadSupplier(ctx, input.supplierId);
    const r = await ctx.tx
      .update(supplierProducts)
      .set({
        deletedAt: ctx.services.now(),
        deletedBy: actor.userId,
        deletionReason: input.reason,
        preferred: false,
      })
      .where(
        and(
          eq(supplierProducts.supplierId, s.id),
          eq(supplierProducts.productId, input.productId),
          isNull(supplierProducts.deletedAt),
        ),
      )
      .returning({ id: supplierProducts.id });
    if (!r.length) throw new AppError('not_found', { details: { resource: 'supplier_product' } });
    await ctx.audit({
      action: 'purchasing.suppliers.products.remove',
      targetType: 'supplier_product',
      targetId: r[0]!.id,
      reason: input.reason,
      before: { supplierId: s.id, productId: input.productId },
    });
    return OK;
  },
});

export const supplierActions = [
  listSuppliers,
  getSupplier,
  createSupplier,
  updateSupplier,
  archiveSupplier,
  restoreSupplier,
  setSupplierProduct,
  removeSupplierProduct,
];
