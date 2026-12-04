import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { encodeCursor, marketingCampaigns, marketingSegments, newId, patients } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { patientDisplayName } from '../clinical/patients';
import { orgOf, unitScope } from '../clinical/shared';
import { iso, isoOrNull, OK, okOutput, pageLimit, readCursor, requireActor, S, zId, zIso, zPageInput, zReason } from '../shared';
import { assertClinicOfOrg, canUnit, requireUnit } from './access';
import { CHANNELS, countSegment, EXCLUSION_REASONS, exclusionSql, segmentWhere, zFilters, type FilterContext, type SegmentCount, type SegmentFilters } from './filters';
import { MARKETING_PERMISSIONS as PERM } from './permissions';
import { loadMarketingSettings, TAGS } from './settings';

/**
 * Audience segments: named, saved filters (./filters.ts) with a live count of who matches and who
 * may actually be messaged on each channel. Archived segments are restored with everything intact;
 * a segment a campaign is still using cannot be archived.
 */
export type SegmentRow = typeof marketingSegments.$inferSelect;

const zReasonCounts = z.record(z.enum(EXCLUSION_REASONS), z.number().int());
export const zCount = z.object({
  matched: z.number().int(),
  eligible: z.object({ whatsapp: z.number().int(), email: z.number().int() }),
  excluded: z.object({ whatsapp: zReasonCounts, email: zReasonCounts }),
  countedAt: zIso(),
});
const zSegment = z.object({
  id: zId(),
  name: z.string(),
  description: z.string().nullable(),
  clinicId: zId().nullable(),
  filters: zFilters,
  lastCount: z.number().int().nullable(),
  lastEligible: z.object({ whatsapp: z.number().int(), email: z.number().int() }).nullable(),
  lastCountedAt: zIso().nullable(),
  archived: z.boolean(),
  campaigns: z.number().int(),
  updatedAt: zIso(),
});

export async function filterContext(ctx: ActionContext, clinicId: string | null): Promise<FilterContext> {
  const orgId = orgOf(ctx);
  return { orgId, clinicId, now: ctx.services.now(), settings: await loadMarketingSettings(ctx.tx, orgId) };
}

export async function countFor(ctx: ActionContext, filters: SegmentFilters, clinicId: string | null): Promise<SegmentCount & { countedAt: string }> {
  return { ...(await countSegment(ctx.tx, filters, await filterContext(ctx, clinicId))), countedAt: iso(ctx.services.now()) };
}

export async function loadSegment(ctx: ActionContext, segmentId: string, opts: { includeArchived?: boolean; lock?: boolean } = {}): Promise<SegmentRow> {
  const q = ctx.tx
    .select()
    .from(marketingSegments)
    .where(and(eq(marketingSegments.id, segmentId), eq(marketingSegments.organizationId, orgOf(ctx)), opts.includeArchived ? undefined : isNull(marketingSegments.deletedAt)));
  const [s] = opts.lock ? await q.for('update') : await q;
  if (!s) throw new AppError('not_found', { details: { resource: 'segment' } });
  return s;
}

/** A segment the person may read with `key`: its own unit's, or the organization's (null unit). */
export async function readableSegment(ctx: ActionContext, segmentId: string, key: string, opts: { includeArchived?: boolean; lock?: boolean } = {}): Promise<SegmentRow> {
  const s = await loadSegment(ctx, segmentId, opts);
  if (!canUnit(ctx, key, s.clinicId) && !(s.clinicId === null && ctx.tenant.clinicId && canUnit(ctx, key, ctx.tenant.clinicId))) {
    throw new AppError('permission_denied', { details: { permission: key } });
  }
  return s;
}

async function usage(ctx: ActionContext, ids: string[]): Promise<Map<string, number>> {
  if (!ids.length) return new Map();
  const rows = await ctx.tx
    .select({ id: marketingCampaigns.segmentId, n: sql<number>`count(*)::int` })
    .from(marketingCampaigns)
    .where(and(inArray(marketingCampaigns.segmentId, ids), isNull(marketingCampaigns.deletedAt)))
    .groupBy(marketingCampaigns.segmentId);
  return new Map(rows.map((r) => [r.id, r.n]));
}

