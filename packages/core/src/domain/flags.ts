import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { featureFlagOverrides, featureFlags, newId, type DbOrTx } from '@af/db';
import { defineAction } from '../actions/define';
import { AppError } from '../errors';
import { S, zId } from './shared';

const platform = { auth: 'session' as const, tenant: 'none' as const, tags: ['founder', 'flags'] };

const zFlag = z.object({
  id: zId(),
  key: z.string(),
  description: z.string(),
  defaultEnabled: z.boolean(),
  overrides: z.array(z.object({ id: zId(), organizationId: zId().nullable(), userId: zId().nullable(), enabled: z.boolean() })),
});

export const listFlags = defineAction({
  ...platform,
  id: 'platform.flag.list',
  method: 'GET',
  path: '/founder/flags',
  summary: S('Feature flags', 'Feature flags', 'Feature flags'),
  permission: 'platform.flag.manage',
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: z.object({ items: z.array(zFlag) }),
  handler: async (ctx) => {
    const flags = await ctx.tx.select().from(featureFlags).where(isNull(featureFlags.deletedAt)).orderBy(asc(featureFlags.key));
    const overrides = await ctx.tx.select().from(featureFlagOverrides).where(isNull(featureFlagOverrides.deletedAt));
    return {
      items: flags.map((f) => ({
        id: f.id,
        key: f.key,
        description: f.description,
        defaultEnabled: f.defaultEnabled,
        overrides: overrides.filter((o) => o.flagId === f.id).map((o) => ({ id: o.id, organizationId: o.organizationId, userId: o.userId, enabled: o.enabled })),
      })),
    };
  },
});

export const upsertFlag = defineAction({
  ...platform,
  id: 'platform.flag.upsert',
  method: 'PUT',
  path: '/founder/flags/{key}',
  summary: S('Criar ou editar uma feature flag', 'Create or edit a feature flag', 'Crear o editar una feature flag'),
  permission: 'platform.flag.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ key: z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$/).max(100), description: z.string().trim().min(3).max(300), defaultEnabled: z.boolean() }),
  output: z.object({ id: zId() }),
  handler: async (ctx, input) => {
    const [existing] = await ctx.tx.select().from(featureFlags).where(and(eq(featureFlags.key, input.key), isNull(featureFlags.deletedAt)));
    if (existing) {
      await ctx.tx.update(featureFlags).set({ description: input.description, defaultEnabled: input.defaultEnabled }).where(eq(featureFlags.id, existing.id));
      await ctx.audit({ action: 'platform.flag.update', targetType: 'feature_flag', targetId: existing.id, before: existing, after: input });
      return { id: existing.id };
    }
    const id = newId();
    await ctx.tx.insert(featureFlags).values({ id, ...input });
    await ctx.audit({ action: 'platform.flag.create', targetType: 'feature_flag', targetId: id, after: input });
    return { id };
  },
});

export const setFlagOverride = defineAction({
  ...platform,
  id: 'platform.flag.override',
  method: 'PUT',
  path: '/founder/flags/{key}/overrides',
  summary: S('Ativar ou desativar uma flag para uma organização ou pessoa', 'Turn a flag on or off for an organization or person', 'Activar o desactivar una flag para una organización o persona'),
  permission: 'platform.flag.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ key: z.string().max(100), organizationId: zId().nullable().optional(), userId: zId().nullable().optional(), enabled: z.boolean().nullable() }),
  output: z.object({ ok: z.literal(true) }),
  handler: async (ctx, input) => {
    if (!input.organizationId && !input.userId) throw new AppError('validation_failed', { details: { fields: { organizationId: 'validation.required' } } });
    const [flag] = await ctx.tx.select().from(featureFlags).where(and(eq(featureFlags.key, input.key), isNull(featureFlags.deletedAt)));
    if (!flag) throw new AppError('not_found');
    const now = ctx.services.now();
    await ctx.tx
      .update(featureFlagOverrides)
      .set({ deletedAt: now, deletedBy: ctx.actor?.userId ?? null, deletionReason: 'replaced' })
      .where(and(eq(featureFlagOverrides.flagId, flag.id), sql`${featureFlagOverrides.organizationId} is not distinct from ${input.organizationId ?? null}`, sql`${featureFlagOverrides.userId} is not distinct from ${input.userId ?? null}`, isNull(featureFlagOverrides.deletedAt)));
    if (input.enabled !== null) {
      await ctx.tx.insert(featureFlagOverrides).values({ id: newId(), flagId: flag.id, organizationId: input.organizationId ?? null, userId: input.userId ?? null, enabled: input.enabled });
    }
    await ctx.audit({ action: 'platform.flag.override', targetType: 'feature_flag', targetId: flag.id, after: input });
    return { ok: true as const };
  },
});

/** Evaluates a flag: user override, then organization override, then the default (missing flag = off). */
export async function isFlagEnabled(db: DbOrTx, key: string, scope: { organizationId?: string | null; userId?: string | null }): Promise<boolean> {
  const r = await db.execute<{ enabled: boolean }>(sql`
    select coalesce(
      (select o.enabled from feature_flag_overrides o where o.flag_id = f.id and o.deleted_at is null and o.user_id = ${scope.userId ?? null} limit 1),
      (select o.enabled from feature_flag_overrides o where o.flag_id = f.id and o.deleted_at is null and o.organization_id = ${scope.organizationId ?? null} and o.user_id is null limit 1),
      f.default_enabled) as enabled
    from feature_flags f where f.key = ${key} and f.deleted_at is null`);
  return r.rows[0]?.enabled === true;
}

export const flagActions = [listFlags, upsertFlag, setFlagOverride];
