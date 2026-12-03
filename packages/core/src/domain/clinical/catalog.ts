import { and, asc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { newId, procedures, products, stockLocations } from '@af/db';
import { defineAction } from '../../actions/define';
import { AppError } from '../../errors';
import { S, iso, okOutput, OK, zId, zIso, zReason } from '../shared';
import { clinicOf, orgOf, unitScope } from './shared';

/** Procedures (the agenda's catalogue, with duration and price) and products (what is applied and stocked). */
const base = { auth: 'session' as const, tenant: 'organization' as const };
const zCurrency = () => z.string().regex(/^[A-Z]{3}$/);
const zQty = () => z.union([z.number(), z.string()]).transform((v, ctx) => {
  const n = typeof v === 'number' ? v : Number(v.replace(',', '.'));
  if (!Number.isFinite(n) || n <= 0 || n > 1e9) {
    ctx.addIssue({ code: 'custom', message: 'validation.quantity' });
    return z.NEVER;
  }
  return Math.round(n * 1000) / 1000;
});
export const PRODUCT_KINDS = ['toxin', 'filler', 'biostimulator', 'hyaluronidase', 'skinbooster', 'anesthetic', 'other'] as const;
export const zProductKind = () => z.enum(PRODUCT_KINDS);
export const zStockUnit = () => z.enum(['U', 'ml', 'vial']);
export { zQty };

// ── Procedures ─────────────────────────────────────────────────────────────────────────
const zProcedure = z.object({
  id: zId(),
  name: z.string(),
  category: z.string(),
  durationMinutes: z.number().int(),
  bufferMinutes: z.number().int(),
  price: z.object({ amountCents: z.number().int(), currency: z.string() }).nullable(),
  consentTemplateKey: z.string().nullable(),
  careProtocolKey: z.string().nullable(),
  color: z.string().nullable(),
  active: z.boolean(),
  createdAt: zIso(),
});
const procedureOut = (p: typeof procedures.$inferSelect) => ({
  id: p.id,
  name: p.name,
  category: p.category,
  durationMinutes: p.durationMinutes,
  bufferMinutes: p.bufferMinutes,
  price: p.priceCents !== null && p.currency ? { amountCents: p.priceCents, currency: p.currency } : null,
  consentTemplateKey: p.consentTemplateKey,
  careProtocolKey: p.careProtocolKey,
  color: p.color,
  active: p.active,
  createdAt: iso(p.createdAt),
});
const zProcedureIn = {
  name: z.string().trim().min(1).max(160),
  category: z.enum(['toxin', 'filler', 'biostimulator', 'skin', 'thread', 'peel', 'laser', 'consultation', 'follow_up', 'other']).default('other'),
  durationMinutes: z.number().int().min(5).max(600).default(60),
  bufferMinutes: z.number().int().min(0).max(240).default(0),
  price: z.object({ amountCents: z.number().int().min(0).max(100_000_000), currency: zCurrency() }).nullish(),
  consentTemplateKey: z.string().max(80).nullish(),
  careProtocolKey: z.string().max(80).nullish(),
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).nullish(),
};

export const listProcedures = defineAction({
  ...base,
  id: 'procedures.list',
  method: 'GET',
  path: '/procedures',
  summary: S('Procedimentos', 'Procedures', 'Procedimientos'),
  tags: ['agenda'],
  permission: 'clinical.procedure.read',
  scope: unitScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ includeInactive: z.coerce.boolean().optional() }),
  output: z.object({ items: z.array(zProcedure) }),
  handler: async (ctx, input) => {
    const rows = await ctx.tx
      .select()
      .from(procedures)
      .where(and(eq(procedures.organizationId, orgOf(ctx)), isNull(procedures.deletedAt), input.includeInactive ? undefined : eq(procedures.active, true)))
      .orderBy(asc(procedures.name));
    return { items: rows.map(procedureOut) };
  },
});

