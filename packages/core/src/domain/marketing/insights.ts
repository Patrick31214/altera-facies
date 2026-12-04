import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  agendaAvailabilityExceptions,
  agendaProfessionals,
  agendaWorkingHours,
  marketingInsightSnoozes,
  newId,
  treatmentSessions,
} from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { L, localizedText, type LocalizedText } from '../../i18n/index';
import { defineBriefingSource, type BriefingItem, type BriefingScope } from '../../platform/briefing';
import { addDays, dayRange, localParts, zonedToUtc } from '../agenda/time';
import { clinicTimeZone } from '../clinical/stock';
import { clinicOf, orgOf } from '../clinical/shared';
import { iso, isoOrNull, OK, okOutput, requireActor, S, zIso, zReason } from '../shared';
import { countSegment, ts, type FilterContext, type SegmentFilters } from './filters';
import { MARKETING_PERMISSIONS as PERM } from './permissions';
import { orgCurrency } from './pricing';
import { loadMarketingSettings, TAGS, type MarketingSettingsView, type ProcedureCategory } from './settings';

/**
 * Business AI: insights computed from the clinic's real data by deterministic detectors (no model,
 * no cost). Each insight carries its evidence (the numbers it rests on) and one proposed action that
 * opens the exact place to act (law 13): a campaign pre-filled with the right audience, the agenda on
 * the idlest day, the reminder settings. The AI narrative (./ai.ts) only explains these numbers, and
 * only when a person asks for it.
 */
export const INSIGHT_KINDS = ['maintenance_due', 'churn_risk', 'returning_rate', 'no_show_trend', 'idle_capacity', 'top_procedures'] as const;
export type InsightKind = (typeof INSIGHT_KINDS)[number];

export interface Evidence {
  readonly key: string;
  readonly value: number;
  readonly format: 'count' | 'percent' | 'days' | 'hours' | 'money';
  readonly currency?: string;
}

export interface InsightItem {
  readonly label: string;
  readonly value: number;
  readonly amountCents?: number;
  readonly currency?: string;
  readonly href: string;
}

export interface Insight {
  readonly key: string;
  readonly kind: InsightKind;
  readonly severity: 'info' | 'attention';
  readonly params: Record<string, string | number>;
  readonly evidence: Evidence[];
  readonly items: InsightItem[];
  readonly action: { readonly kind: 'create_campaign' | 'create_segment' | 'open_agenda' | 'open_agenda_settings'; readonly href: string } | null;
  readonly snoozedUntil: string | null;
}

const DAY = 86_400_000;
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);

export interface DetectorScope {
  readonly orgId: string;
  readonly clinicId: string;
  readonly now: Date;
  readonly timeZone: string;
  readonly settings: MarketingSettingsView;
}

type Ctx = Pick<ActionContext, 'tx'>;

const filterCtx = (s: DetectorScope): FilterContext => ({ orgId: s.orgId, clinicId: s.clinicId, now: s.now, settings: s.settings });

/** Patients due for a maintenance session, one insight per tracked category. */
export async function detectMaintenanceDue(ctx: Ctx, s: DetectorScope): Promise<Insight[]> {
  const out: Insight[] = [];
  const categories = Object.entries(s.settings.categoryIntervals).filter(([, d]) => typeof d === 'number') as [ProcedureCategory, number][];
  for (const [category, every] of categories) {
    const filters: SegmentFilters = { procedureCategories: [category], dueForMaintenance: true, noUpcomingAppointment: true };
    const n = await countSegment(ctx.tx, filters, filterCtx(s));
    out.push({
      key: `maintenance_due:${category}`,
      kind: 'maintenance_due',
      severity: n.matched > 0 ? 'attention' : 'info',
      params: { category, count: n.matched, every },
      evidence: [
        { key: 'due', value: n.matched, format: 'count' },
        { key: 'reachableWhatsapp', value: n.eligible.whatsapp, format: 'count' },
        { key: 'reachableEmail', value: n.eligible.email, format: 'count' },
        { key: 'interval', value: every, format: 'days' },
      ],
      items: [],
      action: n.matched > 0 ? { kind: 'create_campaign', href: `/marketing/campanhas/nova?modelo=manutencao&categoria=${category}` } : null,
      snoozedUntil: null,
    });
  }
  return out;
}

