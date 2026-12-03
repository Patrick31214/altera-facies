import { and, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { encodeCursor, newId, organizations, plans, promoCodePlans, promoCodes, promoLinkClicks, promoLinks, redemptions, type Tx } from '@af/db';
import { defineAction } from '../actions/define';
import { AppError } from '../errors';
import { hashIp } from '../auth/tokens';
import { slugify } from '../validators/index';
import { S, iso, isoOrNull, pageLimit, pageOutput, readCursor, zId, zIso, zPageInput, zReason } from './shared';

const TAGS = ['founder', 'promotions'];
const platform = { auth: 'session' as const, tenant: 'none' as const, tags: TAGS };

const zPromoFields = {
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9_-]{2,39}$/),
  description: z.string().trim().max(300).nullable().optional(),
  discountKind: z.enum(['percent', 'fixed']),
  /** Percent in basis points (30% = 3000). */
  percentBp: z.number().int().min(1).max(10_000).nullable().optional(),
  amountOffCents: z.number().int().min(1).max(100_000_000).nullable().optional(),
  /** Billing cycles the discount lasts; null = forever. */
  durationCycles: z.number().int().min(1).max(120).nullable().optional(),
  maxRedemptions: z.number().int().min(1).max(10_000_000).nullable().optional(),
  perCustomerLimit: z.number().int().min(1).max(100).default(1),
  validFrom: zIso().nullable().optional(),
  validUntil: zIso().nullable().optional(),
  firstPurchaseOnly: z.boolean().default(false),
  /** Eligible plans; empty = every plan. */
  planIds: z.array(zId()).max(200).default([]),
};

export const zPromoCode = z.object({
  id: zId(),
  code: z.string(),
  description: z.string().nullable(),
  discountKind: z.enum(['percent', 'fixed']),
  percentBp: z.number().int().nullable(),
  amountOffCents: z.number().int().nullable(),
  durationCycles: z.number().int().nullable(),
  maxRedemptions: z.number().int().nullable(),
  perCustomerLimit: z.number().int(),
  validFrom: zIso().nullable(),
  validUntil: zIso().nullable(),
  firstPurchaseOnly: z.boolean(),
  planIds: z.array(zId()),
  status: z.enum(['active', 'paused', 'archived']),
  redemptionsCount: z.number().int(),
  linksCount: z.number().int(),
  deleted: z.boolean(),
  createdAt: zIso(),
});
type PromoOut = z.input<typeof zPromoCode>;

function checkShape(input: { discountKind: 'percent' | 'fixed'; percentBp?: number | null; amountOffCents?: number | null; validFrom?: string | null; validUntil?: string | null }) {
  if (input.discountKind === 'percent' && !input.percentBp) throw new AppError('validation_failed', { details: { fields: { percentBp: 'validation.required' } } });
  if (input.discountKind === 'fixed' && !input.amountOffCents) throw new AppError('validation_failed', { details: { fields: { amountOffCents: 'validation.required' } } });
  if (input.validFrom && input.validUntil && new Date(input.validUntil) <= new Date(input.validFrom)) {
    throw new AppError('validation_failed', { details: { fields: { validUntil: 'must_be_after_valid_from' } } });
  }
}

