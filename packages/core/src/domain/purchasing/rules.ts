import { and, asc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { newId, products, stockLocations, stockReorderRules, stockSettings, suppliers } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { productOut, zProduct } from '../clinical/catalog';
import { requestStockCheck } from '../clinical/stock';
import { clinicOf, orgOf, unitScope } from '../clinical/shared';
import { organizationCurrency } from '../../countries/index';
import { holdersAt } from '../emergency/people';
import { OK, S, okOutput, requireActor, zId, zReason } from '../shared';
import { PURCHASING_PERMISSIONS as P } from './permissions';
import { DEFAULT_SETTINGS, loadSettings, TAGS } from './shared';

/**
 * Reorder rules (minimum, reorder point and target per product, for the whole unit or one stock
 * location), the unit's stock settings (the named person responsible for hyaluronidase, escalation,
 * expiry thresholds, forecast parameters) and archiving products of the catalog.
 */
const unit = { auth: 'session' as const, tenant: 'clinic' as const, tags: TAGS };

const zRule = z.object({
  id: zId(),
  productId: zId(),
  productName: z.string(),
  productKind: z.string(),
  locationId: zId().nullable(),
  locationName: z.string().nullable(),
  minPackages: z.number().int(),
  reorderPointPackages: z.number().int(),
  targetPackages: z.number().int().nullable(),
  preferredSupplierId: zId().nullable(),
  archived: z.boolean(),
});

type RuleRow = typeof stockReorderRules.$inferSelect;

async function rulesOut(ctx: ActionContext, rows: RuleRow[]) {
  const prods = await ctx.tx
    .select({ id: products.id, name: products.name, kind: products.kind })
    .from(products)
    .where(eq(products.organizationId, orgOf(ctx)));
  const locs = await ctx.tx
    .select({ id: stockLocations.id, name: stockLocations.name })
    .from(stockLocations)
    .where(eq(stockLocations.clinicId, clinicOf(ctx)));
  return rows.map((r) => {
    const p = prods.find((x) => x.id === r.productId);
    return {
      id: r.id,
      productId: r.productId,
      productName: p?.name ?? '',
      productKind: p?.kind ?? 'other',
      locationId: r.locationId,
      locationName: r.locationId ? (locs.find((l) => l.id === r.locationId)?.name ?? null) : null,
      minPackages: r.minPackages,
      reorderPointPackages: r.reorderPointPackages,
      targetPackages: r.targetPackages,
      preferredSupplierId: r.preferredSupplierId,
      archived: r.deletedAt !== null,
    };
  });
}

const ruleAudit = (r: RuleRow) => ({
  productId: r.productId,
  locationId: r.locationId,
  minPackages: r.minPackages,
  reorderPointPackages: r.reorderPointPackages,
  targetPackages: r.targetPackages,
  preferredSupplierId: r.preferredSupplierId,
});

export const listRules = defineAction({
  ...unit,
  id: 'stock.rules.list',
  method: 'GET',
  path: '/stock/rules',
  summary: S(
    'Estoque mínimo e ponto de reposição',
    'Minimum stock and reorder points',
    'Stock mínimo y punto de reposición',
  ),
  permission: 'stock.lot.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ productId: zId().optional(), archived: z.coerce.boolean().optional() }),
  output: z.object({ items: z.array(zRule) }),
  handler: async (ctx, input) => {
    const rows = await ctx.tx
      .select()
      .from(stockReorderRules)
      .where(
        and(
          eq(stockReorderRules.clinicId, clinicOf(ctx)),
          input.archived ? isNotNull(stockReorderRules.deletedAt) : isNull(stockReorderRules.deletedAt),
          input.productId ? eq(stockReorderRules.productId, input.productId) : undefined,
        ),
      )
      .orderBy(asc(stockReorderRules.productId), asc(stockReorderRules.createdAt))
      .limit(2000);
    return { items: await rulesOut(ctx, rows) };
  },
});

export const setRule = defineAction({
  ...unit,
  id: 'stock.rules.set',
  method: 'PUT',
  path: '/stock/rules',
  summary: S(
    'Definir mínimo e ponto de reposição de um produto',
    'Set a product’s minimum and reorder point',
    'Definir mínimo y punto de reposición de un producto',
  ),
  permission: P.RULE_MANAGE,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({
    productId: zId(),
    locationId: zId().nullish(),
    minPackages: z.number().int().min(0).max(100_000),
    reorderPointPackages: z.number().int().min(0).max(100_000),
    targetPackages: z.number().int().min(1).max(100_000).nullish(),
    preferredSupplierId: zId().nullish(),
  }),
  output: zRule,
  handler: async (ctx, input) => {
    const clinicId = clinicOf(ctx);
    const orgId = orgOf(ctx);
    if (input.reorderPointPackages < input.minPackages)
      throw new AppError('validation_failed', {
        details: { fields: { reorderPointPackages: 'below_minimum' } },
      });
    if (
      input.targetPackages !== null &&
      input.targetPackages !== undefined &&
      input.targetPackages < input.reorderPointPackages
    )
      throw new AppError('validation_failed', {
        details: { fields: { targetPackages: 'below_reorder_point' } },
      });
    const [product] = await ctx.tx
      .select()
      .from(products)
      .where(
        and(eq(products.id, input.productId), eq(products.organizationId, orgId), isNull(products.deletedAt)),
      );
    if (!product) throw new AppError('not_found', { details: { resource: 'product' } });
    if (input.locationId) {
      const [loc] = await ctx.tx
        .select({ id: stockLocations.id })
        .from(stockLocations)
        .where(
          and(
            eq(stockLocations.id, input.locationId),
            eq(stockLocations.clinicId, clinicId),
            isNull(stockLocations.deletedAt),
          ),
        );
      if (!loc) throw new AppError('not_found', { details: { resource: 'location' } });
    }
    if (input.preferredSupplierId) {
      const [s] = await ctx.tx
        .select({ id: suppliers.id })
        .from(suppliers)
        .where(
          and(
            eq(suppliers.id, input.preferredSupplierId),
            eq(suppliers.organizationId, orgId),
            isNull(suppliers.deletedAt),
          ),
        );
      if (!s) throw new AppError('not_found', { details: { resource: 'supplier' } });
    }
    const [existing] = await ctx.tx
      .select()
      .from(stockReorderRules)
      .where(
        and(
          eq(stockReorderRules.clinicId, clinicId),
          eq(stockReorderRules.productId, product.id),
          input.locationId
            ? eq(stockReorderRules.locationId, input.locationId)
            : isNull(stockReorderRules.locationId),
          isNull(stockReorderRules.deletedAt),
        ),
      )
      .for('update');
    const values = {
      minPackages: input.minPackages,
      reorderPointPackages: input.reorderPointPackages,
      targetPackages: input.targetPackages ?? null,
      preferredSupplierId: input.preferredSupplierId ?? null,
    };
    const [row] = existing
      ? await ctx.tx
          .update(stockReorderRules)
          .set(values)
          .where(eq(stockReorderRules.id, existing.id))
          .returning()
      : await ctx.tx
          .insert(stockReorderRules)
          .values({
            id: newId(),
            organizationId: orgId,
            clinicId,
            productId: product.id,
            locationId: input.locationId ?? null,
            ...values,
          })
          .returning();
    await ctx.audit({
      action: 'stock.rules.set',
      targetType: 'stock_reorder_rule',
      targetId: row!.id,
      before: existing ? ruleAudit(existing) : null,
      after: ruleAudit(row!),
    });
    requestStockCheck(ctx, orgOf(ctx), clinicOf(ctx));
    return (await rulesOut(ctx, [row!]))[0]!;
  },
});

export const removeRule = defineAction({
  ...unit,
  id: 'stock.rules.remove',
  method: 'POST',
  path: '/stock/rules/{ruleId}/remove',
  summary: S(
    'Remover regra de reposição (volta ao padrão do produto)',
    'Remove a reorder rule (back to the product default)',
    'Quitar regla de reposición (vuelve al valor del producto)',
  ),
  permission: P.RULE_MANAGE,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ ruleId: zId(), reason: zReason() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const [r] = await ctx.tx
      .select()
      .from(stockReorderRules)
      .where(
        and(
          eq(stockReorderRules.id, input.ruleId),
          eq(stockReorderRules.clinicId, clinicOf(ctx)),
          isNull(stockReorderRules.deletedAt),
        ),
      )
      .for('update');
    if (!r) throw new AppError('not_found', { details: { resource: 'stock_reorder_rule' } });
    await ctx.tx
      .update(stockReorderRules)
      .set({ deletedAt: ctx.services.now(), deletedBy: actor.userId, deletionReason: input.reason })
      .where(eq(stockReorderRules.id, r.id));
    await ctx.audit({
      action: 'stock.rules.remove',
      targetType: 'stock_reorder_rule',
      targetId: r.id,
      reason: input.reason,
      before: ruleAudit(r),
    });
    requestStockCheck(ctx, orgOf(ctx), clinicOf(ctx));
    return OK;
  },
});

