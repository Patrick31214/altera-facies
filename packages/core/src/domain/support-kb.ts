import { and, asc, desc, eq, isNotNull, isNull, max, sql } from 'drizzle-orm';
import { z } from 'zod';
import { helpArticleVersions, helpArticles, newId, type Tx } from '@af/db';
import { defineAction } from '../actions/define';
import type { ActionContext } from '../actions/types';
import { AppError } from '../errors';
import { articleRef } from '../support/kb';
import { S, iso, isoOrNull, okOutput, OK, requireActor, zId, zIso, zLocale, zReason } from './shared';

const platform = { auth: 'session' as const, tenant: 'none' as const, tags: ['founder', 'help'] };
const zAudience = z.enum(['public', 'in_app', 'both']);

const zVersion = z.object({ id: zId(), locale: zLocale(), version: z.number().int(), status: z.enum(['draft', 'published', 'superseded']), title: z.string(), summary: z.string(), body: z.string(), publishedAt: zIso().nullable(), updatedAt: zIso() });
const zManagedArticle = z.object({
  id: zId(),
  slug: z.string(),
  ref: z.string(),
  categoryId: zId().nullable(),
  audience: zAudience,
  position: z.number().int(),
  viewCount: z.number().int(),
  deleted: z.boolean(),
  locales: z.array(z.object({ locale: zLocale(), published: zVersion.nullable(), draft: zVersion.nullable() })),
  updatedAt: zIso(),
});

const versionOut = (v: typeof helpArticleVersions.$inferSelect): z.input<typeof zVersion> => ({
  id: v.id,
  locale: v.locale,
  version: v.version,
  status: v.status,
  title: v.title,
  summary: v.summary,
  body: v.body,
  publishedAt: isoOrNull(v.publishedAt),
  updatedAt: iso(v.updatedAt),
});

async function categoryRanks(tx: Tx): Promise<Map<string, number>> {
  const r = await tx.execute<{ id: string; rank: number }>(sql`select id, row_number() over (order by display_order, id)::int as rank from support_categories where deleted_at is null`);
  return new Map(r.rows.map((x) => [x.id, Number(x.rank)]));
}

async function managedOut(tx: Tx, rows: (typeof helpArticles.$inferSelect)[]): Promise<z.input<typeof zManagedArticle>[]> {
  if (!rows.length) return [];
  const ranks = await categoryRanks(tx);
  const versions = await tx
    .select()
    .from(helpArticleVersions)
    .where(and(sql`${helpArticleVersions.articleId} in ${rows.map((r) => r.id)}`, isNull(helpArticleVersions.deletedAt), sql`${helpArticleVersions.status} in ('draft', 'published')`));
  return rows.map((a) => ({
    id: a.id,
    slug: a.slug,
    ref: articleRef(a.categoryId ? (ranks.get(a.categoryId) ?? null) : null, a.position),
    categoryId: a.categoryId,
    audience: a.audience,
    position: a.position,
    viewCount: a.viewCount,
    deleted: a.deletedAt !== null,
    locales: (['pt-BR', 'en', 'es'] as const).map((locale) => {
      const p = versions.find((v) => v.articleId === a.id && v.locale === locale && v.status === 'published');
      const d = versions.find((v) => v.articleId === a.id && v.locale === locale && v.status === 'draft');
      return { locale, published: p ? versionOut(p) : null, draft: d ? versionOut(d) : null };
    }),
    updatedAt: iso(a.updatedAt),
  }));
}

async function articleFor(ctx: ActionContext, id: string, opts: { deleted?: boolean } = {}) {
  const [a] = await ctx.tx
    .select()
    .from(helpArticles)
    .where(and(eq(helpArticles.id, id), opts.deleted ? isNotNull(helpArticles.deletedAt) : isNull(helpArticles.deletedAt)))
    .for('update');
  if (!a) throw new AppError('not_found', { details: { resource: 'article' } });
  return a;
}