export const createProcedure = defineAction({
  ...base,
  id: 'procedures.create',
  method: 'POST',
  path: '/procedures',
  summary: S('Criar procedimento', 'Create a procedure', 'Crear procedimiento'),
  tags: ['agenda'],
  permission: 'clinical.procedure.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object(zProcedureIn),
  output: zProcedure,
  handler: async (ctx, input) => {
    const [row] = await ctx.tx
      .insert(procedures)
      .values({ id: newId(), organizationId: orgOf(ctx), name: input.name, category: input.category, durationMinutes: input.durationMinutes, bufferMinutes: input.bufferMinutes, priceCents: input.price?.amountCents ?? null, currency: input.price?.currency ?? null, consentTemplateKey: input.consentTemplateKey ?? null, careProtocolKey: input.careProtocolKey ?? null, color: input.color ?? null })
      .returning();
    return procedureOut(row!);
  },
});

export const updateProcedure = defineAction({
  ...base,
  id: 'procedures.update',
  method: 'PATCH',
  path: '/procedures/{procedureId}',
  summary: S('Editar procedimento', 'Edit a procedure', 'Editar procedimiento'),
  tags: ['agenda'],
  permission: 'clinical.procedure.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    procedureId: zId(),
    name: zProcedureIn.name.optional(),
    category: zProcedureIn.category.unwrap().optional(),
    durationMinutes: z.number().int().min(5).max(600).optional(),
    bufferMinutes: z.number().int().min(0).max(240).optional(),
    price: zProcedureIn.price,
    consentTemplateKey: zProcedureIn.consentTemplateKey,
    careProtocolKey: zProcedureIn.careProtocolKey,
    color: zProcedureIn.color,
    active: z.boolean().optional(),
  }),
  output: zProcedure,
  handler: async (ctx, input) => {
    const set: Partial<typeof procedures.$inferInsert> = {};
    for (const k of ['name', 'category', 'durationMinutes', 'bufferMinutes', 'active'] as const) if (input[k] !== undefined) (set as Record<string, unknown>)[k] = input[k];
    for (const k of ['consentTemplateKey', 'careProtocolKey', 'color'] as const) if (input[k] !== undefined) (set as Record<string, unknown>)[k] = input[k] ?? null;
    if (input.price !== undefined) {
      set.priceCents = input.price?.amountCents ?? null;
      set.currency = input.price?.currency ?? null;
    }
    const [row] = await ctx.tx.update(procedures).set(set).where(and(eq(procedures.id, input.procedureId), eq(procedures.organizationId, orgOf(ctx)), isNull(procedures.deletedAt))).returning();
    if (!row) throw new AppError('not_found', { details: { resource: 'procedure' } });
    return procedureOut(row);
  },
});

// ── Products ───────────────────────────────────────────────────────────────────────────
export const zProduct = z.object({
  id: zId(),
  kind: zProductKind(),
  name: z.string(),
  manufacturer: z.string().nullable(),
  registration: z.string().nullable(),
  stockUnit: zStockUnit(),
  quantityPerPackage: z.number(),
  openedStabilityHours: z.number().int().nullable(),
  minStockPackages: z.number().int(),
  reorderPackages: z.number().int(),
  substances: z.array(z.string()),
  active: z.boolean(),
});
export const productOut = (p: typeof products.$inferSelect) => ({
  id: p.id,
  kind: p.kind,
  name: p.name,
  manufacturer: p.manufacturer,
  registration: p.registration,
  stockUnit: p.stockUnit,
  quantityPerPackage: Number(p.quantityPerPackage),
  openedStabilityHours: p.openedStabilityHours,
  minStockPackages: p.minStockPackages,
  reorderPackages: p.reorderPackages,
  substances: p.substances,
  active: p.active,
});
const zProductIn = {
  kind: zProductKind(),
  name: z.string().trim().min(1).max(160),
  manufacturer: z.string().trim().max(120).nullish(),
  registration: z.string().trim().max(60).nullish(),
  stockUnit: zStockUnit(),
  quantityPerPackage: zQty(),
  openedStabilityHours: z.number().int().min(1).max(24 * 365).nullish(),
  minStockPackages: z.number().int().min(0).max(100_000).default(0),
  reorderPackages: z.number().int().min(0).max(100_000).default(0),
  substances: z.array(z.string().regex(/^[a-z][a-z0-9_]*$/)).max(20).default([]),
};