export const restoreRule = defineAction({
  ...unit,
  id: 'stock.rules.restore',
  method: 'POST',
  path: '/stock/rules/{ruleId}/restore',
  summary: S('Restaurar regra de reposição', 'Restore a reorder rule', 'Restaurar regla de reposición'),
  permission: P.RULE_MANAGE,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ ruleId: zId() }),
  output: zRule,
  handler: async (ctx, input) => {
    const [r] = await ctx.tx
      .select()
      .from(stockReorderRules)
      .where(and(eq(stockReorderRules.id, input.ruleId), eq(stockReorderRules.clinicId, clinicOf(ctx))))
      .for('update');
    if (!r) throw new AppError('not_found', { details: { resource: 'stock_reorder_rule' } });
    if (!r.deletedAt) return (await rulesOut(ctx, [r]))[0]!;
    const [dup] = await ctx.tx
      .select({ id: stockReorderRules.id })
      .from(stockReorderRules)
      .where(
        and(
          eq(stockReorderRules.clinicId, r.clinicId),
          eq(stockReorderRules.productId, r.productId),
          r.locationId
            ? eq(stockReorderRules.locationId, r.locationId)
            : isNull(stockReorderRules.locationId),
          isNull(stockReorderRules.deletedAt),
        ),
      );
    if (dup)
      throw new AppError('already_exists', { details: { resource: 'stock_reorder_rule', ruleId: dup.id } });
    const [row] = await ctx.tx
      .update(stockReorderRules)
      .set({ deletedAt: null, deletedBy: null, deletionReason: null })
      .where(eq(stockReorderRules.id, r.id))
      .returning();
    await ctx.audit({
      action: 'stock.rules.restore',
      targetType: 'stock_reorder_rule',
      targetId: r.id,
      before: { archived: true, reason: r.deletionReason },
      after: ruleAudit(row!),
    });
    requestStockCheck(ctx, orgOf(ctx), clinicOf(ctx));
    return (await rulesOut(ctx, [row!]))[0]!;
  },
});