async function loadPromos(tx: Tx, where: ReturnType<typeof and>, limit: number): Promise<{ rows: PromoOut[]; more: boolean }> {
  const rows = await tx.select().from(promoCodes).where(where).orderBy(desc(promoCodes.createdAt), desc(promoCodes.id)).limit(limit + 1);
  const page = rows.slice(0, limit);
  if (!page.length) return { rows: [], more: false };
  const ids = page.map((r) => r.id);
  const eligible = await tx.select().from(promoCodePlans).where(and(inArray(promoCodePlans.promoCodeId, ids), isNull(promoCodePlans.deletedAt)));
  const links = await tx.execute<{ id: string; n: number }>(sql`
    select promo_code_id as id, count(*)::int as n from promo_links where promo_code_id in ${ids} and deleted_at is null group by promo_code_id`);
  const linksBy = new Map(links.rows.map((r) => [r.id, Number(r.n)]));
  return {
    more: rows.length > limit,
    rows: page.map((p) => ({
      id: p.id,
      code: p.code,
      description: p.description,
      discountKind: p.discountKind,
      percentBp: p.percentBp,
      amountOffCents: p.amountOffCents,
      durationCycles: p.durationCycles,
      maxRedemptions: p.maxRedemptions,
      perCustomerLimit: p.perCustomerLimit,
      validFrom: isoOrNull(p.validFrom),
      validUntil: isoOrNull(p.validUntil),
      firstPurchaseOnly: p.firstPurchaseOnly,
      planIds: p.allPlans ? [] : eligible.filter((e) => e.promoCodeId === p.id).map((e) => e.planId),
      status: p.status,
      redemptionsCount: p.redemptionsCount,
      linksCount: linksBy.get(p.id) ?? 0,
      deleted: p.deletedAt !== null,
      createdAt: iso(p.createdAt),
    })),
  };
}

async function onePromo(tx: Tx, id: string): Promise<PromoOut> {
  const { rows } = await loadPromos(tx, and(eq(promoCodes.id, id)), 1);
  if (!rows[0]) throw new AppError('not_found', { details: { resource: 'promo_code' } });
  return rows[0];
}

async function writeEligiblePlans(tx: Tx, promoId: string, planIds: string[]) {
  if (planIds.length) {
    const found = await tx.select({ id: plans.id }).from(plans).where(and(inArray(plans.id, planIds), isNull(plans.deletedAt)));
    if (found.length !== new Set(planIds).size) throw new AppError('validation_failed', { details: { fields: { planIds: 'unknown_plan' } } });
  }
  const current = await tx.select().from(promoCodePlans).where(and(eq(promoCodePlans.promoCodeId, promoId), isNull(promoCodePlans.deletedAt)));
  const wanted = new Set(planIds);
  for (const c of current) {
    if (!wanted.has(c.planId)) await tx.update(promoCodePlans).set({ deletedAt: new Date(), deletionReason: 'no longer eligible' }).where(eq(promoCodePlans.id, c.id));
    wanted.delete(c.planId);
  }
  for (const planId of wanted) await tx.insert(promoCodePlans).values({ id: newId(), promoCodeId: promoId, planId });
  await tx.update(promoCodes).set({ allPlans: planIds.length === 0 }).where(eq(promoCodes.id, promoId));
}

