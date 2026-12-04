import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { analyticsSalts, newId, siteEvents, type Tx } from '@af/db';
import { hmacSha256 } from '../crypto/primitives';

/**
 * First-party, privacy-friendly analytics for the pre-launch site: no cookies, no third parties, no
 * personal data. A random salt per day (destroyed after two days) hashes the visitor (IP + user
 * agent) and the client's random session id, so visits of different days can never be linked and
 * nobody — not even us — can recover an address.
 */
export const SITE_EVENT_TYPES = ['pageview', 'cta_click', 'video_play', 'form_start', 'form_submit'] as const;

/** UTC calendar day. */
export const dayOf = (d: Date) => d.toISOString().slice(0, 10);

export async function saltFor(tx: Tx, day: string): Promise<Buffer> {
  await tx.insert(analyticsSalts).values({ day, salt: randomBytes(32) }).onConflictDoNothing();
  const r = await tx.execute<{ salt: Buffer }>(sql`select salt from analytics_salts where day = ${day}::date`);
  return Buffer.from(r.rows[0]!.salt);
}

export interface IncomingEvent {
  readonly type: (typeof SITE_EVENT_TYPES)[number];
  readonly path: string;
  readonly country: string | null;
  readonly locale: string | null;
  readonly referrer?: string | null | undefined;
  readonly utm?: { source?: string | undefined; medium?: string | undefined; campaign?: string | undefined } | undefined;
  readonly sessionId: string;
}

/** Only the host of an external referrer is kept (never a full URL with parameters). */
export function referrerHost(referrer: string | null | undefined): string | null {
  if (!referrer) return null;
  try {
    return new URL(referrer).host.slice(0, 200) || null;
  } catch {
    return null;
  }
}

/** Paths are kept without query strings or fragments (they could carry tokens or e-mails). */
export function cleanPath(path: string): string {
  const p = path.split(/[?#]/)[0] ?? '/';
  return (p.startsWith('/') ? p : `/${p}`).slice(0, 300);
}

export async function ingestEvents(tx: Tx, events: readonly IncomingEvent[], meta: { ip: string | null; userAgent: string | null; now: Date }): Promise<number> {
  if (!events.length) return 0;
  const day = dayOf(meta.now);
  const salt = await saltFor(tx, day);
  const visitor = hmacSha256(salt, `v:${meta.ip ?? ''}:${meta.userAgent ?? ''}`);
  await tx.insert(siteEvents).values(
    events.map((e) => ({
      id: newId(),
      occurredAt: meta.now,
      type: e.type,
      path: cleanPath(e.path),
      countryCode: e.country && /^[A-Z]{2}$/.test(e.country) ? e.country : null,
      locale: e.locale && ['pt-BR', 'en', 'es'].includes(e.locale) ? e.locale : null,
      referrerHost: referrerHost(e.referrer),
      utmSource: e.utm?.source?.slice(0, 100) ?? null,
      utmMedium: e.utm?.medium?.slice(0, 100) ?? null,
      utmCampaign: e.utm?.campaign?.slice(0, 100) ?? null,
      sessionHash: hmacSha256(salt, `s:${e.sessionId}`),
      visitorHash: visitor,
    })),
  );
  return events.length;
}

/**
 * Recomputes the daily rollups of the given days from the raw events (idempotent upserts), creates
 * the next partitions and destroys salts older than two days.
 */
export async function rollupAnalytics(tx: Tx, now: Date, days = 2): Promise<{ rows: number; saltsDestroyed: number }> {
  await tx.execute(sql`select af_ensure_monthly_partitions('site_events', 1, 3)`);
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - (days - 1)));
  const r = await tx.execute(sql`
    insert into site_metrics_daily (day, country_code, locale, utm_source, utm_campaign, pageviews, sessions, visitors,
      cta_clicks, video_plays, form_starts, form_submits, updated_at)
    select (occurred_at at time zone 'UTC')::date, coalesce(country_code, ''), coalesce(locale, ''), coalesce(utm_source, ''), coalesce(utm_campaign, ''),
      count(*) filter (where type = 'pageview'),
      count(distinct session_hash),
      count(distinct visitor_hash),
      count(*) filter (where type = 'cta_click'),
      count(*) filter (where type = 'video_play'),
      count(*) filter (where type = 'form_start'),
      count(*) filter (where type = 'form_submit'),
      now()
    from site_events
    where occurred_at >= ${from.toISOString()}::timestamptz
    group by 1, 2, 3, 4, 5
    on conflict (day, country_code, locale, utm_source, utm_campaign) do update set
      pageviews = excluded.pageviews, sessions = excluded.sessions, visitors = excluded.visitors,
      cta_clicks = excluded.cta_clicks, video_plays = excluded.video_plays, form_starts = excluded.form_starts,
      form_submits = excluded.form_submits, updated_at = now()`);
  const destroyed = await tx.execute(sql`delete from analytics_salts where day < (${dayOf(now)}::date - 1)`);
  return { rows: r.rowCount ?? 0, saltsDestroyed: destroyed.rowCount ?? 0 };
}