// ── Settings ─────────────────────────────────────────────────────────────────────────
const zSettings = z.object({
  hyaluronidaseGuardian: z.object({ id: zId(), name: z.string() }).nullable(),
  escalationMinutes: z.number().int(),
  expiryAlertDays: z.array(z.number().int()),
  forecastWindowDays: z.number().int(),
  safetyDays: z.number().int(),
  reviewDays: z.number().int(),
  defaultLeadTimeDays: z.number().int(),
  /** People who handle stock alerts in this unit (who may be named responsible). */
  candidates: z.array(z.object({ id: zId(), name: z.string() })),
  saved: z.boolean(),
  /** The organization's currency (the default for costs typed in this unit). */
  currency: z.string(),
});

async function settingsOut(ctx: ActionContext) {
  const clinicId = clinicOf(ctx);
  const s = await loadSettings(ctx.tx, clinicId);
  const candidates = await holdersAt(ctx.tx, orgOf(ctx), clinicId, P.ALERT_MANAGE);
  const guardian = s.hyaluronidaseGuardianId
    ? (
        await ctx.tx.execute<{ id: string; display_name: string }>(
          sql`select id, display_name from users where id = ${s.hyaluronidaseGuardianId}`,
        )
      ).rows[0]
    : undefined;
  return {
    hyaluronidaseGuardian: guardian ? { id: guardian.id, name: guardian.display_name } : null,
    escalationMinutes: s.escalationMinutes,
    expiryAlertDays: s.expiryAlertDays,
    forecastWindowDays: s.forecastWindowDays,
    safetyDays: s.safetyDays,
    reviewDays: s.reviewDays,
    defaultLeadTimeDays: s.defaultLeadTimeDays,
    candidates: candidates.map((c) => ({ id: c.id, name: c.displayName })),
    saved: s.id !== null,
    currency: await organizationCurrency(ctx.tx, orgOf(ctx)),
  };
}