/** Regular patients who stopped coming (last visit well past their usual rhythm, nothing booked). */
export async function detectChurnRisk(ctx: Ctx, s: DetectorScope): Promise<Insight> {
  const n = await countSegment(ctx.tx, { churnRisk: true }, filterCtx(s));
  return {
    key: 'churn_risk',
    kind: 'churn_risk',
    severity: n.matched > 0 ? 'attention' : 'info',
    params: { count: n.matched },
    evidence: [
      { key: 'atRisk', value: n.matched, format: 'count' },
      { key: 'reachableWhatsapp', value: n.eligible.whatsapp, format: 'count' },
      { key: 'reachableEmail', value: n.eligible.email, format: 'count' },
    ],
    items: [],
    action: n.matched > 0 ? { kind: 'create_campaign', href: '/marketing/campanhas/nova?modelo=reativacao' } : null,
    snoozedUntil: null,
  };
}

/** Share of the last 90 days' patients who had been here before, against the 90 days before. */
export async function detectReturningRate(ctx: Ctx, s: DetectorScope): Promise<Insight> {
  const w = 90 * DAY;
  const t0 = new Date(s.now.getTime() - 2 * w);
  const t1 = new Date(s.now.getTime() - w);
  const r = await ctx.tx.execute<{ cur_total: string; cur_returning: string; prev_total: string; prev_returning: string }>(sql`
    with seen as (
      select s.patient_id, (s.starts_at >= ${ts(t1)}) as is_current
      from treatment_sessions s
      where s.clinic_id = ${s.clinicId} and s.status = 'completed' and s.deleted_at is null and s.starts_at >= ${ts(t0)} and s.starts_at < ${ts(s.now)}
      group by 1, 2
    ), flagged as (
      select seen.is_current, exists (
        select 1 from treatment_sessions b where b.patient_id = seen.patient_id and b.status = 'completed' and b.deleted_at is null
          and b.starts_at < case when seen.is_current then ${ts(t1)} else ${ts(t0)} end
      ) as is_returning
      from seen
    )
    select count(*) filter (where is_current) as cur_total, count(*) filter (where is_current and is_returning) as cur_returning,
           count(*) filter (where not is_current) as prev_total, count(*) filter (where not is_current and is_returning) as prev_returning
    from flagged`);
  const row = r.rows[0];
  const curTotal = Number(row?.cur_total ?? 0);
  const curRet = Number(row?.cur_returning ?? 0);
  const prevTotal = Number(row?.prev_total ?? 0);
  const prevRet = Number(row?.prev_returning ?? 0);
  const rate = pct(curRet, curTotal);
  const prevRate = pct(prevRet, prevTotal);
  const dropped = curTotal >= 10 && prevTotal >= 10 && prevRate - rate >= 10;
  return {
    key: 'returning_rate',
    kind: 'returning_rate',
    severity: dropped ? 'attention' : 'info',
    params: { rate, previous: prevRate, total: curTotal, trend: curTotal === 0 ? 'empty' : rate > prevRate ? 'up' : rate < prevRate ? 'down' : 'flat' },
    evidence: [
      { key: 'rate', value: rate, format: 'percent' },
      { key: 'previousRate', value: prevRate, format: 'percent' },
      { key: 'returning', value: curRet, format: 'count' },
      { key: 'patients', value: curTotal, format: 'count' },
    ],
    items: [],
    action: dropped ? { kind: 'create_campaign', href: '/marketing/campanhas/nova?modelo=reativacao' } : null,
    snoozedUntil: null,
  };
}