export const kbList = defineAction({
  ...platform,
  id: 'platform.kb.list',
  method: 'GET',
  path: '/founder/help/articles',
  summary: S('Artigos da central de ajuda (rascunhos e publicados)', 'Help-center articles (drafts and published)', 'Artículos del centro de ayuda (borradores y publicados)'),
  permission: 'platform.ticket.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ view: z.enum(['current', 'deleted']).default('current'), categoryId: zId().optional() }),
  output: z.object({ items: z.array(zManagedArticle) }),
  handler: async (ctx, input) => {
    const rows = await ctx.tx
      .select()
      .from(helpArticles)
      .where(and(input.view === 'deleted' ? isNotNull(helpArticles.deletedAt) : isNull(helpArticles.deletedAt), input.categoryId ? eq(helpArticles.categoryId, input.categoryId) : undefined))
      .orderBy(asc(helpArticles.categoryId), asc(helpArticles.position), asc(helpArticles.slug))
      .limit(1000);
    return { items: await managedOut(ctx.tx, rows) };
  },
});

export const kbGet = defineAction({
  ...platform,
  id: 'platform.kb.get',
  method: 'GET',
  path: '/founder/help/articles/{articleId}',
  summary: S('Um artigo da central de ajuda, por idioma', 'A help-center article, by language', 'Un artículo del centro de ayuda, por idioma'),
  permission: 'platform.ticket.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ articleId: zId() }),
  output: zManagedArticle.extend({ history: z.array(zVersion) }),
  handler: async (ctx, input) => {
    const [a] = await ctx.tx.select().from(helpArticles).where(eq(helpArticles.id, input.articleId));
    if (!a) throw new AppError('not_found', { details: { resource: 'article' } });
    const [out] = await managedOut(ctx.tx, [a]);
    const history = await ctx.tx.select().from(helpArticleVersions).where(eq(helpArticleVersions.articleId, a.id)).orderBy(asc(helpArticleVersions.locale), desc(helpArticleVersions.version)).limit(200);
    return { ...out!, history: history.map(versionOut) };
  },
});

const zContent = { title: z.string().trim().min(3).max(200), summary: z.string().trim().max(500).default(''), body: z.string().trim().min(1).max(100_000) };

export const kbCreate = defineAction({
  ...platform,
  id: 'platform.kb.create',
  method: 'POST',
  path: '/founder/help/articles',
  summary: S('Escrever um artigo (rascunho)', 'Write an article (draft)', 'Escribir un artículo (borrador)'),
  permission: 'platform.kb.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    slug: z.string().trim().toLowerCase().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(120),
    categoryId: zId().nullable().default(null),
    audience: zAudience.default('both'),
    position: z.number().int().min(0).max(10_000).default(1),
    locale: zLocale().default('pt-BR'),
    ...zContent,
  }),
  output: zManagedArticle,
  handler: async (ctx, input) => {
    const id = newId();
    await ctx.tx.insert(helpArticles).values({ id, slug: input.slug, categoryId: input.categoryId, audience: input.audience, position: input.position });
    await ctx.tx.insert(helpArticleVersions).values({ id: newId(), articleId: id, locale: input.locale, version: 1, status: 'draft', title: input.title, summary: input.summary, body: input.body });
    const [a] = await ctx.tx.select().from(helpArticles).where(eq(helpArticles.id, id));
    await ctx.audit({ action: 'platform.kb.create', targetType: 'help_article', targetId: id, after: { slug: input.slug, locale: input.locale } });
    return (await managedOut(ctx.tx, [a!]))[0]!;
  },
});