export const getSettings = defineAction({
  ...unit,
  id: 'stock.settings.get',
  method: 'GET',
  path: '/stock/settings',
  summary: S(
    'Configurações de estoque da unidade',
    'Stock settings of the unit',
    'Configuración de stock de la unidad',
  ),
  permission: P.ALERT_READ,
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: zSettings,
  handler: async (ctx) => settingsOut(ctx),
});

export const updateSettings = defineAction({
  ...unit,
  id: 'stock.settings.update',
  method: 'PATCH',
  path: '/stock/settings',
  summary: S(
    'Configurar o estoque da unidade',
    'Configure the unit’s stock',
    'Configurar el stock de la unidad',
  ),
  permission: P.SETTINGS_MANAGE,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    hyaluronidaseGuardianId: zId().nullish(),
    escalationMinutes: z.number().int().min(5).max(1440).optional(),
    expiryAlertDays: z.array(z.number().int().min(1).max(365)).min(1).max(6).optional(),
    forecastWindowDays: z.number().int().min(14).max(365).optional(),
    safetyDays: z.number().int().min(0).max(90).optional(),
    reviewDays: z.number().int().min(7).max(180).optional(),
    defaultLeadTimeDays: z.number().int().min(0).max(365).optional(),
  }),
  output: zSettings,
  handler: async (ctx, input) => {
    const clinicId = clinicOf(ctx);
    const orgId = orgOf(ctx);
    const before = await loadSettings(ctx.tx, clinicId);
    if (input.hyaluronidaseGuardianId) {
      const holders = await holdersAt(ctx.tx, orgId, clinicId, P.ALERT_MANAGE);
      if (!holders.some((h) => h.id === input.hyaluronidaseGuardianId))
        throw new AppError('validation_failed', {
          details: { fields: { hyaluronidaseGuardianId: 'not_alert_manager' } },
        });
    }
    const next = {
      hyaluronidaseGuardianId:
        input.hyaluronidaseGuardianId === undefined
          ? before.hyaluronidaseGuardianId
          : input.hyaluronidaseGuardianId,
      escalationMinutes: input.escalationMinutes ?? before.escalationMinutes,
      expiryAlertDays: input.expiryAlertDays
        ? [...new Set(input.expiryAlertDays)].sort((a, b) => b - a)
        : before.expiryAlertDays,
      forecastWindowDays: input.forecastWindowDays ?? before.forecastWindowDays,
      safetyDays: input.safetyDays ?? before.safetyDays,
      reviewDays: input.reviewDays ?? before.reviewDays,
      defaultLeadTimeDays: input.defaultLeadTimeDays ?? before.defaultLeadTimeDays,
    };
    if (before.id) await ctx.tx.update(stockSettings).set(next).where(eq(stockSettings.id, before.id));
    else await ctx.tx.insert(stockSettings).values({ id: newId(), organizationId: orgId, clinicId, ...next });
    const { id: _id, ...prev } = before;
    await ctx.audit({
      action: 'stock.settings.update',
      targetType: 'stock_settings',
      targetId: clinicId,
      before: before.id ? prev : { ...DEFAULT_SETTINGS },
      after: next,
    });
    requestStockCheck(ctx, orgId, clinicId);
    return settingsOut(ctx);
  },
});

// ── Products: archive and restore ──────────────────────────────────────────────────────
export const listArchivedProducts = defineAction({
  auth: 'session',
  tenant: 'organization',
  tags: TAGS,
  id: 'stock.products.archived',
  method: 'GET',
  path: '/products/archived',
  summary: S('Produtos arquivados', 'Archived products', 'Productos archivados'),
  permission: 'stock.product.read',
  scope: unitScope,
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: z.object({ items: z.array(zProduct.extend({ archivedReason: z.string().nullable() })) }),
  handler: async (ctx) => {
    const rows = await ctx.tx
      .select()
      .from(products)
      .where(and(eq(products.organizationId, orgOf(ctx)), isNotNull(products.deletedAt)))
      .orderBy(asc(products.name))
      .limit(1000);
    return { items: rows.map((p) => ({ ...productOut(p), archivedReason: p.deletionReason })) };
  },
});

