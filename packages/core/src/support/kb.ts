import { sql } from 'drizzle-orm';
import type { Tx } from '@af/db';

/** The knowledge base: published per-locale versions, full-text search in each language. */
export type KbLocale = 'pt-BR' | 'en' | 'es';
export type Audience = 'public' | 'in_app';

const CONFIG: Record<KbLocale, string> = { 'pt-BR': 'portuguese', en: 'english', es: 'spanish' };

export interface KbArticleSummary {
  readonly id: string;
  readonly slug: string;
  readonly ref: string;
  readonly categoryId: string | null;
  readonly categoryKey: string | null;
  readonly locale: KbLocale;
  readonly title: string;
  readonly summary: string;
  readonly publishedAt: string | null;
}

interface Row extends Record<string, unknown> {
  id: string;
  slug: string;
  category_id: string | null;
  category_key: string | null;
  category_rank: number | null;
  position: number;
  locale: KbLocale;
  title: string;
  summary: string;
  body?: string;
  published_at: Date | null;
}

const audienceSql = (audience: Audience) => (audience === 'public' ? sql`a.audience in ('public', 'both')` : sql`a.audience in ('in_app', 'both')`);

/** "4.2": the category's place in the help center and the article's place in the category. */
export const articleRef = (categoryRank: number | null, position: number) => `${categoryRank ?? 0}.${position}`;

const summaryOf = (r: Row): KbArticleSummary => ({
  id: r.id,
  slug: r.slug,
  ref: articleRef(r.category_rank === null ? null : Number(r.category_rank), Number(r.position)),
  categoryId: r.category_id,
  categoryKey: r.category_key,
  locale: r.locale,
  title: r.title,
  summary: r.summary,
  publishedAt: r.published_at ? new Date(r.published_at).toISOString() : null,
});

const BASE = sql`
  with ranks as (
    select id, key, row_number() over (order by display_order, id)::int as rank from support_categories where deleted_at is null
  )`;

/**
 * Published articles for an audience: with a query, ranked full-text matches in the locale's
 * language; without one, every article (in the locale, falling back to pt-BR) by category and position.
 */
export async function searchArticles(tx: Tx, input: { locale: KbLocale; audience: Audience; q?: string | null; categoryId?: string | null; limit?: number }): Promise<KbArticleSummary[]> {
  const limit = Math.min(100, input.limit ?? 50);
  const q = input.q?.trim();
  if (q) {
    const cfg = CONFIG[input.locale];
    const r = await tx.execute<Row>(sql`${BASE}
      select a.id, a.slug, a.category_id, r.key as category_key, r.rank as category_rank, a.position, v.locale, v.title, v.summary, v.published_at
      from help_article_versions v
      join help_articles a on a.id = v.article_id and a.deleted_at is null
      left join ranks r on r.id = a.category_id,
      websearch_to_tsquery(${cfg}::regconfig, ${q}) query
      where v.status = 'published' and v.deleted_at is null and v.locale = ${input.locale} and ${audienceSql(input.audience)}
        and v.search_vector @@ query
        ${input.categoryId ? sql`and a.category_id = ${input.categoryId}` : sql``}
      order by ts_rank(v.search_vector, query) desc, a.position
      limit ${limit}`);
    return r.rows.map(summaryOf);
  }
  const r = await tx.execute<Row>(sql`${BASE}
    select * from (
      select distinct on (a.id) a.id, a.slug, a.category_id, r.key as category_key, r.rank as category_rank, a.position, v.locale, v.title, v.summary, v.published_at
      from help_article_versions v
      join help_articles a on a.id = v.article_id and a.deleted_at is null
      left join ranks r on r.id = a.category_id
      where v.status = 'published' and v.deleted_at is null and v.locale in (${input.locale}, 'pt-BR') and ${audienceSql(input.audience)}
        ${input.categoryId ? sql`and a.category_id = ${input.categoryId}` : sql``}
      order by a.id, (v.locale = ${input.locale}) desc
    ) x
    order by category_rank nulls last, position, title
    limit ${limit}`);
  return r.rows.map(summaryOf);
}

export interface KbArticle extends KbArticleSummary {
  readonly body: string;
  readonly locales: readonly KbLocale[];
}

/** One published article by slug, in the locale or pt-BR. Counts the view. */
export async function publishedArticle(tx: Tx, input: { slug: string; locale: KbLocale; audience: Audience; countView?: boolean }): Promise<KbArticle | null> {
  const r = await tx.execute<Row & { locales: KbLocale[] }>(sql`${BASE}
    select a.id, a.slug, a.category_id, r.key as category_key, r.rank as category_rank, a.position, v.locale, v.title, v.summary, v.body, v.published_at,
      (select array_agg(x.locale order by x.locale) from help_article_versions x where x.article_id = a.id and x.status = 'published' and x.deleted_at is null) as locales
    from help_articles a
    join help_article_versions v on v.article_id = a.id and v.status = 'published' and v.deleted_at is null and v.locale in (${input.locale}, 'pt-BR')
    left join ranks r on r.id = a.category_id
    where a.slug = ${input.slug} and a.deleted_at is null and ${audienceSql(input.audience)}
    order by (v.locale = ${input.locale}) desc
    limit 1`);
  const row = r.rows[0];
  if (!row) return null;
  if (input.countView) await tx.execute(sql`update help_articles set view_count = view_count + 1 where id = ${row.id}`);
  return { ...summaryOf(row), body: row.body ?? '', locales: row.locales ?? [] };
}

/** Articles that best match a ticket (for AI suggestions and the agent's side panel). */
export async function articlesForTicket(tx: Tx, input: { locale: KbLocale; text: string; limit?: number }): Promise<(KbArticleSummary & { body: string })[]> {
  const cfg = CONFIG[input.locale];
  const words = input.text
    .toLowerCase()
    .normalize('NFC')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 2)
    .slice(0, 12);
  if (!words.length) return [];
  const r = await tx.execute<Row>(sql`${BASE}
    select a.id, a.slug, a.category_id, r.key as category_key, r.rank as category_rank, a.position, v.locale, v.title, v.summary, v.body, v.published_at
    from help_article_versions v
    join help_articles a on a.id = v.article_id and a.deleted_at is null
    left join ranks r on r.id = a.category_id,
    to_tsquery(${cfg}::regconfig, ${words.map((w) => w.replace(/'/g, '')).join(' | ')}) query
    where v.status = 'published' and v.deleted_at is null and v.locale = ${input.locale} and v.search_vector @@ query
    order by ts_rank(v.search_vector, query) desc
    limit ${input.limit ?? 3}`);
  return r.rows.map((row) => ({ ...summaryOf(row), body: row.body ?? '' }));
}

export async function publishedCount(tx: Tx, locale: KbLocale): Promise<number> {
  const r = await tx.execute<{ n: number }>(sql`
    select count(distinct v.article_id)::int as n from help_article_versions v join help_articles a on a.id = v.article_id and a.deleted_at is null
    where v.status = 'published' and v.deleted_at is null and v.locale = ${locale}`);
  return Number(r.rows[0]?.n ?? 0);
}
