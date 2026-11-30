import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { agendaBookings, clinicalRecords, clinics, patients, treatmentSessions } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { briefingSources, defineBriefingSource, type BriefingItem, type BriefingScope, type BriefingSeverity } from '../../platform/briefing';
import { iso, S, zId, zIso } from '../shared';
import { patientDisplayName } from '../clinical/patients';
import { canOn, clinicOf, ownScope, wide } from '../clinical/shared';
import { agendaReach } from './access';
import { appointmentHref, appointmentViews, clinicTimeZone, type AppointmentRow } from './model';
import { AGENDA_PERMISSIONS as P } from './permissions';
import { addDays, dayRange, isRealDate, localDateOf, localParts, zDateRe } from './time';
import { waitlistMatches } from './waitlist';

/**
 * Daily Briefing (screen 1, the home page). `GET /clinics/{clinicId}/briefing` asks every
 * registered source the person may read on the unit (unit-wide or their own part) and merges
 * the items by severity, then source order, then time. A failing source never hides the others
 * (each runs in its own savepoint). Other modules register their own sources; the web renders any
 * `kind` from its catalog with a neutral fallback, and every item opens its exact `href`.
 */
const SEVERITY_RANK: Record<BriefingSeverity, number> = { urgent: 0, attention: 1, info: 2 };

const zItem = z.object({
  source: z.string(),
  id: z.string(),
  kind: z.string(),
  severity: z.enum(['info', 'attention', 'urgent']),
  params: z.record(z.string(), z.union([z.string(), z.number()])),
  href: z.string(),
  at: zIso().nullable(),
  patientId: zId().nullable(),
});

export const getBriefing = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'briefing.daily',
  method: 'GET',
  path: '/clinics/{clinicId}/briefing',
  summary: S('Resumo do dia', 'Daily briefing', 'Resumen del día'),
  tags: ['briefing'],
  permission: P.BRIEFING,
  scope: ownScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ clinicId: zId(), date: z.string().regex(zDateRe).refine(isRealDate, 'validation.agenda_date').optional() }),
  output: z.object({
    date: z.string(),
    timeZone: z.string(),
    clinic: z.object({ id: zId(), name: z.string() }),
    generatedAt: zIso(),
    items: z.array(zItem),
    sources: z.array(z.object({ key: z.string(), count: z.number().int(), failed: z.boolean() })),
  }),
  handler: async (ctx, input) => {
    if (input.clinicId !== clinicOf(ctx)) throw new AppError('tenant_invalid', { details: { path: 'clinicId' } });
    agendaReach(ctx, P.BRIEFING, input.clinicId);
    const userId = ctx.actor!.userId;
    const [clinic] = await ctx.tx.select({ name: clinics.name }).from(clinics).where(eq(clinics.id, input.clinicId));
    const timeZone = await clinicTimeZone(ctx.tx, input.clinicId);
    const date = input.date ?? localDateOf(ctx.services.now(), timeZone);
    const scope: BriefingScope = { orgId: ctx.tenant.orgId!, clinicId: input.clinicId, date, timeZone };
    const items: (BriefingItem & { source: string; order: number })[] = [];
    const sources: { key: string; count: number; failed: boolean }[] = [];
    for (const source of briefingSources()) {
      if (!canOn(ctx, source.permission, input.clinicId, userId)) continue;
      try {
        const got = await ctx.tx.transaction((sp) => source.load({ ...ctx, tx: sp }, scope));
        for (const i of got) items.push({ ...i, source: source.key, order: source.order });
        sources.push({ key: source.key, count: got.length, failed: false });
      } catch (error) {
        console.error(`[briefing] source ${source.key} failed`, error);
        sources.push({ key: source.key, count: 0, failed: true });
      }
    }
    items.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.order - b.order || (a.at ?? '').localeCompare(b.at ?? ''));
    return {
      date,
      timeZone,
      clinic: { id: input.clinicId, name: clinic?.name ?? '' },
      generatedAt: iso(ctx.services.now()),
      items: items.map((i) => ({ source: i.source, id: i.id, kind: i.kind, severity: i.severity, params: { ...i.params }, href: i.href, at: i.at ?? null, patientId: i.patientId ?? null })),
      sources,
    };
  },
});

// ── Agenda sources ────────────────────────────────────────────────────────────────────

