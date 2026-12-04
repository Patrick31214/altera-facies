import { and, asc, eq, gt, gte, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { agendaBookings, agendaSeries, newId, treatmentSessions } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { defineProposalEffects } from '../../ai/effects';
import { AppError } from '../../errors';
import { S, zId } from '../shared';
import { clinicOf, loadPatient, orgOf, ownScope } from '../clinical/shared';
import { requireOnAppointment } from './access';
import { findConflicts, lockAgenda, lockKeys, type Conflict } from './availability';
import { applyMove, cancelAppointmentRow, createAppointment, moveConflicts, planMove, resolveSlot, type Move, type PlannedMove } from './booking';
import { appointmentViews, loadAppointment, zAppointment, type AppointmentRow } from './model';
import { AGENDA_PERMISSIONS as P } from './permissions';
import { occurrences, type RecurrenceRule } from './recurrence';
import { addDays, daysBetween, isRealDate, localParts, zDateRe, zonedToUtc, zTimeRe } from './time';

/**
 * Recurring appointments. A series is a rule (daily / weekly on weekdays / monthly, every N,
 * until a date or for a count) in the unit's time zone; each occurrence is a normal appointment
 * linked to the series. Edits apply to one occurrence, to it and the following ones (the series
 * is split, as calendars do) or to all of the series' future occurrences, atomically: if any
 * occurrence would conflict, nothing changes and every conflict is reported.
 */
const TAGS = ['agenda'];

export const zSeries = z.object({
  id: zId(),
  clinicId: zId(),
  patientId: zId(),
  professionalId: zId(),
  roomId: zId().nullable(),
  procedureId: zId().nullable(),
  frequency: z.enum(['daily', 'weekly', 'monthly']),
  interval: z.number().int(),
  weekdays: z.array(z.number().int()),
  localTime: z.string(),
  durationMinutes: z.number().int(),
  timeZone: z.string(),
  startsOn: z.string(),
  until: z.string().nullable(),
  count: z.number().int().nullable(),
  splitFromId: zId().nullable(),
});

type SeriesRow = typeof agendaSeries.$inferSelect;
const seriesOut = (s: SeriesRow) => ({
  id: s.id,
  clinicId: s.clinicId,
  patientId: s.patientId,
  professionalId: s.professionalId,
  roomId: s.roomId,
  procedureId: s.procedureId,
  frequency: s.frequency,
  interval: s.intervalCount,
  weekdays: s.weekdays,
  localTime: s.localTime.slice(0, 5),
  durationMinutes: s.durationMinutes,
  timeZone: s.timeZone,
  startsOn: s.startsOn,
  until: s.untilOn,
  count: s.occurrenceCount,
  splitFromId: s.splitFromId,
});

const zOccurrenceConflicts = z.object({ date: z.string(), conflicts: z.array(z.record(z.string(), z.unknown())) });

export const createSeries = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'agenda.series.create',
  method: 'POST',
  path: '/agenda/series',
  summary: S('Agendar consultas recorrentes', 'Book recurring appointments', 'Agendar citas recurrentes'),
  tags: TAGS,
  permission: P.BOOK,
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  input: z
    .object({
      patientId: zId(),
      professionalId: zId(),
      procedureId: zId().nullish(),
      roomId: zId().nullish(),
      startsOn: z.string().regex(zDateRe).refine(isRealDate, 'validation.agenda_date'),
      localTime: z.string().regex(zTimeRe),
      durationMinutes: z.number().int().min(5).max(720).multipleOf(5).nullish(),
      frequency: z.enum(['daily', 'weekly', 'monthly']),
      interval: z.number().int().min(1).max(52).default(1),
      weekdays: z.array(z.number().int().min(0).max(6)).max(7).default([]),
      count: z.number().int().min(1).max(200).nullish(),
      until: z.string().regex(zDateRe).refine(isRealDate, 'validation.agenda_date').nullish(),
      notes: z.string().trim().max(2000).nullish(),
      allowOutsideHours: z.boolean().default(false),
      /** Book the dates that are free and report the others (instead of refusing the series). */
      skipConflicts: z.boolean().default(false),
    })
    .refine((v) => !!v.count !== !!v.until, { message: 'validation.agenda_series_end', path: ['count'] })
    .refine((v) => !v.until || v.until >= v.startsOn, { message: 'validation.agenda_range', path: ['until'] }),
  output: z.object({ series: zSeries, created: z.array(zAppointment), skipped: z.array(zOccurrenceConflicts) }),
  handler: async (ctx, input) => {
    const clinicId = clinicOf(ctx);
    requireOnAppointment(ctx, P.BOOK, { clinicId, professionalId: input.professionalId });
    const patient = await loadPatient(ctx, input.patientId);
    const slot = await resolveSlot(ctx, { clinicId, professionalUserId: input.professionalId, procedureId: input.procedureId ?? null, roomId: input.roomId ?? null, durationMinutes: input.durationMinutes ?? null });
    const rule: RecurrenceRule = { frequency: input.frequency, interval: input.interval, weekdays: input.weekdays, startsOn: input.startsOn, until: input.until ?? null, count: input.count ?? null };
    const now = ctx.services.now().getTime();
    const dates = occurrences(rule).filter((d) => zonedToUtc(d, input.localTime, slot.timeZone).getTime() + slot.durationMinutes * 60_000 > now);
    if (dates.length === 0) throw new AppError('validation_failed', { details: { fields: { startsOn: 'validation.agenda_series_empty' } } });
    await lockAgenda(ctx, lockKeys({ professionalUserId: input.professionalId, roomId: slot.roomId, patientId: patient.id }));
    const plan = await Promise.all(
      dates.map(async (date) => {
        const start = zonedToUtc(date, input.localTime, slot.timeZone);
        const end = new Date(start.getTime() + slot.durationMinutes * 60_000);
        const conflicts = await findConflicts(
          ctx,
          { clinicId, timeZone: slot.timeZone, professionalUserId: input.professionalId, professionalProfileId: slot.profileId, patientId: patient.id, roomId: slot.roomId, start, end, bufferMinutes: slot.bufferMinutes, excludeSessionIds: [] },
          { allowOutsideHours: input.allowOutsideHours },
        );
        return { date, start, conflicts };
      }),
    );
    const blocked = plan.filter((p) => p.conflicts.length > 0);
    if (blocked.length && !input.skipConflicts) throw new AppError('schedule_conflict', { details: { occurrences: blocked.map((b) => ({ date: b.date, conflicts: b.conflicts })) } });
    const free = plan.filter((p) => p.conflicts.length === 0);
    if (free.length === 0) throw new AppError('schedule_conflict', { details: { occurrences: blocked.map((b) => ({ date: b.date, conflicts: b.conflicts })) } });
    const [series] = await ctx.tx
      .insert(agendaSeries)
      .values({
        id: newId(),
        organizationId: orgOf(ctx),
        clinicId,
        patientId: patient.id,
        professionalId: input.professionalId,
        roomId: slot.roomId,
        procedureId: slot.procedure?.id ?? null,
        frequency: input.frequency,
        intervalCount: input.interval,
        weekdays: input.weekdays,
        localTime: input.localTime,
        durationMinutes: slot.durationMinutes,
        bufferMinutes: slot.bufferMinutes,
        timeZone: slot.timeZone,
        startsOn: input.startsOn,
        untilOn: input.until ?? null,
        occurrenceCount: input.count ?? null,
      })
      .returning();
    const created: AppointmentRow[] = [];
    for (const p of free) {
      created.push(
        await createAppointment(ctx, {
          clinicId,
          patientId: patient.id,
          professionalUserId: input.professionalId,
          procedureId: slot.procedure?.id ?? null,
          roomId: slot.roomId,
          start: p.start,
          durationMinutes: slot.durationMinutes,
          notes: input.notes ?? null,
          allowOutsideHours: input.allowOutsideHours,
          source: 'series',
          seriesId: series!.id,
          occurrenceOn: p.date,
          checked: true,
        }),
      );
    }
    await ctx.audit({ action: 'agenda.series.create', targetType: 'appointment_series', targetId: series!.id, clinicId, after: { ...seriesOut(series!), booked: free.map((p) => p.date), skipped: blocked.map((b) => b.date) } });
    return { series: seriesOut(series!), created: await appointmentViews(ctx, created), skipped: blocked.map((b) => ({ date: b.date, conflicts: b.conflicts as unknown as Record<string, unknown>[] })) };
  },
});