/** No-shows over the last 30 days against the 30 days before. */
export async function detectNoShowTrend(ctx: Ctx, s: DetectorScope): Promise<Insight> {
  const w = 30 * DAY;
  const t0 = new Date(s.now.getTime() - 2 * w);
  const t1 = new Date(s.now.getTime() - w);
  const r = await ctx.tx.execute<{ ns_cur: string; tot_cur: string; ns_prev: string; tot_prev: string }>(sql`
    select count(*) filter (where status = 'no_show' and starts_at >= ${ts(t1)}) as ns_cur,
           count(*) filter (where starts_at >= ${ts(t1)}) as tot_cur,
           count(*) filter (where status = 'no_show' and starts_at < ${ts(t1)}) as ns_prev,
           count(*) filter (where starts_at < ${ts(t1)}) as tot_prev
    from treatment_sessions
    where clinic_id = ${s.clinicId} and deleted_at is null and status in ('completed', 'no_show')
      and starts_at >= ${ts(t0)} and starts_at < ${ts(s.now)}`);
  const row = r.rows[0];
  const nsCur = Number(row?.ns_cur ?? 0);
  const totCur = Number(row?.tot_cur ?? 0);
  const rate = pct(nsCur, totCur);
  const prev = pct(Number(row?.ns_prev ?? 0), Number(row?.tot_prev ?? 0));
  const rising = totCur >= 10 && rate >= 10 && rate > prev;
  return {
    key: 'no_show_trend',
    kind: 'no_show_trend',
    severity: rising ? 'attention' : 'info',
    params: { rate, previous: prev, count: nsCur, trend: totCur === 0 ? 'empty' : rate > prev ? 'up' : rate < prev ? 'down' : 'flat' },
    evidence: [
      { key: 'rate', value: rate, format: 'percent' },
      { key: 'previousRate', value: prev, format: 'percent' },
      { key: 'noShows', value: nsCur, format: 'count' },
      { key: 'appointments', value: totCur, format: 'count' },
    ],
    items: [],
    action: rising ? { kind: 'open_agenda_settings', href: '/agenda/configuracoes?secao=lembretes' } : null,
    snoozedUntil: null,
  };
}

/** Free time in the agenda over the next 14 days (working hours minus blocks minus bookings). */
export async function detectIdleCapacity(ctx: Ctx, s: DetectorScope): Promise<Insight> {
  const today = localParts(s.now, s.timeZone).date;
  const dates = Array.from({ length: 14 }, (_, i) => addDays(today, i));
  const [windowStart] = dayRange(dates[0]!, s.timeZone);
  const [, windowEnd] = dayRange(dates[dates.length - 1]!, s.timeZone);
  const from = new Date(Math.max(windowStart.getTime(), s.now.getTime()));
  const hours = await ctx.tx
    .select({ professionalId: agendaWorkingHours.professionalId, weekday: agendaWorkingHours.weekday, start: agendaWorkingHours.startTime, end: agendaWorkingHours.endTime })
    .from(agendaWorkingHours)
    .innerJoin(agendaProfessionals, and(eq(agendaProfessionals.id, agendaWorkingHours.professionalId), eq(agendaProfessionals.active, true), isNull(agendaProfessionals.deletedAt)))
    .where(and(eq(agendaWorkingHours.clinicId, s.clinicId), isNull(agendaWorkingHours.deletedAt)));
  const blocks = await ctx.tx
    .select({ professionalId: agendaAvailabilityExceptions.professionalId, startsAt: agendaAvailabilityExceptions.startsAt, endsAt: agendaAvailabilityExceptions.endsAt })
    .from(agendaAvailabilityExceptions)
    .where(and(eq(agendaAvailabilityExceptions.clinicId, s.clinicId), eq(agendaAvailabilityExceptions.kind, 'unavailable'), isNull(agendaAvailabilityExceptions.deletedAt), gt(agendaAvailabilityExceptions.endsAt, from), sql`${agendaAvailabilityExceptions.startsAt} < ${ts(windowEnd)}`));
  const booked = await ctx.tx
    .select({ startsAt: treatmentSessions.startsAt, endsAt: treatmentSessions.endsAt })
    .from(treatmentSessions)
    .where(and(eq(treatmentSessions.clinicId, s.clinicId), isNull(treatmentSessions.deletedAt), sql`${treatmentSessions.status} in ('scheduled', 'in_progress', 'completed')`, sql`${treatmentSessions.startsAt} < ${ts(windowEnd)}`, sql`coalesce(${treatmentSessions.endsAt}, ${treatmentSessions.startsAt} + interval '30 minutes') > ${ts(from)}`))
    .limit(20_000);
  const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
  let available = 0;
  let busy = 0;
  let idlest: { date: string; idle: number } | null = null;
  for (const date of dates) {
    const [d0, d1] = dayRange(date, s.timeZone);
    const weekday = localParts(new Date(d0.getTime() + 12 * 3_600_000), s.timeZone).weekday;
    let dayAvail = 0;
    for (const h of hours.filter((x) => x.weekday === weekday)) {
      const a = Math.max(zonedToUtc(date, h.start, s.timeZone).getTime(), from.getTime());
      const b = zonedToUtc(date, h.end, s.timeZone).getTime();
      if (b <= a) continue;
      let span = b - a;
      for (const x of blocks.filter((k) => k.professionalId === h.professionalId)) span -= overlap(a, b, x.startsAt.getTime(), x.endsAt.getTime());
      dayAvail += Math.max(0, span);
    }
    let dayBusy = 0;
    for (const x of booked) {
      const e = (x.endsAt ?? new Date(x.startsAt.getTime() + 30 * 60_000)).getTime();
      dayBusy += overlap(Math.max(d0.getTime(), from.getTime()), d1.getTime(), x.startsAt.getTime(), e);
    }
    dayBusy = Math.min(dayBusy, dayAvail);
    available += dayAvail;
    busy += dayBusy;
    const idle = dayAvail - dayBusy;
    if (idle > 0 && (!idlest || idle > idlest.idle)) idlest = { date, idle };
  }
  const toHours = (ms: number) => Math.round((ms / 3_600_000) * 10) / 10;
  const idlePct = pct(available - busy, available);
  const noHours = hours.length === 0;
  const attention = !noHours && available > 0 && idlePct >= 40;
  return {
    key: 'idle_capacity',
    kind: 'idle_capacity',
    severity: attention ? 'attention' : 'info',
    params: { idle: idlePct, hours: toHours(available - busy), date: idlest?.date ?? '', state: noHours ? 'no_hours' : 'ok' },
    evidence: [
      { key: 'idle', value: idlePct, format: 'percent' },
      { key: 'freeHours', value: toHours(available - busy), format: 'hours' },
      { key: 'bookedHours', value: toHours(busy), format: 'hours' },
      { key: 'openHours', value: toHours(available), format: 'hours' },
    ],
    items: [],
    action: noHours
      ? { kind: 'open_agenda_settings', href: '/agenda/configuracoes?secao=profissionais' }
      : idlest
        ? { kind: 'open_agenda', href: `/agenda?dia=${idlest.date}` }
        : null,
    snoozedUntil: null,
  };
}

