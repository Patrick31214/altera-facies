import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '@af/db';
import { zId } from '../shared';
import { PROCEDURE_CATEGORIES, type MarketingSettingsView } from './settings';

/**
 * Audience segments: saved filters over the organization's active patients. Matching is computed
 * in one SQL statement over indexed columns (no per-patient round trips). Who may be *messaged* is a
 * separate, stricter rule (`eligibleSql`): a valid marketing consent (LGPD: the legal basis), an
 * explicit opt-in for the channel with its recorded source, no opt-out (including WhatsApp's
 * "PARAR"/"STOP"), and a contact for the channel. Nobody without opt-in is ever counted as reachable.
 */
const zDaysAgo = z.number().int().min(0).max(3650);
export const zFilters = z
  .object({
    /** Last completed visit between these many days ago. */
    lastVisit: z.object({ minDaysAgo: zDaysAgo.optional(), maxDaysAgo: zDaysAgo.optional() }).optional(),
    /** Had a completed session of one of these procedure categories. */
    procedureCategories: z.array(z.enum(PROCEDURE_CATEGORIES)).min(1).max(10).optional(),
    /** Had a completed session of one of these procedures. */
    procedureIds: z.array(zId()).min(1).max(20).optional(),
    /** Due for a maintenance session (the category's interval, or the procedure's override, has passed). */
    dueForMaintenance: z.boolean().optional(),
    /** Regular patients who stopped coming (last visit well past their usual rhythm). */
    churnRisk: z.boolean().optional(),
    /** No upcoming appointment booked. */
    noUpcomingAppointment: z.boolean().optional(),
    /** Completed visits. */
    visits: z.object({ min: z.number().int().min(0).max(1000).optional(), max: z.number().int().min(0).max(1000).optional() }).optional(),
    /** Age in years (from the birth year). */
    age: z.object({ min: z.number().int().min(0).max(120).optional(), max: z.number().int().min(0).max(120).optional() }).optional(),
    /** Registered in the last N days. */
    newWithinDays: z.number().int().min(1).max(3650).optional(),
    /** Missed an appointment (no-show) in the last N days. */
    noShowWithinDays: z.number().int().min(1).max(3650).optional(),
  })
  .strict()
  .superRefine((f, issue) => {
    if (f.lastVisit?.minDaysAgo !== undefined && f.lastVisit.maxDaysAgo !== undefined && f.lastVisit.maxDaysAgo < f.lastVisit.minDaysAgo)
      issue.addIssue({ code: 'custom', path: ['lastVisit', 'maxDaysAgo'], message: 'validation.range' });
    if (f.visits?.min !== undefined && f.visits.max !== undefined && f.visits.max < f.visits.min)
      issue.addIssue({ code: 'custom', path: ['visits', 'max'], message: 'validation.range' });
    if (f.age?.min !== undefined && f.age.max !== undefined && f.age.max < f.age.min) issue.addIssue({ code: 'custom', path: ['age', 'max'], message: 'validation.range' });
  });
export type SegmentFilters = z.infer<typeof zFilters>;

export interface FilterContext {
  readonly orgId: string;
  /** Patients of this unit only (primary unit, or treated there); null = the whole organization. */
  readonly clinicId: string | null;
  readonly now: Date;
  readonly settings: Pick<MarketingSettingsView, 'categoryIntervals' | 'procedureIntervals'>;
}

/** Days after the due date during which a patient still counts as "due" (later: churn risk). */
export const MAINTENANCE_GRACE_DAYS = 180;
/** A regular patient is at risk when the last visit is this many times their usual gap ago (at least the floor). */
export const CHURN_FACTOR = 1.5;
export const CHURN_FLOOR_DAYS = 90;

const days = (n: number) => sql`make_interval(days => ${n}::int)`;
/** A timestamp parameter, typed for the planner. */
export const ts = (d: Date) => sql`${d.toISOString()}::timestamptz`;
const list = (values: readonly string[]) => sql.join(values.map((v) => sql`${v}`), sql`, `);