export const getSeries = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'agenda.series.get',
  method: 'GET',
  path: '/agenda/series/{seriesId}',
  summary: S('Série de consultas', 'Appointment series', 'Serie de citas'),
  tags: TAGS,
  permission: P.READ,
  scope: ownScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ seriesId: zId() }),
  output: z.object({ series: zSeries, occurrences: z.array(zAppointment) }),
  handler: async (ctx, input) => {
    const series = await loadSeries(ctx, input.seriesId);
    requireOnAppointment(ctx, P.READ, { clinicId: series.clinicId, professionalId: series.professionalId });
    const rows = await seriesRows(ctx, [series.id], null);
    return { series: seriesOut(series), occurrences: await appointmentViews(ctx, rows) };
  },
});

async function loadSeries(ctx: ActionContext, seriesId: string, lock = false): Promise<SeriesRow> {
  const q = ctx.tx.select().from(agendaSeries).where(and(eq(agendaSeries.id, seriesId), eq(agendaSeries.organizationId, orgOf(ctx)), isNull(agendaSeries.deletedAt)));
  const [s] = lock ? await q.for('update') : await q;
  if (!s) throw new AppError('not_found', { details: { resource: 'appointment_series' } });
  return s;
}

/** Occurrences of series (all, or only scheduled ones from a local date on), in order. */
async function seriesRows(ctx: ActionContext, seriesIds: string[], scheduledFrom: string | null, lock = false): Promise<AppointmentRow[]> {
  const q = ctx.tx
    .select({ session: treatmentSessions, booking: agendaBookings })
    .from(agendaBookings)
    .innerJoin(treatmentSessions, eq(treatmentSessions.id, agendaBookings.sessionId))
    .where(
      and(
        inArray(agendaBookings.seriesId, seriesIds),
        isNull(treatmentSessions.deletedAt),
        scheduledFrom ? and(eq(treatmentSessions.status, 'scheduled'), gte(agendaBookings.occurrenceOn, scheduledFrom), gt(treatmentSessions.startsAt, ctx.services.now())) : undefined,
      ),
    )
    .orderBy(asc(treatmentSessions.startsAt))
    .limit(400);
  const rows = lock ? await q.for('update') : await q;
  return rows.map((r) => ({ session: r.session, booking: r.booking }));
}