/** The procedures done most in the last 90 days, with revenue estimated from the price list. */
export async function detectTopProcedures(ctx: Ctx, s: DetectorScope): Promise<Insight> {
  const since = new Date(s.now.getTime() - 90 * DAY);
  const r = await ctx.tx.execute<{ id: string; name: string; category: string; n: string; price_cents: string | null; currency: string | null }>(sql`
    select pr.id, pr.name, pr.category, count(*) as n, pr.price_cents, pr.currency
    from treatment_sessions s join procedures pr on pr.id = s.procedure_id
    where s.clinic_id = ${s.clinicId} and s.status = 'completed' and s.deleted_at is null
      and s.starts_at >= ${ts(since)} and s.starts_at < ${ts(s.now)}
    group by pr.id, pr.name, pr.category, pr.price_cents, pr.currency
    order by count(*) desc, pr.name asc limit 5`);
  const fallback = await orgCurrency(ctx.tx, s.orgId);
  const items: InsightItem[] = r.rows.map((x) => ({
    label: x.name,
    value: Number(x.n),
    ...(x.price_cents !== null ? { amountCents: Number(x.n) * Number(x.price_cents), currency: x.currency ?? fallback } : {}),
    href: `/marketing/publicos/novo?procedimento=${x.id}`,
  }));
  const total = items.reduce((a, b) => a + b.value, 0);
  return {
    key: 'top_procedures',
    kind: 'top_procedures',
    severity: 'info',
    params: { top: items[0]?.label ?? '', count: total },
    evidence: [{ key: 'sessions', value: total, format: 'count' }],
    items,
    action: items[0] ? { kind: 'create_segment', href: items[0].href } : null,
    snoozedUntil: null,
  };
}

export async function detectorScope(ctx: ActionContext, clinicId: string): Promise<DetectorScope> {
  const orgId = orgOf(ctx);
  return { orgId, clinicId, now: ctx.services.now(), timeZone: await clinicTimeZone(ctx.tx, clinicId), settings: await loadMarketingSettings(ctx.tx, orgId) };
}