/** The last completed session per category of a patient, with the interval that applies to it. */
export function maintenanceDueSql(c: FilterContext, categories: readonly string[] | null): SQL {
  const cat = JSON.stringify(c.settings.categoryIntervals);
  const proc = JSON.stringify(c.settings.procedureIntervals);
  return sql`exists (
    select 1 from (
      select distinct on (pr.category) pr.category, pr.id as procedure_id, coalesce(s.completed_at, s.starts_at) as last_at
      from treatment_sessions s join procedures pr on pr.id = s.procedure_id
      where s.patient_id = p.id and s.status = 'completed' and s.deleted_at is null
        ${categories ? sql`and pr.category in (${list(categories)})` : sql``}
      order by pr.category, coalesce(s.completed_at, s.starts_at) desc
    ) x
    cross join lateral (select coalesce((${proc}::jsonb ->> x.procedure_id::text)::int, (${cat}::jsonb ->> x.category)::int) as every) i
    where i.every is not null
      and x.last_at + make_interval(days => i.every) <= ${ts(c.now)}
      and x.last_at + make_interval(days => i.every + ${MAINTENANCE_GRACE_DAYS}::int) > ${ts(c.now)}
  )`;
}

export function churnRiskSql(c: FilterContext): SQL {
  return sql`exists (
    select 1 from (
      select count(*) as n, min(coalesce(s.completed_at, s.starts_at)) as first_at, max(coalesce(s.completed_at, s.starts_at)) as last_at
      from treatment_sessions s where s.patient_id = p.id and s.status = 'completed' and s.deleted_at is null
    ) v
    where v.n >= 2
      and ${ts(c.now)} - v.last_at > greatest((v.last_at - v.first_at) / (v.n - 1)::float8 * ${CHURN_FACTOR}::float8, ${days(CHURN_FLOOR_DAYS)})
  ) and (p.next_visit_at is null or p.next_visit_at < ${ts(c.now)})`;
}

function inUnit(c: FilterContext): SQL {
  if (!c.clinicId) return sql``;
  return sql`and (p.primary_clinic_id = ${c.clinicId} or exists (select 1 from treatment_sessions su where su.patient_id = p.id and su.clinic_id = ${c.clinicId} and su.deleted_at is null))`;
}

/** WHERE conditions (on `patients p`) of a segment. Active, non-archived patients only. */
export function segmentWhere(f: SegmentFilters, c: FilterContext): SQL {
  const parts: SQL[] = [sql`p.organization_id = ${c.orgId} and p.deleted_at is null and p.status = 'active'`, inUnit(c)];
  const ago = (n: number) => sql`${ts(c.now)} - ${days(n)}`;
  if (f.lastVisit?.minDaysAgo !== undefined) parts.push(sql`and p.last_visit_at <= ${ago(f.lastVisit.minDaysAgo)}`);
  if (f.lastVisit?.maxDaysAgo !== undefined) parts.push(sql`and p.last_visit_at >= ${ago(f.lastVisit.maxDaysAgo)}`);
  if (f.procedureCategories)
    parts.push(sql`and exists (select 1 from treatment_sessions s join procedures pr on pr.id = s.procedure_id
      where s.patient_id = p.id and s.status = 'completed' and s.deleted_at is null
        and pr.category in (${list(f.procedureCategories)}))`);
  if (f.procedureIds)
    parts.push(sql`and exists (select 1 from treatment_sessions s where s.patient_id = p.id and s.status = 'completed' and s.deleted_at is null
        and s.procedure_id in (${sql.join(f.procedureIds.map((id) => sql`${id}::uuid`), sql`, `)}))`);
  if (f.dueForMaintenance) parts.push(sql`and ${maintenanceDueSql(c, f.procedureCategories ?? null)}`);
  if (f.churnRisk) parts.push(sql`and ${churnRiskSql(c)}`);
  if (f.noUpcomingAppointment) parts.push(sql`and (p.next_visit_at is null or p.next_visit_at < ${ts(c.now)})`);
  if (f.visits?.min !== undefined || f.visits?.max !== undefined) {
    const n = sql`(select count(*) from treatment_sessions s where s.patient_id = p.id and s.status = 'completed' and s.deleted_at is null)`;
    if (f.visits.min !== undefined) parts.push(sql`and ${n} >= ${f.visits.min}`);
    if (f.visits.max !== undefined) parts.push(sql`and ${n} <= ${f.visits.max}`);
  }
  const year = c.now.getUTCFullYear();
  if (f.age?.min !== undefined) parts.push(sql`and p.birth_year <= ${year - f.age.min}`);
  if (f.age?.max !== undefined) parts.push(sql`and p.birth_year >= ${year - f.age.max}`);
  if (f.newWithinDays !== undefined) parts.push(sql`and p.created_at >= ${ago(f.newWithinDays)}`);
  if (f.noShowWithinDays !== undefined)
    parts.push(sql`and exists (select 1 from treatment_sessions s where s.patient_id = p.id and s.status = 'no_show' and s.deleted_at is null and s.starts_at >= ${ago(f.noShowWithinDays)})`);
  return sql.join(parts, sql` `);
}