/**
 * Moves this occurrence and the following ones, or all future ones: each keeps its own date
 * shifted by the same number of days and takes the new local time (DST-correct per date).
 */
export async function moveSeries(ctx: ActionContext, row: AppointmentRow, move: Move, applyTo: 'following' | 'all', allowOutsideHours: boolean): Promise<AppointmentRow> {
  const series = await loadSeries(ctx, row.booking!.seriesId!, true);
  const tz = series.timeZone;
  const from = applyTo === 'all' ? '1900-01-01' : (row.booking!.occurrenceOn ?? localParts(row.session.startsAt, tz).date);
  const targets = await seriesRows(ctx, [series.id], from, true);
  if (!targets.some((t) => t.session.id === row.session.id)) targets.unshift(row);
  const dayDelta = daysBetween(localParts(row.session.startsAt, tz).date, localParts(move.start, tz).date);
  const newTime = localParts(move.start, tz).time;
  const plans: { row: AppointmentRow; plan: PlannedMove }[] = [];
  for (const t of targets) {
    const date = addDays(localParts(t.session.startsAt, tz).date, dayDelta);
    plans.push({ row: t, plan: await planMove(ctx, t, { ...move, start: zonedToUtc(date, newTime, tz) }) });
  }
  const keys = plans.flatMap((p) => lockKeys({ professionalUserId: p.plan.professionalUserId, roomId: p.plan.roomId, patientId: p.row.session.patientId }));
  await lockAgenda(ctx, keys);
  const ids = targets.map((t) => t.session.id);
  const blocked: { appointmentId: string; date: string; conflicts: Conflict[] }[] = [];
  for (const p of plans) {
    const conflicts = await moveConflicts(ctx, p.row, p.plan, allowOutsideHours, ids);
    if (conflicts.length) blocked.push({ appointmentId: p.row.session.id, date: localParts(p.plan.start, tz).date, conflicts });
  }
  if (blocked.length) throw new AppError('schedule_conflict', { details: { occurrences: blocked } });
  const first = plans[0]!;
  let targetSeriesId = series.id;
  const ruleChange = {
    localTime: newTime,
    durationMinutes: Math.round((first.plan.end.getTime() - first.plan.start.getTime()) / 60_000),
    professionalId: first.plan.professionalUserId,
    roomId: first.plan.roomId,
    weekdays: series.weekdays.map((w) => (((w + dayDelta) % 7) + 7) % 7),
  };
  const firstDate = localParts(first.plan.start, tz).date;
  const thisOn = row.booking!.occurrenceOn ?? localParts(row.session.startsAt, tz).date;
  if (applyTo === 'following' && thisOn > series.startsOn) {
    // Split: the original series ends the day before; a new one continues with the change.
    const [next] = await ctx.tx
      .insert(agendaSeries)
      .values({
        id: newId(),
        organizationId: series.organizationId,
        clinicId: series.clinicId,
        patientId: series.patientId,
        procedureId: series.procedureId,
        frequency: series.frequency,
        intervalCount: series.intervalCount,
        bufferMinutes: series.bufferMinutes,
        timeZone: tz,
        startsOn: firstDate,
        untilOn: series.untilOn ? addDays(series.untilOn, dayDelta) : null,
        occurrenceCount: series.occurrenceCount ? targets.length : null,
        splitFromId: series.id,
        ...ruleChange,
      })
      .returning();
    await ctx.tx.update(agendaSeries).set({ untilOn: addDays(thisOn, -1), occurrenceCount: null }).where(eq(agendaSeries.id, series.id));
    targetSeriesId = next!.id;
  } else {
    await ctx.tx
      .update(agendaSeries)
      .set({ ...ruleChange, ...(applyTo === 'all' ? { startsOn: addDays(series.startsOn, dayDelta), untilOn: series.untilOn ? addDays(series.untilOn, dayDelta) : null } : {}) })
      .where(eq(agendaSeries.id, series.id));
  }
  for (const p of plans) {
    await applyMove(ctx, p.row, p.plan);
    await ctx.tx.update(agendaBookings).set({ seriesId: targetSeriesId, occurrenceOn: localParts(p.plan.start, tz).date }).where(eq(agendaBookings.sessionId, p.row.session.id));
  }
  await ctx.audit({ action: 'agenda.series.move', targetType: 'appointment_series', targetId: series.id, clinicId: series.clinicId, before: seriesOut(series), after: { applyTo, seriesId: targetSeriesId, dayDelta, ...ruleChange, moved: plans.map((p) => p.row.session.id) } });
  return loadAppointment(ctx, row.session.id);
}