async function activeSnoozes(ctx: ActionContext, clinicId: string): Promise<Map<string, Date>> {
  const rows = await ctx.tx
    .select({ key: marketingInsightSnoozes.insightKey, until: marketingInsightSnoozes.snoozedUntil })
    .from(marketingInsightSnoozes)
    .where(and(eq(marketingInsightSnoozes.clinicId, clinicId), isNull(marketingInsightSnoozes.deletedAt), gt(marketingInsightSnoozes.snoozedUntil, ctx.services.now())));
  return new Map(rows.map((r) => [r.key, r.until]));
}

/** Runs the detectors (all, or the given kinds) and marks the snoozed ones. */
export async function computeInsights(ctx: ActionContext, clinicId: string, kinds: readonly InsightKind[] = INSIGHT_KINDS): Promise<Insight[]> {
  const scope = await detectorScope(ctx, clinicId);
  const want = new Set(kinds);
  const out: Insight[] = [];
  if (want.has('maintenance_due')) out.push(...(await detectMaintenanceDue(ctx, scope)));
  if (want.has('churn_risk')) out.push(await detectChurnRisk(ctx, scope));
  if (want.has('returning_rate')) out.push(await detectReturningRate(ctx, scope));
  if (want.has('no_show_trend')) out.push(await detectNoShowTrend(ctx, scope));
  if (want.has('idle_capacity')) out.push(await detectIdleCapacity(ctx, scope));
  if (want.has('top_procedures')) out.push(await detectTopProcedures(ctx, scope));
  const snoozed = await activeSnoozes(ctx, clinicId);
  return out.map((i) => ({ ...i, snoozedUntil: isoOrNull(snoozed.get(i.key)) }));
}

// ── Actions ───────────────────────────────────────────────────────────────────────
const zEvidence = z.object({ key: z.string(), value: z.number(), format: z.enum(['count', 'percent', 'days', 'hours', 'money']), currency: z.string().optional() });
export const zInsight = z.object({
  key: z.string(),
  kind: z.enum(INSIGHT_KINDS),
  severity: z.enum(['info', 'attention']),
  params: z.record(z.string(), z.union([z.string(), z.number()])),
  evidence: z.array(zEvidence),
  items: z.array(z.object({ label: z.string(), value: z.number(), amountCents: z.number().int().optional(), currency: z.string().optional(), href: z.string() })),
  action: z.object({ kind: z.enum(['create_campaign', 'create_segment', 'open_agenda', 'open_agenda_settings']), href: z.string() }).nullable(),
  snoozedUntil: zIso().nullable(),
});
const zInsightKey = z.string().regex(/^[a-z][a-z0-9_.:-]{0,80}$/);

const base = { tags: TAGS, auth: 'session' as const, tenant: 'clinic' as const };

export const listInsights = defineAction({
  ...base,
  id: 'marketing.insights.list',
  method: 'GET',
  path: '/marketing/insights',
  summary: S('Insights do negócio (calculados dos dados reais)', 'Business insights (computed from real data)', 'Insights del negocio (calculados de los datos reales)'),
  permission: PERM.INSIGHT_READ,
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: z.object({ generatedAt: zIso(), timeZone: z.string(), items: z.array(zInsight) }),
  handler: async (ctx) => {
    const clinicId = clinicOf(ctx);
    const items = await computeInsights(ctx, clinicId);
    const rank = (i: Insight) => (i.snoozedUntil ? 2 : i.severity === 'attention' ? 0 : 1);
    items.sort((a, b) => rank(a) - rank(b));
    return { generatedAt: iso(ctx.services.now()), timeZone: await clinicTimeZone(ctx.tx, clinicId), items };
  },
});