/** Today's appointments, confirmations to chase, late patients, no-shows to follow up, waitlist fits. */
export const AGENDA_BRIEFING = defineBriefingSource({
  key: 'agenda',
  permission: P.READ,
  order: 10,
  load: async (ctx: ActionContext, scope: BriefingScope): Promise<BriefingItem[]> => {
    const own = !wide(ctx, P.READ, scope.clinicId);
    const me = ctx.actor?.userId ?? '';
    const mine = own ? eq(treatmentSessions.professionalId, me) : undefined;
    const now = ctx.services.now();
    const [dayStart, dayEnd] = dayRange(scope.date, scope.timeZone);
    const [, tomorrowEnd] = dayRange(addDays(scope.date, 1), scope.timeZone);
    const time = (d: Date) => localParts(d, scope.timeZone).time;
    const out: BriefingItem[] = [];

    // Today (and, for confirmations, tomorrow).
    const sessions = await ctx.tx
      .select()
      .from(treatmentSessions)
      .where(and(eq(treatmentSessions.clinicId, scope.clinicId), isNull(treatmentSessions.deletedAt), gte(treatmentSessions.startsAt, dayStart), lt(treatmentSessions.startsAt, tomorrowEnd), sql`${treatmentSessions.status} <> 'cancelled'`, mine))
      .orderBy(asc(treatmentSessions.startsAt))
      .limit(600);
    const bookings = sessions.length ? await ctx.tx.select().from(agendaBookings).where(inArray(agendaBookings.sessionId, sessions.map((s) => s.id))) : [];
    const rows: AppointmentRow[] = sessions.map((session) => ({ session, booking: bookings.find((b) => b.sessionId === session.id) ?? null }));
    const views = await appointmentViews(ctx, rows);
    const today = views.filter((v) => new Date(v.startsAt) < dayEnd);
    for (const v of today) {
      out.push({
        id: v.id,
        kind: 'agenda.appointment',
        severity: 'info',
        params: {
          time: time(new Date(v.startsAt)),
          patient: v.patient.displayName,
          procedure: v.procedure?.name ?? v.procedureSummary ?? '',
          professional: v.professional?.name ?? '',
          room: v.room?.name ?? '',
          status: v.status,
          confirmation: v.confirmation.status,
          firstVisit: v.patient.firstVisit ? 1 : 0,
          late: v.late ? 1 : 0,
          checkedIn: v.checkedInAt ? 1 : 0,
        },
        href: appointmentHref(v.id),
        at: v.startsAt,
        patientId: v.patient.id,
      });
      if (v.late) out.push({ id: `late:${v.id}`, kind: 'agenda.late', severity: 'attention', params: { time: time(new Date(v.startsAt)), patient: v.patient.displayName }, href: `${appointmentHref(v.id)}?secao=presenca`, at: v.startsAt, patientId: v.patient.id });
    }
    const firstVisits = today.filter((v) => v.patient.firstVisit && v.status === 'scheduled').length;
    if (firstVisits) out.push({ id: `first:${scope.date}`, kind: 'agenda.first_visits', severity: 'info', params: { count: firstVisits }, href: `/agenda?dia=${scope.date}&filtro=primeira-consulta`, at: null });
    for (const v of views.filter((x) => x.status === 'scheduled' && x.confirmation.status === 'declined')) {
      out.push({ id: `declined:${v.id}`, kind: 'agenda.declined', severity: 'urgent', params: { time: time(new Date(v.startsAt)), date: localParts(new Date(v.startsAt), scope.timeZone).date, patient: v.patient.displayName }, href: appointmentHref(v.id), at: v.startsAt, patientId: v.patient.id });
    }
    for (const [date, list] of [
      [scope.date, today],
      [addDays(scope.date, 1), views.filter((v) => new Date(v.startsAt) >= dayEnd)],
    ] as const) {
      const pending = list.filter((v) => v.status === 'scheduled' && (v.confirmation.status === 'unconfirmed' || v.confirmation.status === 'requested') && new Date(v.startsAt) > now);
      if (pending.length) out.push({ id: `unconfirmed:${date}`, kind: date === scope.date ? 'agenda.unconfirmed_today' : 'agenda.unconfirmed_tomorrow', severity: 'attention', params: { count: pending.length, date }, href: `/agenda?dia=${date}&filtro=nao-confirmadas`, at: null });
    }

    // No-shows of the last 7 days without a new appointment: someone should call.
    const noShows = await ctx.tx
      .select()
      .from(treatmentSessions)
      .where(
        and(
          eq(treatmentSessions.clinicId, scope.clinicId),
          isNull(treatmentSessions.deletedAt),
          eq(treatmentSessions.status, 'no_show'),
          gte(treatmentSessions.startsAt, new Date(dayStart.getTime() - 7 * 86_400_000)),
          lt(treatmentSessions.startsAt, dayEnd),
          mine,
          sql`not exists (select 1 from treatment_sessions n where n.patient_id = ${treatmentSessions.patientId} and n.deleted_at is null and n.status = 'scheduled' and n.starts_at > ${treatmentSessions.startsAt})`,
        ),
      )
      .orderBy(desc(treatmentSessions.startsAt))
      .limit(20);
    if (noShows.length) {
      const pats = await ctx.tx.select().from(patients).where(inArray(patients.id, [...new Set(noShows.map((n) => n.patientId))]));
      for (const n of noShows) {
        const p = pats.find((x) => x.id === n.patientId)!;
        out.push({ id: `noshow:${n.id}`, kind: 'agenda.no_show_follow_up', severity: 'attention', params: { patient: await patientDisplayName(ctx, p), date: localParts(n.startsAt, scope.timeZone).date }, href: appointmentHref(n.id), at: iso(n.startsAt), patientId: n.patientId });
      }
    }

    // Freed slots (recent cancellations ahead) that waitlisted patients fit.
    if (!own && wide(ctx, P.WAITLIST_READ, scope.clinicId)) {
      const freed = await ctx.tx
        .select({ s: treatmentSessions })
        .from(agendaBookings)
        .innerJoin(treatmentSessions, eq(treatmentSessions.id, agendaBookings.sessionId))
        .where(and(eq(agendaBookings.clinicId, scope.clinicId), isNotNull(agendaBookings.cancelledAt), gte(agendaBookings.cancelledAt, new Date(now.getTime() - 3 * 86_400_000)), eq(treatmentSessions.status, 'cancelled'), gte(treatmentSessions.startsAt, now)))
        .orderBy(asc(treatmentSessions.startsAt))
        .limit(20);
      for (const { s } of freed) {
        const matches = await waitlistMatches(ctx, { clinicId: s.clinicId, professionalId: s.professionalId, start: s.startsAt, end: s.endsAt ?? new Date(s.startsAt.getTime() + 30 * 60_000) }, 50);
        if (matches.length) out.push({ id: `waitlist:${s.id}`, kind: 'agenda.waitlist_match', severity: 'attention', params: { count: matches.length, date: localParts(s.startsAt, scope.timeZone).date, time: time(s.startsAt) }, href: `/agenda/lista-de-espera?vaga=${s.id}`, at: iso(s.startsAt) });
      }
    }
    return out;
  },
});