export const kbUpdate = defineAction({
  ...platform,
  id: 'platform.kb.update',
  method: 'PATCH',
  path: '/founder/help/articles/{articleId}',
  summary: S('Mudar categoria, público ou ordem de um artigo', 'Change an article’s category, audience or order', 'Cambiar la categoría, el público o el orden de un artículo'),
  permission: 'platform.kb.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ articleId: zId(), slug: z.string().trim().toLowerCase().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(120).optional(), categoryId: zId().nullable().optional(), audience: zAudience.optional(), position: z.number().int().min(0).max(10_000).optional() }),
  output: zManagedArticle,
  handler: async (ctx, input) => {
    const a = await articleFor(ctx, input.articleId);
    const patch: Partial<typeof helpArticles.$inferInsert> = {};
    for (const k of ['slug', 'categoryId', 'audience', 'position'] as const) if (input[k] !== undefined) (patch as Record<string, unknown>)[k] = input[k];
    const [row] = await ctx.tx.update(helpArticles).set(patch).where(eq(helpArticles.id, a.id)).returning();
    await ctx.audit({ action: 'platform.kb.update', targetType: 'help_article', targetId: a.id, before: { slug: a.slug, categoryId: a.categoryId, audience: a.audience, position: a.position }, after: patch });
    return (await managedOut(ctx.tx, [row!]))[0]!;
  },
});

export const kbSaveDraft = defineAction({
  ...platform,
  id: 'platform.kb.save_draft',
  method: 'PUT',
  path: '/founder/help/articles/{articleId}/locales/{locale}',
  summary: S('Salvar o rascunho de um idioma', 'Save a language’s draft', 'Guardar el borrador de un idioma'),
  permission: 'platform.kb.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ articleId: zId(), locale: zLocale(), ...zContent }),
  output: zManagedArticle,
  handler: async (ctx, input) => {
    const a = await articleFor(ctx, input.articleId);
    const [draft] = await ctx.tx.select().from(helpArticleVersions).where(and(eq(helpArticleVersions.articleId, a.id), eq(helpArticleVersions.locale, input.locale), eq(helpArticleVersions.status, 'draft'), isNull(helpArticleVersions.deletedAt)));
    if (draft) {
      await ctx.tx.update(helpArticleVersions).set({ title: input.title, summary: input.summary, body: input.body }).where(eq(helpArticleVersions.id, draft.id));
    } else {
      const [m] = await ctx.tx.select({ v: max(helpArticleVersions.version) }).from(helpArticleVersions).where(and(eq(helpArticleVersions.articleId, a.id), eq(helpArticleVersions.locale, input.locale)));
      await ctx.tx.insert(helpArticleVersions).values({ id: newId(), articleId: a.id, locale: input.locale, version: (m?.v ?? 0) + 1, status: 'draft', title: input.title, summary: input.summary, body: input.body });
    }
    await ctx.tx.update(helpArticles).set({ updatedAt: ctx.services.now() }).where(eq(helpArticles.id, a.id));
    return (await managedOut(ctx.tx, [a]))[0]!;
  },
});

export const kbPublish = defineAction({
  ...platform,
  id: 'platform.kb.publish',
  method: 'POST',
  path: '/founder/help/articles/{articleId}/locales/{locale}/publish',
  summary: S('Publicar o rascunho de um idioma (a versão anterior fica no histórico)', 'Publish a language’s draft (the previous version stays in the history)', 'Publicar el borrador de un idioma (la versión anterior queda en el historial)'),
  permission: 'platform.kb.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ articleId: zId(), locale: zLocale() }),
  output: zManagedArticle,
  handler: async (ctx, input) => {
    const a = await articleFor(ctx, input.articleId);
    const [draft] = await ctx.tx.select().from(helpArticleVersions).where(and(eq(helpArticleVersions.articleId, a.id), eq(helpArticleVersions.locale, input.locale), eq(helpArticleVersions.status, 'draft'), isNull(helpArticleVersions.deletedAt))).for('update');
    if (!draft) throw new AppError('invalid_state', { details: { reason: 'no_draft' } });
    await ctx.tx
      .update(helpArticleVersions)
      .set({ status: 'superseded' })
      .where(and(eq(helpArticleVersions.articleId, a.id), eq(helpArticleVersions.locale, input.locale), eq(helpArticleVersions.status, 'published')));
    await ctx.tx.update(helpArticleVersions).set({ status: 'published', publishedAt: ctx.services.now(), publishedBy: requireActor(ctx).userId }).where(eq(helpArticleVersions.id, draft.id));
    await ctx.audit({ action: 'platform.kb.publish', targetType: 'help_article', targetId: a.id, after: { locale: input.locale, version: draft.version } });
    return (await managedOut(ctx.tx, [a]))[0]!;
  },
});