export const listProducts = defineAction({
  ...base,
  id: 'stock.products.list',
  method: 'GET',
  path: '/products',
  summary: S('Produtos', 'Products', 'Productos'),
  tags: ['stock'],
  permission: 'stock.product.read',
  scope: unitScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ kind: zProductKind().optional(), includeInactive: z.coerce.boolean().optional() }),
  output: z.object({ items: z.array(zProduct) }),
  handler: async (ctx, input) => {
    const rows = await ctx.tx
      .select()
      .from(products)
      .where(and(eq(products.organizationId, orgOf(ctx)), isNull(products.deletedAt), input.kind ? eq(products.kind, input.kind) : undefined, input.includeInactive ? undefined : eq(products.active, true)))
      .orderBy(asc(products.kind), asc(products.name));
    return { items: rows.map(productOut) };
  },
});

export const createProduct = defineAction({
  ...base,
  id: 'stock.products.create',
  method: 'POST',
  path: '/products',
  summary: S('Cadastrar produto', 'Register a product', 'Registrar producto'),
  tags: ['stock'],
  permission: 'stock.product.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object(zProductIn),
  output: zProduct,
  handler: async (ctx, input) => {
    const [row] = await ctx.tx
      .insert(products)
      .values({ id: newId(), organizationId: orgOf(ctx), kind: input.kind, name: input.name, manufacturer: input.manufacturer ?? null, registration: input.registration ?? null, stockUnit: input.stockUnit, quantityPerPackage: String(input.quantityPerPackage), openedStabilityHours: input.openedStabilityHours ?? null, minStockPackages: input.minStockPackages, reorderPackages: input.reorderPackages, substances: input.substances })
      .returning();
    return productOut(row!);
  },
});

export const updateProduct = defineAction({
  ...base,
  id: 'stock.products.update',
  method: 'PATCH',
  path: '/products/{productId}',
  summary: S('Editar produto', 'Edit a product', 'Editar producto'),
  tags: ['stock'],
  permission: 'stock.product.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    productId: zId(),
    name: zProductIn.name.optional(),
    manufacturer: zProductIn.manufacturer,
    registration: zProductIn.registration,
    openedStabilityHours: zProductIn.openedStabilityHours,
    minStockPackages: z.number().int().min(0).max(100_000).optional(),
    reorderPackages: z.number().int().min(0).max(100_000).optional(),
    substances: z.array(z.string().regex(/^[a-z][a-z0-9_]*$/)).max(20).optional(),
    active: z.boolean().optional(),
  }),
  output: zProduct,
  handler: async (ctx, input) => {
    const set: Partial<typeof products.$inferInsert> = {};
    for (const k of ['name', 'minStockPackages', 'reorderPackages', 'substances', 'active'] as const) if (input[k] !== undefined) (set as Record<string, unknown>)[k] = input[k];
    for (const k of ['manufacturer', 'registration', 'openedStabilityHours'] as const) if (input[k] !== undefined) (set as Record<string, unknown>)[k] = input[k] ?? null;
    const [row] = await ctx.tx.update(products).set(set).where(and(eq(products.id, input.productId), eq(products.organizationId, orgOf(ctx)), isNull(products.deletedAt))).returning();
    if (!row) throw new AppError('not_found', { details: { resource: 'product' } });
    return productOut(row);
  },
});

// ── Stock locations ────────────────────────────────────────────────────────────────────
const zLocation = z.object({ id: zId(), clinicId: zId(), name: z.string(), refrigerated: z.boolean(), active: z.boolean() });
const locationOut = (l: typeof stockLocations.$inferSelect) => ({ id: l.id, clinicId: l.clinicId, name: l.name, refrigerated: l.refrigerated, active: l.active });