export const listPromoCodes = defineAction({
  ...platform,
  id: 'platform.promo_code.list',
  method: 'GET',
  path: '/founder/promo-codes',
  summary: S('Listar códigos promocionais', 'List promo codes', 'Listar códigos promocionales'),
  permission: 'platform.promo.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ ...zPageInput, view: z.enum(['current', 'archived', 'deleted']).default('current') }),
  output: pageOutput(zPromoCode),
  handler: async (ctx, input) => {
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const filter =
      input.view === 'deleted'
        ? isNotNull(promoCodes.deletedAt)
        : and(isNull(promoCodes.deletedAt), input.view === 'archived' ? eq(promoCodes.status, 'archived') : sql`${promoCodes.status} <> 'archived'`);
    const { rows, more } = await loadPromos(
      ctx.tx,
      and(filter, cursor ? sql`(${promoCodes.createdAt}, ${promoCodes.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined),
      limit,
    );
    const last = rows[rows.length - 1];
    return { items: rows, nextCursor: more && last ? encodeCursor([last.createdAt, last.id]) : null };
  },
});

export const getPromoCode = defineAction({
  ...platform,
  id: 'platform.promo_code.get',
  method: 'GET',
  path: '/founder/promo-codes/{promoCodeId}',
  summary: S('Ver um código promocional', 'View a promo code', 'Ver un código promocional'),
  permission: 'platform.promo.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ promoCodeId: zId() }),
  output: zPromoCode,
  handler: async (ctx, input) => onePromo(ctx.tx, input.promoCodeId),
});

export const createPromoCode = defineAction({
  ...platform,
  id: 'platform.promo_code.create',
  method: 'POST',
  path: '/founder/promo-codes',
  summary: S('Criar um código promocional', 'Create a promo code', 'Crear un código promocional'),
  permission: 'platform.promo.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object(zPromoFields),
  output: zPromoCode,
  handler: async (ctx, input) => {
    checkShape(input);
    const id = newId();
    await ctx.tx.insert(promoCodes).values({
      id,
      code: input.code,
      description: input.description ?? null,
      discountKind: input.discountKind,
      percentBp: input.discountKind === 'percent' ? (input.percentBp ?? null) : null,
      amountOffCents: input.discountKind === 'fixed' ? (input.amountOffCents ?? null) : null,
      durationCycles: input.durationCycles ?? null,
      maxRedemptions: input.maxRedemptions ?? null,
      perCustomerLimit: input.perCustomerLimit,
      validFrom: input.validFrom ? new Date(input.validFrom) : null,
      validUntil: input.validUntil ? new Date(input.validUntil) : null,
      firstPurchaseOnly: input.firstPurchaseOnly,
      allPlans: input.planIds.length === 0,
    });
    await writeEligiblePlans(ctx.tx, id, input.planIds);
    const after = await onePromo(ctx.tx, id);
    await ctx.audit({ action: 'platform.promo_code.create', targetType: 'promo_code', targetId: id, after });
    return after;
  },
});

export const updatePromoCode = defineAction({
  ...platform,
  id: 'platform.promo_code.update',
  method: 'PATCH',
  path: '/founder/promo-codes/{promoCodeId}',
  summary: S('Editar um código promocional', 'Edit a promo code', 'Editar un código promocional'),
  permission: 'platform.promo.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    promoCodeId: zId(),
    description: zPromoFields.description,
    discountKind: zPromoFields.discountKind.optional(),
    percentBp: zPromoFields.percentBp,
    amountOffCents: zPromoFields.amountOffCents,
    durationCycles: zPromoFields.durationCycles,
    maxRedemptions: zPromoFields.maxRedemptions,
    perCustomerLimit: z.number().int().min(1).max(100).optional(),
    validFrom: zPromoFields.validFrom,
    validUntil: zPromoFields.validUntil,
    firstPurchaseOnly: z.boolean().optional(),
    planIds: z.array(zId()).max(200).optional(),
    status: z.enum(['active', 'paused', 'archived']).optional(),
  }),
  output: zPromoCode,
  handler: async (ctx, input) => {
    const before = await onePromo(ctx.tx, input.promoCodeId);
    if (before.deleted) throw new AppError('conflict', { details: { reason: 'deleted' } });
    const kind = input.discountKind ?? before.discountKind;
    const merged = {
      discountKind: kind,
      percentBp: input.percentBp !== undefined ? input.percentBp : before.percentBp,
      amountOffCents: input.amountOffCents !== undefined ? input.amountOffCents : before.amountOffCents,
      validFrom: input.validFrom !== undefined ? input.validFrom : before.validFrom,
      validUntil: input.validUntil !== undefined ? input.validUntil : before.validUntil,
    };
    checkShape(merged);
    if (input.maxRedemptions !== undefined && input.maxRedemptions !== null && input.maxRedemptions < before.redemptionsCount) {
      throw new AppError('validation_failed', { details: { fields: { maxRedemptions: 'below_current_redemptions' } } });
    }
    await ctx.tx
      .update(promoCodes)
      .set({
        description: input.description !== undefined ? input.description : before.description,
        discountKind: kind,
        percentBp: kind === 'percent' ? merged.percentBp : null,
        amountOffCents: kind === 'fixed' ? merged.amountOffCents : null,
        durationCycles: input.durationCycles !== undefined ? input.durationCycles : before.durationCycles,
        maxRedemptions: input.maxRedemptions !== undefined ? input.maxRedemptions : before.maxRedemptions,
        perCustomerLimit: input.perCustomerLimit ?? before.perCustomerLimit,
        validFrom: merged.validFrom ? new Date(merged.validFrom) : null,
        validUntil: merged.validUntil ? new Date(merged.validUntil) : null,
        firstPurchaseOnly: input.firstPurchaseOnly ?? before.firstPurchaseOnly,
        status: input.status ?? before.status,
      })
      .where(eq(promoCodes.id, input.promoCodeId));
    if (input.planIds) await writeEligiblePlans(ctx.tx, input.promoCodeId, input.planIds);
    const after = await onePromo(ctx.tx, input.promoCodeId);
    await ctx.audit({ action: 'platform.promo_code.update', targetType: 'promo_code', targetId: input.promoCodeId, before, after });
    return after;
  },
});

export const deletePromoCode = defineAction({
  ...platform,
  id: 'platform.promo_code.delete',
  method: 'POST',
  path: '/founder/promo-codes/{promoCodeId}/delete',
  summary: S('Excluir um código (recuperável)', 'Delete a code (restorable)', 'Eliminar un código (recuperable)'),
  permission: 'platform.promo.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ promoCodeId: zId(), reason: zReason() }),
  output: zPromoCode,
  handler: async (ctx, input) => {
    const before = await onePromo(ctx.tx, input.promoCodeId);
    if (before.deleted) throw new AppError('conflict', { details: { reason: 'already_deleted' } });
    await ctx.tx.update(promoCodes).set({ deletedAt: ctx.services.now(), deletedBy: ctx.actor?.userId ?? null, deletionReason: input.reason }).where(eq(promoCodes.id, input.promoCodeId));
    const after = await onePromo(ctx.tx, input.promoCodeId);
    await ctx.audit({ action: 'platform.promo_code.delete', targetType: 'promo_code', targetId: input.promoCodeId, reason: input.reason, before, after });
    return after;
  },
});

export const restorePromoCode = defineAction({
  ...platform,
  id: 'platform.promo_code.restore',
  method: 'POST',
  path: '/founder/promo-codes/{promoCodeId}/restore',
  summary: S('Restaurar um código', 'Restore a code', 'Restaurar un código'),
  permission: 'platform.promo.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ promoCodeId: zId() }),
  output: zPromoCode,
  handler: async (ctx, input) => {
    const before = await onePromo(ctx.tx, input.promoCodeId);
    if (!before.deleted) throw new AppError('conflict', { details: { reason: 'not_deleted' } });
    const [clash] = await ctx.tx.select({ id: promoCodes.id }).from(promoCodes).where(and(eq(promoCodes.code, before.code), isNull(promoCodes.deletedAt)));
    if (clash) throw new AppError('already_exists', { details: { field: 'code' } });
    await ctx.tx.update(promoCodes).set({ deletedAt: null }).where(eq(promoCodes.id, input.promoCodeId));
    const after = await onePromo(ctx.tx, input.promoCodeId);
    await ctx.audit({ action: 'platform.promo_code.restore', targetType: 'promo_code', targetId: input.promoCodeId, before, after });
    return after;
  },
});

// ── Promo links ───────────────────────────────────────────────────────────────────
export const zPromoLink = z.object({
  id: zId(),
  promoCodeId: zId(),
  code: z.string(),
  slug: z.string(),
  url: z.string(),
  planId: zId().nullable(),
  utmSource: z.string().nullable(),
  utmMedium: z.string().nullable(),
  utmCampaign: z.string().nullable(),
  utmContent: z.string().nullable(),
  ref: z.string().nullable(),
  status: z.enum(['active', 'paused']),
  clicks: z.number().int(),
  conversions: z.number().int(),
  conversionRateBp: z.number().int().nullable(),
  deleted: z.boolean(),
  createdAt: zIso(),
});

const tag = () => z.string().trim().max(100).regex(/^[\w.\-:@ ]*$/).nullable().optional();

export function promoLinkUrl(appUrl: string, slug: string, link: { utmSource: string | null; utmMedium: string | null; utmCampaign: string | null; utmContent: string | null; ref: string | null }): string {
  const u = new URL(`/p/${slug}`, appUrl);
  for (const [k, v] of [['utm_source', link.utmSource], ['utm_medium', link.utmMedium], ['utm_campaign', link.utmCampaign], ['utm_content', link.utmContent], ['ref', link.ref]] as const) {
    if (v) u.searchParams.set(k, v);
  }
  return u.toString();
}

async function loadLinks(tx: Tx, appUrl: string, where: ReturnType<typeof and>) {
  const rows = await tx
    .select({ l: promoLinks, code: promoCodes.code })
    .from(promoLinks)
    .innerJoin(promoCodes, eq(promoCodes.id, promoLinks.promoCodeId))
    .where(where)
    .orderBy(desc(promoLinks.createdAt), desc(promoLinks.id))
    .limit(500);
  return rows.map(({ l, code }) => ({
    id: l.id,
    promoCodeId: l.promoCodeId,
    code,
    slug: l.slug,
    url: promoLinkUrl(appUrl, l.slug, l),
    planId: l.planId,
    utmSource: l.utmSource,
    utmMedium: l.utmMedium,
    utmCampaign: l.utmCampaign,
    utmContent: l.utmContent,
    ref: l.ref,
    status: l.status,
    clicks: l.clicksCount,
    conversions: l.conversionsCount,
    conversionRateBp: l.clicksCount > 0 ? Math.round((l.conversionsCount * 10_000) / l.clicksCount) : null,
    deleted: l.deletedAt !== null,
    createdAt: iso(l.createdAt),
  }));
}

export const listPromoLinks = defineAction({
  ...platform,
  id: 'platform.promo_link.list',
  method: 'GET',
  path: '/founder/promo-links',
  summary: S('Listar links promocionais', 'List promo links', 'Listar enlaces promocionales'),
  permission: 'platform.promo.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ promoCodeId: zId().optional(), includeDeleted: z.coerce.boolean().default(false) }),
  output: z.object({ items: z.array(zPromoLink) }),
  handler: async (ctx, input) => ({
    items: await loadLinks(
      ctx.tx,
      ctx.services.config.appUrl,
      and(input.promoCodeId ? eq(promoLinks.promoCodeId, input.promoCodeId) : undefined, input.includeDeleted ? undefined : isNull(promoLinks.deletedAt)),
    ),
  }),
});

export const createPromoLink = defineAction({
  ...platform,
  id: 'platform.promo_link.create',
  method: 'POST',
  path: '/founder/promo-links',
  summary: S('Criar um link promocional', 'Create a promo link', 'Crear un enlace promocional'),
  permission: 'platform.promo.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    promoCodeId: zId(),
    slug: z.string().trim().toLowerCase().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(60).optional(),
    planId: zId().nullable().optional(),
    utmSource: tag(),
    utmMedium: tag(),
    utmCampaign: tag(),
    utmContent: tag(),
    ref: tag(),
  }),
  output: zPromoLink,
  handler: async (ctx, input) => {
    const [code] = await ctx.tx.select().from(promoCodes).where(and(eq(promoCodes.id, input.promoCodeId), isNull(promoCodes.deletedAt)));
    if (!code) throw new AppError('not_found', { details: { resource: 'promo_code' } });
    if (input.planId) {
      const [p] = await ctx.tx.select({ id: plans.id }).from(plans).where(and(eq(plans.id, input.planId), isNull(plans.deletedAt)));
      if (!p) throw new AppError('validation_failed', { details: { fields: { planId: 'unknown_plan' } } });
    }
    let slug = input.slug ?? slugify([code.code, input.utmCampaign ?? input.ref ?? ''].filter(Boolean).join('-'));
    if (!input.slug) {
      const base = slug;
      for (let i = 2; ; i++) {
        const [taken] = await ctx.tx.select({ id: promoLinks.id }).from(promoLinks).where(and(eq(promoLinks.slug, slug), isNull(promoLinks.deletedAt)));
        if (!taken) break;
        slug = `${base}-${i}`;
      }
    }
    const id = newId();
    await ctx.tx.insert(promoLinks).values({
      id,
      promoCodeId: code.id,
      slug,
      planId: input.planId ?? null,
      utmSource: input.utmSource ?? null,
      utmMedium: input.utmMedium ?? null,
      utmCampaign: input.utmCampaign ?? null,
      utmContent: input.utmContent ?? null,
      ref: input.ref ?? null,
    });
    const [after] = await loadLinks(ctx.tx, ctx.services.config.appUrl, and(eq(promoLinks.id, id)));
    await ctx.audit({ action: 'platform.promo_link.create', targetType: 'promo_link', targetId: id, after });
    return after!;
  },
});

export const updatePromoLink = defineAction({
  ...platform,
  id: 'platform.promo_link.update',
  method: 'PATCH',
  path: '/founder/promo-links/{promoLinkId}',
  summary: S('Editar um link promocional', 'Edit a promo link', 'Editar un enlace promocional'),
  permission: 'platform.promo.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ promoLinkId: zId(), status: z.enum(['active', 'paused']).optional(), deleted: z.boolean().optional(), reason: zReason().optional() }),
  output: zPromoLink,
  handler: async (ctx, input) => {
    const [before] = await loadLinks(ctx.tx, ctx.services.config.appUrl, and(eq(promoLinks.id, input.promoLinkId)));
    if (!before) throw new AppError('not_found');
    const patch: Partial<typeof promoLinks.$inferInsert> = {};
    if (input.status) patch.status = input.status;
    if (input.deleted === true && !before.deleted) {
      if (!input.reason) throw new AppError('validation_failed', { details: { fields: { reason: 'validation.required' } } });
      patch.deletedAt = ctx.services.now();
      patch.deletionReason = input.reason;
    }
    if (input.deleted === false && before.deleted) patch.deletedAt = null;
    if (Object.keys(patch).length) await ctx.tx.update(promoLinks).set(patch).where(eq(promoLinks.id, input.promoLinkId));
    const [after] = await loadLinks(ctx.tx, ctx.services.config.appUrl, and(eq(promoLinks.id, input.promoLinkId)));
    await ctx.audit({ action: 'platform.promo_link.update', targetType: 'promo_link', targetId: input.promoLinkId, before, after });
    return after!;
  },
});

/** Public: a visitor opened a promo link. Records the click and returns what to pre-apply. */
export const resolvePromoLink = defineAction({
  id: 'promo.link.open',
  method: 'POST',
  path: '/public/promo-links/{slug}/open',
  summary: S('Abrir um link promocional', 'Open a promo link', 'Abrir un enlace promocional'),
  tags: ['public'],
  auth: 'public',
  tenant: 'none',
  permission: null,
  audit: 'none',
  ai: 'never',
  dbScope: 'system',
  successStatus: 200,
  rateLimit: { max: 60, windowSeconds: 60, by: 'ip' },
  input: z.object({ slug: z.string().max(80), referrer: z.string().max(500).optional() }),
  output: z.object({ code: z.string(), planId: zId().nullable(), valid: z.boolean() }),
  handler: async (ctx, input) => {
    const now = ctx.services.now();
    const [row] = await ctx.tx
      .select({ l: promoLinks, c: promoCodes })
      .from(promoLinks)
      .innerJoin(promoCodes, eq(promoCodes.id, promoLinks.promoCodeId))
      .where(and(eq(promoLinks.slug, input.slug), isNull(promoLinks.deletedAt)));
    if (!row || row.l.status !== 'active') throw new AppError('not_found');
    await ctx.tx.insert(promoLinkClicks).values({
      id: newId(),
      promoLinkId: row.l.id,
      occurredAt: now,
      ipHash: hashIp(ctx.services.config.secretKey, ctx.request.ip),
      userAgent: ctx.request.userAgent?.slice(0, 300) ?? null,
      referrer: input.referrer ?? null,
    });
    await ctx.tx.update(promoLinks).set({ clicksCount: sql`${promoLinks.clicksCount} + 1` }).where(eq(promoLinks.id, row.l.id));
    const c = row.c;
    const valid =
      !c.deletedAt && c.status === 'active' && (!c.validFrom || c.validFrom <= now) && (!c.validUntil || c.validUntil > now) && (c.maxRedemptions === null || c.redemptionsCount < c.maxRedemptions);
    return { code: c.code, planId: row.l.planId, valid };
  },
});

// ── Redemptions ───────────────────────────────────────────────────────────────────
const zRedemption = z.object({
  id: zId(),
  promoCodeId: zId(),
  code: z.string(),
  promoLinkId: zId().nullable(),
  organizationId: zId(),
  organizationName: z.string(),
  planId: zId(),
  planName: z.string(),
  discountKind: z.enum(['percent', 'fixed']),
  percentBp: z.number().int().nullable(),
  amountOffCents: z.number().int().nullable(),
  durationCycles: z.number().int().nullable(),
  status: z.enum(['active', 'completed', 'voided']),
  redeemedAt: zIso(),
});

export const listRedemptions = defineAction({
  ...platform,
  id: 'platform.redemption.list',
  method: 'GET',
  path: '/founder/redemptions',
  summary: S('Histórico de resgates', 'Redemption history', 'Historial de canjes'),
  permission: 'platform.promo.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ ...zPageInput, promoCodeId: zId().optional() }),
  output: pageOutput(zRedemption),
  handler: async (ctx, input) => {
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const rows = await ctx.tx
      .select({ r: redemptions, code: promoCodes.code, orgName: organizations.name, planName: plans.name })
      .from(redemptions)
      .innerJoin(promoCodes, eq(promoCodes.id, redemptions.promoCodeId))
      .innerJoin(organizations, eq(organizations.id, redemptions.organizationId))
      .innerJoin(plans, eq(plans.id, redemptions.planId))
      .where(
        and(
          isNull(redemptions.deletedAt),
          input.promoCodeId ? eq(redemptions.promoCodeId, input.promoCodeId) : undefined,
          cursor ? sql`(${redemptions.redeemedAt}, ${redemptions.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(redemptions.redeemedAt), desc(redemptions.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map(({ r, code, orgName, planName }) => ({
        id: r.id,
        promoCodeId: r.promoCodeId,
        code,
        promoLinkId: r.promoLinkId,
        organizationId: r.organizationId,
        organizationName: orgName,
        planId: r.planId,
        planName,
        discountKind: r.discountKind,
        percentBp: r.percentBp,
        amountOffCents: r.amountOffCents,
        durationCycles: r.durationCycles,
        status: r.status,
        redeemedAt: iso(r.redeemedAt),
      })),
      nextCursor: rows.length > limit && last ? encodeCursor([iso(last.r.redeemedAt), last.r.id]) : null,
    };
  },
});

export const promoActions = [
  listPromoCodes,
  getPromoCode,
  createPromoCode,
  updatePromoCode,
  deletePromoCode,
  restorePromoCode,
  listPromoLinks,
  createPromoLink,
  updatePromoLink,
  resolvePromoLink,
  listRedemptions,
];