export const kbUnpublish = defineAction({
  ...platform,
  id: 'platform.kb.unpublish',
  method: 'POST',
  path: '/founder/help/articles/{articleId}/locales/{locale}/unpublish',
  summary: S('Despublicar um idioma (volta a rascunho se não houver outro)', 'Unpublish a language (becomes the draft when there is none)', 'Despublicar un idioma (vuelve a borrador si no hay otro)'),
  permission: 'platform.kb.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ articleId: zId(), locale: zLocale(), reason: zReason() }),
  output: zManagedArticle,
  handler: async (ctx, input) => {
    const a = await articleFor(ctx, input.articleId);
    const [pub] = await ctx.tx.select().from(helpArticleVersions).where(and(eq(helpArticleVersions.articleId, a.id), eq(helpArticleVersions.locale, input.locale), eq(helpArticleVersions.status, 'published'))).for('update');
    if (!pub) throw new AppError('invalid_state', { details: { reason: 'not_published' } });
    const [draft] = await ctx.tx.select().from(helpArticleVersions).where(and(eq(helpArticleVersions.articleId, a.id), eq(helpArticleVersions.locale, input.locale), eq(helpArticleVersions.status, 'draft'), isNull(helpArticleVersions.deletedAt)));
    await ctx.tx.update(helpArticleVersions).set({ status: draft ? 'superseded' : 'draft' }).where(eq(helpArticleVersions.id, pub.id));
    await ctx.audit({ action: 'platform.kb.unpublish', targetType: 'help_article', targetId: a.id, reason: input.reason, after: { locale: input.locale } });
    return (await managedOut(ctx.tx, [a]))[0]!;
  },
});

export const kbDelete = defineAction({
  ...platform,
  id: 'platform.kb.delete',
  method: 'POST',
  path: '/founder/help/articles/{articleId}/delete',
  summary: S('Mover um artigo para a lixeira (recuperável)', 'Move an article to the trash (restorable)', 'Mover un artículo a la papelera (recuperable)'),
  permission: 'platform.kb.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ articleId: zId(), reason: zReason() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const a = await articleFor(ctx, input.articleId);
    await ctx.tx.update(helpArticles).set({ deletedAt: ctx.services.now(), deletedBy: ctx.actor?.userId ?? null, deletionReason: input.reason }).where(eq(helpArticles.id, a.id));
    await ctx.audit({ action: 'platform.kb.delete', targetType: 'help_article', targetId: a.id, reason: input.reason });
    return OK;
  },
});

export const kbRestore = defineAction({
  ...platform,
  id: 'platform.kb.restore',
  method: 'POST',
  path: '/founder/help/articles/{articleId}/restore',
  summary: S('Restaurar um artigo da lixeira', 'Restore an article from the trash', 'Restaurar un artículo de la papelera'),
  permission: 'platform.kb.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ articleId: zId() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const a = await articleFor(ctx, input.articleId, { deleted: true });
    await ctx.tx.update(helpArticles).set({ deletedAt: null }).where(eq(helpArticles.id, a.id));
    await ctx.audit({ action: 'platform.kb.restore', targetType: 'help_article', targetId: a.id });
    return OK;
  },
});

export const supportKbActions = [kbList, kbGet, kbCreate, kbUpdate, kbSaveDraft, kbPublish, kbUnpublish, kbDelete, kbRestore];