/** Clinical: drafts of records of past sessions still unsigned. */
export const CLINICAL_BRIEFING = defineBriefingSource({
  key: 'clinical',
  permission: 'clinical.record.read',
  order: 20,
  load: async (ctx: ActionContext, scope: BriefingScope): Promise<BriefingItem[]> => {
    const own = !wide(ctx, 'clinical.record.read', scope.clinicId);
    const [dayStart] = dayRange(scope.date, scope.timeZone);
    const rows = await ctx.tx
      .select({ r: clinicalRecords, startsAt: treatmentSessions.startsAt })
      .from(clinicalRecords)
      .innerJoin(treatmentSessions, eq(treatmentSessions.id, clinicalRecords.sessionId))
      .where(
        and(
          eq(clinicalRecords.clinicId, scope.clinicId),
          eq(clinicalRecords.status, 'draft'),
          isNull(clinicalRecords.deletedAt),
          lt(treatmentSessions.startsAt, dayStart),
          own ? eq(clinicalRecords.professionalId, ctx.actor?.userId ?? '') : undefined,
        ),
      )
      .orderBy(asc(treatmentSessions.startsAt))
      .limit(30);
    if (rows.length === 0) return [];
    const pats = await ctx.tx.select().from(patients).where(inArray(patients.id, [...new Set(rows.map((r) => r.r.patientId))]));
    const out: BriefingItem[] = [];
    for (const { r, startsAt } of rows) {
      const p = pats.find((x) => x.id === r.patientId)!;
      out.push({
        id: r.id,
        kind: 'clinical.unsigned_record',
        severity: 'attention',
        params: { patient: await patientDisplayName(ctx, p), date: localParts(startsAt, scope.timeZone).date },
        href: `/pacientes/${r.patientId}?secao=prontuario&registro=${r.id}`,
        at: iso(startsAt),
        patientId: r.patientId,
      });
    }
    return out;
  },
});

export const briefingActions = [getBriefing];