export const listLocations = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'stock.locations.list',
  method: 'GET',
  path: '/stock/locations',
  summary: S('Locais de estoque', 'Stock locations', 'Ubicaciones de stock'),
  tags: ['stock'],
  permission: 'stock.lot.read',
  audit: 'none',
  ai: 'read',
  /** `archived: true` lists the archived locations instead (to restore one). */
  input: z.object({ archived: z.coerce.boolean().optional() }),
  output: z.object({ items: z.array(zLocation.extend({ archivedReason: z.string().nullable() })) }),
  handler: async (ctx, input) => {
    const rows = await ctx.tx
      .select()
      .from(stockLocations)
      .where(and(eq(stockLocations.clinicId, clinicOf(ctx)), input.archived ? isNotNull(stockLocations.deletedAt) : isNull(stockLocations.deletedAt)))
      .orderBy(asc(stockLocations.name));
    return { items: rows.map((l) => ({ ...locationOut(l), archivedReason: l.deletedAt ? l.deletionReason : null })) };
  },
});

export const createLocation = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'stock.locations.create',
  method: 'POST',
  path: '/stock/locations',
  summary: S('Criar local de estoque', 'Create a stock location', 'Crear ubicación de stock'),
  tags: ['stock'],
  permission: 'stock.location.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ name: z.string().trim().min(1).max(120), refrigerated: z.boolean().default(false) }),
  output: zLocation,
  handler: async (ctx, input) => {
    const [row] = await ctx.tx.insert(stockLocations).values({ id: newId(), organizationId: orgOf(ctx), clinicId: clinicOf(ctx), name: input.name, refrigerated: input.refrigerated }).returning();
    return locationOut(row!);
  },
});

export const archiveLocation = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'stock.locations.archive',
  method: 'POST',
  path: '/stock/locations/{locationId}/archive',
  summary: S('Arquivar local de estoque', 'Archive a stock location', 'Archivar ubicación de stock'),
  tags: ['stock'],
  permission: 'stock.location.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ locationId: zId(), reason: zReason() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const inUse = await ctx.tx.execute(sql`select 1 from stock_lots where location_id = ${input.locationId} and status = 'active' and deleted_at is null limit 1`);
    if (inUse.rows.length) throw new AppError('invalid_state', { details: { reason: 'location_has_stock' } });
    const r = await ctx.tx
      .update(stockLocations)
      .set({ deletedAt: ctx.services.now(), deletedBy: ctx.actor?.userId ?? null, deletionReason: input.reason, active: false })
      .where(and(eq(stockLocations.id, input.locationId), eq(stockLocations.clinicId, clinicOf(ctx)), isNull(stockLocations.deletedAt)))
      .returning({ id: stockLocations.id });
    if (!r.length) throw new AppError('not_found', { details: { resource: 'location' } });
    return OK;
  },
});

export const restoreLocation = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'stock.locations.restore',
  method: 'POST',
  path: '/stock/locations/{locationId}/restore',
  summary: S('Restaurar local de estoque', 'Restore a stock location', 'Restaurar ubicación de stock'),
  tags: ['stock'],
  permission: 'stock.location.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ locationId: zId() }),
  output: zLocation,
  handler: async (ctx, input) => {
    const [loc] = await ctx.tx
      .select()
      .from(stockLocations)
      .where(and(eq(stockLocations.id, input.locationId), eq(stockLocations.clinicId, clinicOf(ctx))))
      .for('update');
    if (!loc) throw new AppError('not_found', { details: { resource: 'location' } });
    if (!loc.deletedAt) return locationOut(loc);
    const [row] = await ctx.tx.update(stockLocations).set({ deletedAt: null, deletedBy: null, deletionReason: null, active: true }).where(eq(stockLocations.id, loc.id)).returning();
    await ctx.audit({
      action: 'stock.locations.restore',
      targetType: 'stock_location',
      targetId: loc.id,
      before: { archived: true, reason: loc.deletionReason },
      after: { archived: false },
    });
    return locationOut(row!);
  },
});

export const catalogActions = [listProcedures, createProcedure, updateProcedure, listProducts, createProduct, updateProduct, listLocations, createLocation, archiveLocation, restoreLocation];