function segmentOut(s: SegmentRow, campaigns: number) {
  return {
    id: s.id,
    name: s.name,
    description: s.description,
    clinicId: s.clinicId,
    filters: s.filters as SegmentFilters,
    lastCount: s.lastCount,
    lastEligible: (s.lastEligible as { whatsapp: number; email: number } | null) ?? null,
    lastCountedAt: isoOrNull(s.lastCountedAt),
    archived: s.deletedAt !== null,
    campaigns,
    updatedAt: iso(s.updatedAt),
  };
}

const base = { tags: TAGS, auth: 'session' as const, tenant: 'organization' as const, scope: unitScope };
const zName = z.string().trim().min(2).max(120);

export const listSegments = defineAction({
  ...base,
  id: 'marketing.segments.list',
  method: 'GET',
  path: '/marketing/segments',
  summary: S('Públicos de marketing', 'Marketing audiences', 'Públicos de marketing'),
  permission: PERM.SEGMENT_READ,
  audit: 'none',
  ai: 'read',
  input: z.object({ archived: z.enum(['true', 'false']).optional(), ...zPageInput }),
  output: z.object({ items: z.array(zSegment), nextCursor: z.string().nullable() }),
  handler: async (ctx, input) => {
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    // Organization-wide readers see every unit's segments; unit readers their unit's and the organization's.
    const wideRead = canUnit(ctx, PERM.SEGMENT_READ, null);
    const unit = ctx.tenant.clinicId;
    const rows = await ctx.tx
      .select()
      .from(marketingSegments)
      .where(
        and(
          eq(marketingSegments.organizationId, orgOf(ctx)),
          input.archived === 'true' ? sql`${marketingSegments.deletedAt} is not null` : isNull(marketingSegments.deletedAt),
          wideRead ? undefined : unit ? or(isNull(marketingSegments.clinicId), eq(marketingSegments.clinicId, unit)) : isNull(marketingSegments.clinicId),
          cursor ? sql`(${marketingSegments.updatedAt}, ${marketingSegments.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(marketingSegments.updatedAt), desc(marketingSegments.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const used = await usage(ctx, page.map((r) => r.id));
    const last = page[page.length - 1];
    return { items: page.map((r) => segmentOut(r, used.get(r.id) ?? 0)), nextCursor: rows.length > limit && last ? encodeCursor([iso(last.updatedAt), last.id]) : null };
  },
});

export const getSegment = defineAction({
  ...base,
  id: 'marketing.segments.get',
  method: 'GET',
  path: '/marketing/segments/{segmentId}',
  summary: S('Público de marketing', 'Marketing audience', 'Público de marketing'),
  permission: PERM.SEGMENT_READ,
  audit: 'none',
  ai: 'read',
  input: z.object({ segmentId: zId() }),
  output: zSegment,
  handler: async (ctx, input) => {
    const s = await readableSegment(ctx, input.segmentId, PERM.SEGMENT_READ, { includeArchived: true });
    return segmentOut(s, (await usage(ctx, [s.id])).get(s.id) ?? 0);
  },
});

export const countSegmentAction = defineAction({
  ...base,
  id: 'marketing.segments.count',
  method: 'POST',
  path: '/marketing/segments/count',
  summary: S('Contar quem está em um público (ao vivo)', 'Count who is in an audience (live)', 'Contar quién está en un público (en vivo)'),
  permission: PERM.SEGMENT_READ,
  audit: 'read',
  ai: 'propose',
  successStatus: 200,
  rateLimit: { max: 120, windowSeconds: 60, by: 'user' },
  input: z.object({ filters: zFilters, clinicId: zId().nullable().optional(), segmentId: zId().optional() }),
  output: zCount,
  handler: async (ctx, input) => {
    let clinicId = input.clinicId ?? null;
    let filters = input.filters;
    if (input.segmentId) {
      const s = await readableSegment(ctx, input.segmentId, PERM.SEGMENT_READ, { includeArchived: true });
      clinicId = s.clinicId;
      filters = s.filters;
    }
    if (clinicId) await assertClinicOfOrg(ctx, clinicId);
    if (!clinicId && !canUnit(ctx, PERM.SEGMENT_READ, null) && ctx.tenant.clinicId) clinicId = ctx.tenant.clinicId;
    requireUnit(ctx, PERM.SEGMENT_READ, clinicId);
    return countFor(ctx, filters, clinicId);
  },
});

async function snapshot(ctx: ActionContext, id: string, filters: SegmentFilters, clinicId: string | null) {
  const n = await countFor(ctx, filters, clinicId);
  await ctx.tx.update(marketingSegments).set({ lastCount: n.matched, lastEligible: n.eligible, lastCountedAt: ctx.services.now() }).where(eq(marketingSegments.id, id));
  return n;
}

export const createSegment = defineAction({
  ...base,
  id: 'marketing.segments.create',
  method: 'POST',
  path: '/marketing/segments',
  summary: S('Criar público de marketing', 'Create a marketing audience', 'Crear público de marketing'),
  permission: PERM.SEGMENT_MANAGE,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 201,
  input: z.object({ name: zName, description: z.string().trim().max(500).nullish(), clinicId: zId().nullable(), filters: zFilters }),
  output: zSegment,
  handler: async (ctx, input) => {
    requireActor(ctx);
    if (input.clinicId) await assertClinicOfOrg(ctx, input.clinicId);
    requireUnit(ctx, PERM.SEGMENT_MANAGE, input.clinicId);
    const id = newId();
    await ctx.tx.insert(marketingSegments).values({ id, organizationId: orgOf(ctx), clinicId: input.clinicId, name: input.name, description: input.description ?? null, filters: input.filters });
    const n = await snapshot(ctx, id, input.filters, input.clinicId);
    await ctx.audit({ action: 'marketing.segments.create', targetType: 'marketing_segment', targetId: id, after: { name: input.name, clinicId: input.clinicId, filters: input.filters, matched: n.matched } });
    return segmentOut(await loadSegment(ctx, id), 0);
  },
});

export const updateSegment = defineAction({
  ...base,
  id: 'marketing.segments.update',
  method: 'PATCH',
  path: '/marketing/segments/{segmentId}',
  summary: S('Editar público de marketing', 'Edit a marketing audience', 'Editar público de marketing'),
  permission: PERM.SEGMENT_MANAGE,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ segmentId: zId(), name: zName.optional(), description: z.string().trim().max(500).nullish(), filters: zFilters.optional() }),
  output: zSegment,
  handler: async (ctx, input) => {
    const s = await loadSegment(ctx, input.segmentId, { lock: true });
    requireUnit(ctx, PERM.SEGMENT_MANAGE, s.clinicId);
    // A segment behind a campaign under review or being sent keeps what was approved.
    const [busy] = await ctx.tx
      .select({ id: marketingCampaigns.id })
      .from(marketingCampaigns)
      .where(and(eq(marketingCampaigns.segmentId, s.id), isNull(marketingCampaigns.deletedAt), inArray(marketingCampaigns.status, ['in_review', 'scheduled', 'sending', 'paused'])))
      .limit(1);
    if (busy && input.filters) throw new AppError('conflict', { details: { reason: 'segment_in_use', campaignId: busy.id } });
    const patch = {
      ...(input.name ? { name: input.name } : {}),
      ...(input.description !== undefined ? { description: input.description ?? null } : {}),
      ...(input.filters ? { filters: input.filters } : {}),
    };
    if (Object.keys(patch).length) await ctx.tx.update(marketingSegments).set(patch).where(eq(marketingSegments.id, s.id));
    if (input.filters) await snapshot(ctx, s.id, input.filters, s.clinicId);
    await ctx.audit({ action: 'marketing.segments.update', targetType: 'marketing_segment', targetId: s.id, before: { name: s.name, description: s.description, filters: s.filters }, after: patch });
    const after = await loadSegment(ctx, s.id);
    return segmentOut(after, (await usage(ctx, [s.id])).get(s.id) ?? 0);
  },
});

export const archiveSegment = defineAction({
  ...base,
  id: 'marketing.segments.archive',
  method: 'POST',
  path: '/marketing/segments/{segmentId}/archive',
  summary: S('Arquivar público de marketing', 'Archive a marketing audience', 'Archivar público de marketing'),
  permission: PERM.SEGMENT_MANAGE,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ segmentId: zId(), reason: zReason() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const s = await loadSegment(ctx, input.segmentId, { lock: true });
    requireUnit(ctx, PERM.SEGMENT_MANAGE, s.clinicId);
    const [busy] = await ctx.tx
      .select({ id: marketingCampaigns.id })
      .from(marketingCampaigns)
      .where(and(eq(marketingCampaigns.segmentId, s.id), isNull(marketingCampaigns.deletedAt), inArray(marketingCampaigns.status, ['draft', 'in_review', 'scheduled', 'sending', 'paused'])))
      .limit(1);
    if (busy) throw new AppError('conflict', { details: { reason: 'segment_in_use', campaignId: busy.id } });
    await ctx.tx.update(marketingSegments).set({ deletedAt: ctx.services.now(), deletedBy: actor.userId, deletionReason: input.reason }).where(eq(marketingSegments.id, s.id));
    await ctx.audit({ action: 'marketing.segments.archive', targetType: 'marketing_segment', targetId: s.id, reason: input.reason, before: { name: s.name } });
    return OK;
  },
});

export const restoreSegment = defineAction({
  ...base,
  id: 'marketing.segments.restore',
  method: 'POST',
  path: '/marketing/segments/{segmentId}/restore',
  summary: S('Restaurar público de marketing', 'Restore a marketing audience', 'Restaurar público de marketing'),
  permission: PERM.SEGMENT_MANAGE,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ segmentId: zId() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const s = await loadSegment(ctx, input.segmentId, { includeArchived: true, lock: true });
    requireUnit(ctx, PERM.SEGMENT_MANAGE, s.clinicId);
    if (!s.deletedAt) return OK;
    await ctx.tx.update(marketingSegments).set({ deletedAt: null, deletedBy: null, deletionReason: null }).where(eq(marketingSegments.id, s.id));
    await ctx.audit({ action: 'marketing.segments.restore', targetType: 'marketing_segment', targetId: s.id, before: { deletedAt: iso(s.deletedAt), reason: s.deletionReason } });
    return OK;
  },
});

const zReachability = z.enum([...EXCLUSION_REASONS, 'reachable']);

export const segmentMembers = defineAction({
  ...base,
  id: 'marketing.segments.members',
  method: 'GET',
  path: '/marketing/segments/{segmentId}/members',
  summary: S('Pacientes de um público', 'Patients in an audience', 'Pacientes de un público'),
  permission: PERM.AUDIENCE_READ,
  audit: 'read',
  ai: 'never',
  input: z.object({ segmentId: zId(), ...zPageInput }),
  output: z.object({
    items: z.array(z.object({ patientId: zId(), name: z.string(), lastVisitAt: zIso().nullable(), whatsapp: zReachability, email: zReachability })),
    nextCursor: z.string().nullable(),
  }),
  handler: async (ctx, input) => {
    const s = await readableSegment(ctx, input.segmentId, PERM.AUDIENCE_READ, { includeArchived: true });
    const fc = await filterContext(ctx, s.clinicId);
    const limit = Math.min(pageLimit(input.limit), 100);
    const cursor = readCursor(input.cursor, 1);
    const r = await ctx.tx.execute<{ id: string; wa: string | null; em: string | null }>(sql`
      select p.id, ${exclusionSql('whatsapp', fc.now)} as wa, ${exclusionSql('email', fc.now)} as em
      from patients p where ${segmentWhere(s.filters, fc)}
        ${cursor ? sql`and p.id > ${cursor[0]}::uuid` : sql``}
      order by p.id limit ${limit + 1}`);
    const page = r.rows.slice(0, limit);
    const rows = page.length ? await ctx.tx.select().from(patients).where(inArray(patients.id, page.map((x) => x.id))) : [];
    const byId = new Map(rows.map((p) => [p.id, p]));
    const items = [];
    for (const x of page) {
      const p = byId.get(x.id);
      if (!p) continue;
      items.push({ patientId: p.id, name: await patientDisplayName(ctx, p), lastVisitAt: isoOrNull(p.lastVisitAt), whatsapp: (x.wa ?? 'reachable') as z.infer<typeof zReachability>, email: (x.em ?? 'reachable') as z.infer<typeof zReachability> });
    }
    const last = page[page.length - 1];
    await ctx.audit({ action: 'marketing.segments.members', targetType: 'marketing_segment', targetId: s.id, metadata: { patients: items.length } });
    return { items, nextCursor: r.rows.length > limit && last ? encodeCursor([last.id]) : null };
  },
});

export const segmentActions = [listSegments, getSegment, countSegmentAction, createSegment, updateSegment, archiveSegment, restoreSegment, segmentMembers];
export { CHANNELS };