// ── Who may be messaged ──────────────────────────────────────────────────────────
export const CHANNELS = ['whatsapp', 'email'] as const;
export type Channel = (typeof CHANNELS)[number];
export const EXCLUSION_REASONS = ['consent_missing', 'opted_out', 'opt_in_missing', 'contact_missing'] as const;
export type ExclusionReason = (typeof EXCLUSION_REASONS)[number];

const consentSql = (now: Date) => sql`exists (select 1 from patient_consents pc where pc.patient_id = p.id and pc.purpose = 'marketing' and pc.deleted_at is null
  and pc.granted_at <= ${ts(now)} and (pc.revoked_at is null or pc.revoked_at > ${ts(now)}))`;
const prefSql = (ch: Channel, status: 'opted_in' | 'opted_out') =>
  sql`exists (select 1 from marketing_preferences mp where mp.patient_id = p.id and mp.channel = ${ch} and mp.status = ${status} and mp.deleted_at is null)`;
const waOptedOutSql = sql`exists (select 1 from messaging_contacts mc where mc.patient_id = p.id and mc.opted_out_at is not null and mc.deleted_at is null)`;
const contactSql = (ch: Channel) =>
  ch === 'whatsapp'
    ? sql`exists (select 1 from patient_contacts ct where ct.patient_id = p.id and ct.kind = 'phone' and ct.whatsapp and ct.deleted_at is null)`
    : sql`exists (select 1 from patient_contacts ct where ct.patient_id = p.id and ct.kind = 'email' and ct.deleted_at is null)`;
const optedOutSql = (ch: Channel) => (ch === 'whatsapp' ? sql`(${prefSql(ch, 'opted_out')} or ${waOptedOutSql})` : prefSql(ch, 'opted_out'));

/** The patient (`p`) may receive marketing on `ch` right now. */
export function eligibleSql(ch: Channel, now: Date): SQL {
  return sql`(${consentSql(now)} and ${prefSql(ch, 'opted_in')} and not ${optedOutSql(ch)} and ${contactSql(ch)})`;
}

/** Why the patient (`p`) may not receive marketing on `ch` (null = eligible); first reason wins. */
export function exclusionSql(ch: Channel, now: Date): SQL {
  return sql`case
    when not ${consentSql(now)} then 'consent_missing'
    when ${optedOutSql(ch)} then 'opted_out'
    when not ${prefSql(ch, 'opted_in')} then 'opt_in_missing'
    when not ${contactSql(ch)} then 'contact_missing'
    else null end`;
}

export interface SegmentCount {
  readonly matched: number;
  readonly eligible: Record<Channel, number>;
  readonly excluded: Record<Channel, Record<ExclusionReason, number>>;
}

/** Live count of a segment: matched patients, who is reachable per channel, and why the others are not. */
export async function countSegment(tx: Tx, f: SegmentFilters, c: FilterContext): Promise<SegmentCount> {
  const r = await tx.execute<Record<string, string>>(sql`
    select count(*) as matched,
      ${sql.join(
        CHANNELS.flatMap((ch) => [
          sql`count(*) filter (where x.${sql.raw(`${ch}_reason`)} is null) as ${sql.raw(`${ch}_eligible`)}`,
          ...EXCLUSION_REASONS.map((reason) => sql`count(*) filter (where x.${sql.raw(`${ch}_reason`)} = ${reason}) as ${sql.raw(`${ch}_${reason}`)}`),
        ]),
        sql`, `,
      )}
    from (
      select ${exclusionSql('whatsapp', c.now)} as whatsapp_reason, ${exclusionSql('email', c.now)} as email_reason
      from patients p where ${segmentWhere(f, c)}
    ) x`);
  const row = r.rows[0] ?? {};
  const n = (k: string) => Number(row[k] ?? 0);
  const per = (ch: Channel) => Object.fromEntries(EXCLUSION_REASONS.map((reason) => [reason, n(`${ch}_${reason}`)])) as Record<ExclusionReason, number>;
  return {
    matched: n('matched'),
    eligible: { whatsapp: n('whatsapp_eligible'), email: n('email_eligible') },
    excluded: { whatsapp: per('whatsapp'), email: per('email') },
  };
}