export const getProduct = defineAction({
  auth: 'session',
  tenant: 'organization',
  tags: TAGS,
  id: 'stock.products.get',
  method: 'GET',
  path: '/products/{productId}',
  summary: S(
    'Produto do catálogo (também arquivado)',
    'Catalog product (archived ones too)',
    'Producto del catálogo (también archivado)',
  ),
  permission: 'stock.product.read',
  scope: unitScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ productId: zId() }),
  output: zProduct.extend({ archived: z.boolean(), archivedReason: z.string().nullable() }),
  handler: async (ctx, input) => {
    const [p] = await ctx.tx
      .select()
      .from(products)
      .where(and(eq(products.id, input.productId), eq(products.organizationId, orgOf(ctx))));
    if (!p) throw new AppError('not_found', { details: { resource: 'product' } });
    return { ...productOut(p), archived: p.deletedAt !== null, archivedReason: p.deletionReason };
  },
});

export const archiveProduct = defineAction({
  auth: 'session',
  tenant: 'organization',
  tags: TAGS,
  id: 'stock.products.archive',
  method: 'POST',
  path: '/products/{productId}/archive',
  summary: S('Arquivar produto', 'Archive a product', 'Archivar producto'),
  permission: P.PRODUCT_ARCHIVE,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ productId: zId(), reason: zReason() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const [p] = await ctx.tx
      .select()
      .from(products)
      .where(
        and(
          eq(products.id, input.productId),
          eq(products.organizationId, orgOf(ctx)),
          isNull(products.deletedAt),
        ),
      )
      .for('update');
    if (!p) throw new AppError('not_found', { details: { resource: 'product' } });
    const inStock = await ctx.tx.execute(
      sql`select 1 from stock_lots where product_id = ${p.id} and status = 'active' and quantity_remaining > 0 and deleted_at is null limit 1`,
    );
    if (inStock.rows.length)
      throw new AppError('invalid_state', { details: { reason: 'product_has_stock' } });
    const onOrder = await ctx.tx.execute(
      sql`select 1 from purchase_order_lines l join purchase_orders o on o.id = l.order_id where l.product_id = ${p.id} and l.deleted_at is null and o.deleted_at is null and o.status in ('draft', 'sent', 'partially_received') limit 1`,
    );
    if (onOrder.rows.length) throw new AppError('invalid_state', { details: { reason: 'product_on_order' } });
    await ctx.tx
      .update(products)
      .set({
        deletedAt: ctx.services.now(),
        deletedBy: actor.userId,
        deletionReason: input.reason,
        active: false,
      })
      .where(eq(products.id, p.id));
    await ctx.audit({
      action: 'stock.products.archive',
      targetType: 'product',
      targetId: p.id,
      reason: input.reason,
      before: { archived: false, active: p.active },
      after: { archived: true, active: false },
    });
    return OK;
  },
});

export const restoreProduct = defineAction({
  auth: 'session',
  tenant: 'organization',
  tags: TAGS,
  id: 'stock.products.restore',
  method: 'POST',
  path: '/products/{productId}/restore',
  summary: S('Restaurar produto', 'Restore a product', 'Restaurar producto'),
  permission: P.PRODUCT_ARCHIVE,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ productId: zId() }),
  output: zProduct,
  handler: async (ctx, input) => {
    const [p] = await ctx.tx
      .select()
      .from(products)
      .where(and(eq(products.id, input.productId), eq(products.organizationId, orgOf(ctx))))
      .for('update');
    if (!p) throw new AppError('not_found', { details: { resource: 'product' } });
    if (!p.deletedAt) return productOut(p);
    const [dup] = await ctx.tx
      .select({ id: products.id })
      .from(products)
      .where(
        and(
          eq(products.organizationId, p.organizationId),
          sql`lower(${products.name}) = ${p.name.toLowerCase()}`,
          isNull(products.deletedAt),
        ),
      );
    if (dup) throw new AppError('already_exists', { details: { resource: 'product', productId: dup.id } });
    const [row] = await ctx.tx
      .update(products)
      .set({ deletedAt: null, deletedBy: null, deletionReason: null, active: true })
      .where(eq(products.id, p.id))
      .returning();
    await ctx.audit({
      action: 'stock.products.restore',
      targetType: 'product',
      targetId: p.id,
      before: { archived: true, reason: p.deletionReason },
      after: { archived: false, active: true },
    });
    return productOut(row!);
  },
});

export const ruleActions = [
  listRules,
  setRule,
  removeRule,
  restoreRule,
  getSettings,
  updateSettings,
  listArchivedProducts,
  getProduct,
  archiveProduct,
  restoreProduct,
];