export const snoozeInsight = defineAction({
  ...base,
  id: 'marketing.insights.snooze',
  method: 'POST',
  path: '/marketing/insights/{key}/snooze',
  summary: S('Adiar um insight', 'Snooze an insight', 'Posponer un insight'),
  permission: PERM.INSIGHT_MANAGE,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ key: zInsightKey, days: z.number().int().min(1).max(180), reason: zReason().optional() }),
  output: z.object({ key: z.string(), snoozedUntil: zIso() }),
  handler: async (ctx, input) => {
    requireActor(ctx);
    const clinicId = clinicOf(ctx);
    const kind = input.key.split(':')[0];
    if (!(INSIGHT_KINDS as readonly string[]).includes(kind ?? '')) throw new AppError('not_found', { details: { resource: 'insight' } });
    const until = new Date(ctx.services.now().getTime() + input.days * DAY);
    const [prev] = await ctx.tx
      .update(marketingInsightSnoozes)
      .set({ deletedAt: ctx.services.now(), deletedBy: ctx.actor!.userId, deletionReason: 'replaced' })
      .where(and(eq(marketingInsightSnoozes.clinicId, clinicId), eq(marketingInsightSnoozes.insightKey, input.key), isNull(marketingInsightSnoozes.deletedAt)))
      .returning();
    const id = newId();
    await ctx.tx.insert(marketingInsightSnoozes).values({ id, organizationId: orgOf(ctx), clinicId, insightKey: input.key, snoozedUntil: until, reason: input.reason ?? null });
    await ctx.audit({ action: 'marketing.insights.snooze', targetType: 'marketing_insight', targetId: id, reason: input.reason ?? null, before: prev ? { snoozedUntil: iso(prev.snoozedUntil) } : null, after: { key: input.key, snoozedUntil: iso(until) } });
    return { key: input.key, snoozedUntil: iso(until) };
  },
});

export const restoreInsight = defineAction({
  ...base,
  id: 'marketing.insights.restore',
  method: 'POST',
  path: '/marketing/insights/{key}/restore',
  summary: S('Trazer de volta um insight adiado', 'Bring back a snoozed insight', 'Volver a mostrar un insight pospuesto'),
  permission: PERM.INSIGHT_MANAGE,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ key: zInsightKey }),
  output: okOutput,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const rows = await ctx.tx
      .update(marketingInsightSnoozes)
      .set({ deletedAt: ctx.services.now(), deletedBy: actor.userId, deletionReason: 'restored' })
      .where(and(eq(marketingInsightSnoozes.clinicId, clinicOf(ctx)), eq(marketingInsightSnoozes.insightKey, input.key), isNull(marketingInsightSnoozes.deletedAt)))
      .returning();
    if (!rows.length) throw new AppError('not_found', { details: { resource: 'insight_snooze' } });
    await ctx.audit({ action: 'marketing.insights.restore', targetType: 'marketing_insight', targetId: rows[0]!.id, before: { key: input.key, snoozedUntil: iso(rows[0]!.snoozedUntil) } });
    return OK;
  },
});

// ── Daily Briefing ───────────────────────────────────────────────────────────────
/** Category names for briefing lines (the briefing renders server params as they are). */
const CATEGORY_LABEL: Record<ProcedureCategory, LocalizedText> = {
  toxin: L('toxina', 'toxin', 'toxina'),
  filler: L('preenchimento', 'filler', 'relleno'),
  biostimulator: L('bioestimulador', 'biostimulator', 'bioestimulador'),
  skin: L('pele', 'skin', 'piel'),
  thread: L('fios', 'threads', 'hilos'),
  peel: L('peeling', 'peel', 'peeling'),
  laser: L('laser', 'laser', 'láser'),
  consultation: L('consulta', 'consultation', 'consulta'),
  follow_up: L('retorno', 'follow-up', 'control'),
  other: L('outros', 'other', 'otros'),
};

/** The insights that need attention today (cheap detectors only), each opening its card. */
export const MARKETING_BRIEFING = defineBriefingSource({
  key: 'marketing',
  permission: PERM.INSIGHT_READ,
  order: 70,
  load: async (ctx: ActionContext, scope: BriefingScope): Promise<BriefingItem[]> => {
    const items = await computeInsights({ ...ctx, tenant: { orgId: scope.orgId, clinicId: scope.clinicId } }, scope.clinicId, ['maintenance_due', 'churn_risk', 'no_show_trend']);
    return items
      .filter((i) => i.severity === 'attention' && !i.snoozedUntil)
      .map((i) => {
        const category = i.params.category as ProcedureCategory | undefined;
        const params = category ? { ...i.params, category: localizedText(CATEGORY_LABEL[category], ctx.locale) } : i.params;
        return { id: i.key, kind: `marketing.${i.kind}`, severity: 'attention' as const, params, href: `/marketing?insight=${encodeURIComponent(i.key)}`, at: null };
      });
  },
});

export const insightActions = [listInsights, snoozeInsight, restoreInsight];