/** Cancels this occurrence and the following ones (the series ends), or all future ones. */
export async function cancelSeries(ctx: ActionContext, row: AppointmentRow, v: { reason: string; byPatient: boolean }, applyTo: 'following' | 'all'): Promise<AppointmentRow> {
  const series = await loadSeries(ctx, row.booking!.seriesId!, true);
  const thisOn = row.booking!.occurrenceOn ?? localParts(row.session.startsAt, series.timeZone).date;
  const targets = await seriesRows(ctx, [series.id], applyTo === 'all' ? '1900-01-01' : thisOn, true);
  if (!targets.some((t) => t.session.id === row.session.id) && row.session.status === 'scheduled') targets.unshift(row);
  for (const t of targets) await cancelAppointmentRow(ctx, t, v);
  if (applyTo === 'following' && thisOn > series.startsOn) await ctx.tx.update(agendaSeries).set({ untilOn: addDays(thisOn, -1), occurrenceCount: null }).where(eq(agendaSeries.id, series.id));
  await ctx.audit({ action: 'agenda.series.cancel', targetType: 'appointment_series', targetId: series.id, clinicId: series.clinicId, reason: v.reason, after: { applyTo, cancelled: targets.map((t) => t.session.id), from: thisOn } });
  return loadAppointment(ctx, row.session.id);
}

defineProposalEffects('agenda.series.create', (input, locale) => {
  const n = typeof input.count === 'number' ? input.count : null;
  return [n ? { 'pt-BR': `${n} consultas recorrentes`, en: `${n} recurring appointments`, es: `${n} citas recurrentes` }[locale] : { 'pt-BR': 'Consultas recorrentes até a data final', en: 'Recurring appointments until the end date', es: 'Citas recurrentes hasta la fecha final' }[locale]];
});

export const seriesActions = [createSeries, getSeries];
