import { and, asc, desc, eq, gte, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { agendaBookings, agendaConfirmationRequests, encodeCursor, treatmentSessions } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { defineProposalEffects } from '../../ai/effects';
import { AppError } from '../../errors';
import { iso, isoOrNull, pageLimit, readCursor, requireActor, S, zId, zIso, zPageInput, zReason } from '../shared';
import { sealText } from '../clinical/crypto';
import { clinicOf, loadPatient, ownScope } from '../clinical/shared';
import { agendaReach, canOnAppointment, reachCovers, reachFilter, requireOnAppointment } from './access';
import { freeSlots, lockAgenda, lockKeys } from './availability';
import { applyMove, assertVersion, cancelAppointmentRow, createAppointment, moveAppointment, moveConflicts, planMove } from './booking';
import {
  activeProcedure,
  appointmentHref,
  appointmentView,
  appointmentViews,
  attendingProfessional,
  clinicTimeZone,
  decryptNotes,
  ensureBooking,
  loadAppointment,
  publishAppointment,
  refreshNextVisit,
  zAppointment,
  type AppointmentRow,
} from './model';
import { AGENDA_PERMISSIONS as P } from './permissions';
import { moveSeries, cancelSeries } from './series';
import { addDays, dayRange, daysBetween, isRealDate, localDateOf, zDateRe } from './time';

/**
 * Appointments: day/week lists, the month overview, booking, drag-to-reschedule (conflicts
 * checked on the server), cancellations with a reason (restorable), check-in and no-shows.
 * Everything is in the unit's time zone; every change is audited and published on the agenda
 * channel. The AI reads and proposes; a permitted person confirms (law 8).
 */
const TAGS = ['agenda'];
const zDate = () => z.string().regex(zDateRe).refine(isRealDate, 'validation.agenda_date');
const zDuration = () => z.number().int().min(5).max(720).multipleOf(5);
const zApplyTo = () => z.enum(['this', 'following', 'all']).default('this');

function requireClinicParam(ctx: ActionContext, clinicId: string): string {
  if (clinicId !== clinicOf(ctx)) throw new AppError('tenant_invalid', { details: { path: 'clinicId' } });
  return clinicId;
}

async function rowsFor(ctx: ActionContext, sessions: (typeof treatmentSessions.$inferSelect)[]): Promise<AppointmentRow[]> {
  if (sessions.length === 0) return [];
  const bookings = await ctx.tx.select().from(agendaBookings).where(inArray(agendaBookings.sessionId, sessions.map((s) => s.id)));
  return sessions.map((session) => ({ session, booking: bookings.find((b) => b.sessionId === session.id) ?? null }));
}

// ── Reads ─────────────────────────────────────────────────────────────────────────────

export const listAppointments = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'agenda.appointments.list',
  method: 'GET',
  path: '/agenda/clinics/{clinicId}/appointments',
  summary: S('Agenda do dia ou da semana', 'Day or week schedule', 'Agenda del día o de la semana'),
  tags: TAGS,
  permission: P.READ,
  scope: ownScope,
  audit: 'none',
  ai: 'read',
  input: z.object({
    clinicId: zId(),
    from: zDate(),
    /** Inclusive local date; at most 7 days from `from`. */
    to: zDate(),
    professionalId: zId().optional(),
    roomId: zId().optional(),
    includeCancelled: z.coerce.boolean().optional(),
    ...zPageInput,
  }),
  output: z.object({ items: z.array(zAppointment), nextCursor: z.string().nullable(), timeZone: z.string(), from: z.string(), to: z.string() }),
  handler: async (ctx, input) => {
    const clinicId = requireClinicParam(ctx, input.clinicId);
    const span = daysBetween(input.from, input.to);
    if (span < 0 || span > 6) throw new AppError('validation_failed', { details: { fields: { to: 'validation.agenda_range' } } });
    const reach = agendaReach(ctx, P.READ, clinicId);
    const tz = await clinicTimeZone(ctx.tx, clinicId);
    const [start] = dayRange(input.from, tz);
    const [, end] = dayRange(input.to, tz);
    const limit = pageLimit(input.limit ?? 200);
    const cursor = readCursor(input.cursor, 2);
    const sessions = await ctx.tx
      .select({ s: treatmentSessions })
      .from(treatmentSessions)
      .leftJoin(agendaBookings, eq(agendaBookings.sessionId, treatmentSessions.id))
      .where(
        and(
          eq(treatmentSessions.clinicId, clinicId),
          isNull(treatmentSessions.deletedAt),
          gte(treatmentSessions.startsAt, start),
          lt(treatmentSessions.startsAt, end),
          reachFilter(reach, treatmentSessions.professionalId),
          input.professionalId ? eq(treatmentSessions.professionalId, input.professionalId) : undefined,
          input.roomId ? eq(agendaBookings.roomId, input.roomId) : undefined,
          input.includeCancelled ? undefined : sql`${treatmentSessions.status} <> 'cancelled'`,
          cursor ? sql`(${treatmentSessions.startsAt}, ${treatmentSessions.id}) > (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
        ),
      )
      .orderBy(asc(treatmentSessions.startsAt), asc(treatmentSessions.id))
      .limit(limit + 1);
    const page = sessions.slice(0, limit).map((r) => r.s);
    const last = page[page.length - 1];
    return {
      items: await appointmentViews(ctx, await rowsFor(ctx, page)),
      nextCursor: sessions.length > limit && last ? encodeCursor([iso(last.startsAt), last.id]) : null,
      timeZone: tz,
      from: input.from,
      to: input.to,
    };
  },
});

export const monthOverview = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'agenda.month',
  method: 'GET',
  path: '/agenda/clinics/{clinicId}/month',
  summary: S('Agenda do mês (resumo por dia)', 'Month schedule (summary per day)', 'Agenda del mes (resumen por día)'),
  tags: TAGS,
  permission: P.READ,
  scope: ownScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ clinicId: zId(), month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), professionalId: zId().optional() }),
  output: z.object({
    month: z.string(),
    timeZone: z.string(),
    days: z.array(z.object({ date: z.string(), total: z.number().int(), confirmed: z.number().int(), cancelled: z.number().int(), noShow: z.number().int(), completed: z.number().int() })),
  }),
  handler: async (ctx, input) => {
    const clinicId = requireClinicParam(ctx, input.clinicId);
    const reach = agendaReach(ctx, P.READ, clinicId);
    const tz = await clinicTimeZone(ctx.tx, clinicId);
    const first = `${input.month}-01`;
    const next = addDays(`${input.month}-28`, 4).slice(0, 7);
    const [start] = dayRange(first, tz);
    const [end] = dayRange(`${next}-01`, tz);
    const localDay = sql<string>`to_char(${treatmentSessions.startsAt} at time zone ${tz}, 'YYYY-MM-DD')`;
    const rows = await ctx.tx
      .select({
        date: localDay,
        total: sql<number>`(count(*) filter (where ${treatmentSessions.status} <> 'cancelled'))::int`,
        confirmed: sql<number>`(count(*) filter (where ${agendaBookings.confirmationStatus} = 'confirmed' and ${treatmentSessions.status} <> 'cancelled'))::int`,
        cancelled: sql<number>`(count(*) filter (where ${treatmentSessions.status} = 'cancelled'))::int`,
        noShow: sql<number>`(count(*) filter (where ${treatmentSessions.status} = 'no_show'))::int`,
        completed: sql<number>`(count(*) filter (where ${treatmentSessions.status} = 'completed'))::int`,
      })
      .from(treatmentSessions)
      .leftJoin(agendaBookings, eq(agendaBookings.sessionId, treatmentSessions.id))
      .where(
        and(
          eq(treatmentSessions.clinicId, clinicId),
          isNull(treatmentSessions.deletedAt),
          gte(treatmentSessions.startsAt, start),
          lt(treatmentSessions.startsAt, end),
          reachFilter(reach, treatmentSessions.professionalId),
          input.professionalId ? eq(treatmentSessions.professionalId, input.professionalId) : undefined,
        ),
      )
      .groupBy(sql`1`)
      .orderBy(sql`1`);
    return { month: input.month, timeZone: tz, days: rows };
  },
});

const zConfirmationEntry = z.object({
  id: zId(),
  kind: z.enum(['confirmation', 'reminder']),
  automatic: z.boolean(),
  channel: z.string().nullable(),
  sentAt: zIso(),
  response: z.enum(['confirmed', 'declined']).nullable(),
  respondedAt: zIso().nullable(),
  responseVia: z.string().nullable(),
});

export const zAppointmentDetail = zAppointment.extend({
  notes: z.string().nullable(),
  messages: z.array(zConfirmationEntry),
  attendance: z.object({ noShows: z.number().int(), cancellations: z.number().int(), completed: z.number().int() }),
  can: z.object({ book: z.boolean(), cancel: z.boolean(), attendance: z.boolean(), confirm: z.boolean() }),
});

export async function appointmentDetail(ctx: ActionContext, row: AppointmentRow) {
  const [view, notes, messages, attendance] = await Promise.all([
    appointmentView(ctx, row),
    decryptNotes(ctx, row.booking),
    ctx.tx.select().from(agendaConfirmationRequests).where(and(eq(agendaConfirmationRequests.sessionId, row.session.id), isNull(agendaConfirmationRequests.deletedAt))).orderBy(desc(agendaConfirmationRequests.sentAt)).limit(50),
    ctx.tx
      .select({
        noShows: sql<number>`(count(*) filter (where ${treatmentSessions.status} = 'no_show'))::int`,
        cancellations: sql<number>`(count(*) filter (where ${treatmentSessions.status} = 'cancelled'))::int`,
        completed: sql<number>`(count(*) filter (where ${treatmentSessions.status} = 'completed'))::int`,
      })
      .from(treatmentSessions)
      .where(and(eq(treatmentSessions.patientId, row.session.patientId), isNull(treatmentSessions.deletedAt))),
  ]);
  const target = { clinicId: row.session.clinicId, professionalId: row.session.professionalId };
  return {
    ...view,
    notes,
    messages: messages.map((m) => ({ id: m.id, kind: m.kind, automatic: m.ruleId !== null, channel: m.channel, sentAt: iso(m.sentAt), response: m.response, respondedAt: isoOrNull(m.respondedAt), responseVia: m.responseVia })),
    attendance: attendance[0] ?? { noShows: 0, cancellations: 0, completed: 0 },
    can: { book: canOnAppointment(ctx, P.BOOK, target), cancel: canOnAppointment(ctx, P.CANCEL, target), attendance: canOnAppointment(ctx, P.ATTENDANCE, target), confirm: canOnAppointment(ctx, P.CONFIRM, target) },
  };
}

export const getAppointment = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'agenda.appointments.get',
  method: 'GET',
  path: '/agenda/appointments/{appointmentId}',
  summary: S('Consulta', 'Appointment', 'Cita'),
  tags: TAGS,
  permission: P.READ,
  scope: ownScope,
  audit: 'read',
  ai: 'read',
  input: z.object({ appointmentId: zId() }),
  output: zAppointmentDetail,
  handler: async (ctx, input) => {
    const row = await loadAppointment(ctx, input.appointmentId);
    requireOnAppointment(ctx, P.READ, row.session);
    return appointmentDetail(ctx, row);
  },
});

export const patientAttendance = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'agenda.patients.attendance',
  method: 'GET',
  path: '/agenda/patients/{patientId}/attendance',
  summary: S('Faltas e cancelamentos do paciente', 'Patient no-shows and cancellations', 'Ausencias y cancelaciones del paciente'),
  tags: TAGS,
  permission: P.READ,
  scope: ownScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ patientId: zId(), ...zPageInput }),
  output: z.object({ noShows: z.number().int(), cancellations: z.number().int(), items: z.array(zAppointment), nextCursor: z.string().nullable() }),
  handler: async (ctx, input) => {
    const reach = agendaReach(ctx, P.READ, clinicOf(ctx));
    const patient = await loadPatient(ctx, input.patientId);
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const scoped = and(eq(treatmentSessions.patientId, patient.id), isNull(treatmentSessions.deletedAt), reach.wide ? eq(treatmentSessions.clinicId, clinicOf(ctx)) : reachFilter(reach, treatmentSessions.professionalId));
    const [counts] = await ctx.tx
      .select({
        noShows: sql<number>`(count(*) filter (where ${treatmentSessions.status} = 'no_show'))::int`,
        cancellations: sql<number>`(count(*) filter (where ${treatmentSessions.status} = 'cancelled'))::int`,
      })
      .from(treatmentSessions)
      .where(scoped);
    const rows = await ctx.tx
      .select()
      .from(treatmentSessions)
      .where(
        and(
          scoped,
          or(eq(treatmentSessions.status, 'no_show'), eq(treatmentSessions.status, 'cancelled')),
          cursor ? sql`(${treatmentSessions.startsAt}, ${treatmentSessions.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(treatmentSessions.startsAt), desc(treatmentSessions.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      noShows: counts?.noShows ?? 0,
      cancellations: counts?.cancellations ?? 0,
      items: await appointmentViews(ctx, await rowsFor(ctx, page)),
      nextCursor: rows.length > limit && last ? encodeCursor([iso(last.startsAt), last.id]) : null,
    };
  },
});

export const findSlots = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'agenda.slots.find',
  method: 'GET',
  path: '/agenda/clinics/{clinicId}/slots',
  summary: S('Horários livres de um profissional', 'Free slots of a professional', 'Horarios libres de un profesional'),
  tags: TAGS,
  permission: P.READ,
  scope: ownScope,
  audit: 'none',
  ai: 'read',
  input: z.object({
    clinicId: zId(),
    professionalId: zId(),
    from: zDate(),
    days: z.coerce.number().int().min(1).max(14).default(7),
    durationMinutes: z.coerce.number().int().min(5).max(720).optional(),
    procedureId: zId().optional(),
    roomId: zId().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(30),
  }),
  output: z.object({ timeZone: z.string(), items: z.array(z.object({ startsAt: zIso(), endsAt: zIso() })) }),
  handler: async (ctx, input) => {
    const clinicId = requireClinicParam(ctx, input.clinicId);
    const reach = agendaReach(ctx, P.READ, clinicId);
    if (!reachCovers(reach, input.professionalId)) throw new AppError('permission_denied', { details: { permission: P.READ } });
    const profile = await attendingProfessional(ctx, clinicId, input.professionalId);
    const tz = await clinicTimeZone(ctx.tx, clinicId);
    const proc = input.procedureId ? await activeProcedure(ctx, input.procedureId) : null;
    const dates = Array.from({ length: input.days }, (_, i) => addDays(input.from, i));
    const items = await freeSlots(
      ctx,
      {
        profileId: profile.id,
        professionalUserId: input.professionalId,
        timeZone: tz,
        dates,
        durationMinutes: input.durationMinutes ?? proc?.durationMinutes ?? 30,
        bufferMinutes: proc?.bufferMinutes ?? 0,
        slotMinutes: profile.slotMinutes,
        roomId: input.roomId ?? profile.defaultRoomId ?? null,
        notBefore: ctx.services.now(),
        limit: input.limit,
      },
      (d) => dayRange(d, tz),
    );
    return { timeZone: tz, items };
  },
});

// ── Mutations ─────────────────────────────────────────────────────────────────────────

const zBookInput = z.object({
  patientId: zId(),
  professionalId: zId(),
  procedureId: zId().nullish(),
  roomId: zId().nullish(),
  startsAt: zIso(),
  durationMinutes: zDuration().nullish(),
  notes: z.string().trim().max(2000).nullish(),
  /** Book outside the professional's working hours on purpose (an extra appointment). */
  allowOutsideHours: z.boolean().default(false),
});

export const bookAppointment = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'agenda.appointments.book',
  method: 'POST',
  path: '/agenda/appointments',
  summary: S('Agendar consulta', 'Book an appointment', 'Agendar cita'),
  tags: TAGS,
  permission: P.BOOK,
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  input: zBookInput,
  output: zAppointment,
  handler: async (ctx, input) => {
    const clinicId = clinicOf(ctx);
    requireOnAppointment(ctx, P.BOOK, { clinicId, professionalId: input.professionalId });
    const row = await createAppointment(ctx, {
      clinicId,
      patientId: input.patientId,
      professionalUserId: input.professionalId,
      procedureId: input.procedureId ?? null,
      roomId: input.roomId ?? null,
      start: new Date(input.startsAt),
      durationMinutes: input.durationMinutes ?? null,
      notes: input.notes ?? null,
      allowOutsideHours: input.allowOutsideHours,
      source: 'agenda',
    });
    return appointmentView(ctx, row);
  },
});

export const rescheduleAppointment = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'agenda.appointments.reschedule',
  method: 'POST',
  path: '/agenda/appointments/{appointmentId}/reschedule',
  summary: S('Remarcar consulta', 'Reschedule an appointment', 'Reprogramar cita'),
  tags: TAGS,
  permission: P.BOOK,
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({
    appointmentId: zId(),
    startsAt: zIso(),
    durationMinutes: zDuration().nullish(),
    professionalId: zId().optional(),
    /** Omit to keep the room; null frees it. */
    roomId: zId().nullable().optional(),
    allowOutsideHours: z.boolean().default(false),
    /** The version the person saw (offline edits): a newer change is a conflict, never overwritten. */
    expectedVersion: z.string().max(40).nullish(),
    /** For recurring appointments: this one, this and the following, or the whole series. */
    applyTo: zApplyTo(),
  }),
  output: zAppointment,
  handler: async (ctx, input) => {
    const row = await loadAppointment(ctx, input.appointmentId, true);
    requireOnAppointment(ctx, P.BOOK, row.session);
    if (input.professionalId && input.professionalId !== row.session.professionalId) requireOnAppointment(ctx, P.BOOK, { clinicId: row.session.clinicId, professionalId: input.professionalId });
    assertVersion(row, input.expectedVersion);
    if (row.session.status !== 'scheduled') throw new AppError('invalid_state', { details: { status: row.session.status } });
    const move = { start: new Date(input.startsAt), durationMinutes: input.durationMinutes ?? null, professionalUserId: input.professionalId, roomId: input.roomId };
    if (input.applyTo !== 'this' && row.booking?.seriesId) {
      const updated = await moveSeries(ctx, row, move, input.applyTo, input.allowOutsideHours);
      return appointmentView(ctx, updated);
    }
    return appointmentView(ctx, await moveAppointment(ctx, row, move, input.allowOutsideHours));
  },
});

export const cancelAppointment = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'agenda.appointments.cancel',
  method: 'POST',
  path: '/agenda/appointments/{appointmentId}/cancel',
  summary: S('Cancelar consulta', 'Cancel an appointment', 'Cancelar cita'),
  tags: TAGS,
  permission: P.CANCEL,
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ appointmentId: zId(), reason: zReason(), byPatient: z.boolean().default(false), expectedVersion: z.string().max(40).nullish(), applyTo: zApplyTo() }),
  output: zAppointment,
  handler: async (ctx, input) => {
    const row = await loadAppointment(ctx, input.appointmentId, true);
    requireOnAppointment(ctx, P.CANCEL, row.session);
    assertVersion(row, input.expectedVersion);
    if (input.applyTo !== 'this' && row.booking?.seriesId) return appointmentView(ctx, await cancelSeries(ctx, row, { reason: input.reason, byPatient: input.byPatient }, input.applyTo));
    return appointmentView(ctx, await cancelAppointmentRow(ctx, row, { reason: input.reason, byPatient: input.byPatient }));
  },
});

export const restoreAppointment = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'agenda.appointments.restore',
  method: 'POST',
  path: '/agenda/appointments/{appointmentId}/restore',
  summary: S('Restaurar consulta cancelada', 'Restore a cancelled appointment', 'Restaurar cita cancelada'),
  tags: TAGS,
  permission: P.CANCEL,
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ appointmentId: zId(), allowOutsideHours: z.boolean().default(false) }),
  output: zAppointment,
  handler: async (ctx, input) => {
    const row = await loadAppointment(ctx, input.appointmentId, true);
    requireOnAppointment(ctx, P.CANCEL, row.session);
    if (row.session.status !== 'cancelled') throw new AppError('invalid_state', { details: { status: row.session.status } });
    const plan = await planMove(ctx, row, { start: row.session.startsAt });
    if (plan.end.getTime() <= ctx.services.now().getTime()) throw new AppError('validation_failed', { details: { fields: { startsAt: 'validation.agenda_past' } } });
    await lockAgenda(ctx, lockKeys({ professionalUserId: plan.professionalUserId, roomId: plan.roomId, patientId: row.session.patientId }));
    const conflicts = await moveConflicts(ctx, row, plan, input.allowOutsideHours);
    if (conflicts.length) throw new AppError('schedule_conflict', { details: { conflicts } });
    const booking = await ensureBooking(ctx, row);
    await ctx.tx.update(treatmentSessions).set({ status: 'scheduled' }).where(eq(treatmentSessions.id, row.session.id));
    await ctx.tx.update(agendaBookings).set({ cancelledAt: null, cancelledBy: null, cancellationReason: null, cancelledByPatient: false }).where(eq(agendaBookings.id, booking.id));
    const restored = await applyMove(ctx, await loadAppointment(ctx, row.session.id, true), plan, 'restored');
    return appointmentView(ctx, restored);
  },
});

export const checkInAppointment = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'agenda.appointments.check_in',
  method: 'POST',
  path: '/agenda/appointments/{appointmentId}/check-in',
  summary: S('Registrar chegada do paciente', 'Record the patient’s arrival', 'Registrar la llegada del paciente'),
  tags: TAGS,
  permission: P.ATTENDANCE,
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ appointmentId: zId(), arrived: z.boolean().default(true), expectedVersion: z.string().max(40).nullish() }),
  output: zAppointment,
  handler: async (ctx, input) => {
    const row = await loadAppointment(ctx, input.appointmentId, true);
    requireOnAppointment(ctx, P.ATTENDANCE, row.session);
    assertVersion(row, input.expectedVersion);
    if (row.session.status !== 'scheduled' && row.session.status !== 'in_progress') throw new AppError('invalid_state', { details: { status: row.session.status } });
    const booking = await ensureBooking(ctx, row);
    await ctx.tx
      .update(agendaBookings)
      .set(input.arrived ? { checkedInAt: ctx.services.now(), checkedInBy: requireActor(ctx).userId } : { checkedInAt: null, checkedInBy: null })
      .where(eq(agendaBookings.id, booking.id));
    await ctx.audit({ action: 'agenda.appointments.check_in', targetType: 'appointment', targetId: row.session.id, clinicId: row.session.clinicId, before: { checkedInAt: isoOrNull(booking.checkedInAt) }, after: { arrived: input.arrived } });
    publishAppointment(ctx, row.session.clinicId, row.session.id, [row.session.professionalId], input.arrived ? 'checked_in' : 'check_in_undone');
    return appointmentView(ctx, await loadAppointment(ctx, row.session.id));
  },
});

export const markNoShow = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'agenda.appointments.no_show',
  method: 'POST',
  path: '/agenda/appointments/{appointmentId}/no-show',
  summary: S('Registrar falta (ou desfazer)', 'Record a no-show (or undo it)', 'Registrar ausencia (o deshacerla)'),
  tags: TAGS,
  permission: P.ATTENDANCE,
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ appointmentId: zId(), undo: z.boolean().default(false), expectedVersion: z.string().max(40).nullish() }),
  output: zAppointment,
  handler: async (ctx, input) => {
    const row = await loadAppointment(ctx, input.appointmentId, true);
    requireOnAppointment(ctx, P.ATTENDANCE, row.session);
    assertVersion(row, input.expectedVersion);
    const s = row.session;
    const booking = await ensureBooking(ctx, row);
    if (input.undo) {
      if (s.status !== 'no_show') throw new AppError('invalid_state', { details: { status: s.status } });
      await ctx.tx.update(treatmentSessions).set({ status: 'scheduled' }).where(eq(treatmentSessions.id, s.id));
      await ctx.tx.update(agendaBookings).set({ noShowAt: null, noShowBy: null }).where(eq(agendaBookings.id, booking.id));
    } else {
      if (s.status !== 'scheduled') throw new AppError('invalid_state', { details: { status: s.status } });
      if (s.startsAt.getTime() > ctx.services.now().getTime()) throw new AppError('validation_failed', { details: { fields: { appointmentId: 'validation.agenda_not_started' } } });
      await ctx.tx.update(treatmentSessions).set({ status: 'no_show' }).where(eq(treatmentSessions.id, s.id));
      await ctx.tx.update(agendaBookings).set({ noShowAt: ctx.services.now(), noShowBy: requireActor(ctx).userId }).where(eq(agendaBookings.id, booking.id));
    }
    await refreshNextVisit(ctx, s.patientId);
    await ctx.audit({ action: 'agenda.appointments.no_show', targetType: 'appointment', targetId: s.id, clinicId: s.clinicId, before: { status: s.status }, after: { status: input.undo ? 'scheduled' : 'no_show' } });
    publishAppointment(ctx, s.clinicId, s.id, [s.professionalId], input.undo ? 'no_show_undone' : 'no_show');
    return appointmentView(ctx, await loadAppointment(ctx, s.id));
  },
});

export const updateAppointmentNotes = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'agenda.appointments.notes',
  method: 'PUT',
  path: '/agenda/appointments/{appointmentId}/notes',
  summary: S('Observações da consulta', 'Appointment notes', 'Observaciones de la cita'),
  tags: TAGS,
  permission: P.BOOK,
  scope: ownScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ appointmentId: zId(), notes: z.string().trim().max(2000).nullable() }),
  output: zAppointmentDetail,
  handler: async (ctx, input) => {
    const row = await loadAppointment(ctx, input.appointmentId, true);
    requireOnAppointment(ctx, P.BOOK, row.session);
    const booking = await ensureBooking(ctx, row);
    await ctx.tx
      .update(agendaBookings)
      .set({ notesCiphertext: input.notes ? sealText(ctx.services.crypto, 'agenda_bookings', 'notes', booking.id, input.notes) : null })
      .where(eq(agendaBookings.id, booking.id));
    // Notes are clinical-adjacent free text: the audit keeps only that they changed.
    await ctx.audit({ action: 'agenda.appointments.notes', targetType: 'appointment', targetId: row.session.id, clinicId: row.session.clinicId, after: { notes: input.notes ? 'set' : 'cleared' } });
    publishAppointment(ctx, row.session.clinicId, row.session.id, [row.session.professionalId], 'notes');
    return appointmentDetail(ctx, await loadAppointment(ctx, row.session.id));
  },
});

// ── What a proposal will do (shown before a person confirms) ───────────────────────────
const fmtWhen = (value: unknown, locale: string) => {
  if (typeof value !== 'string') return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '' : new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short', timeZone: 'UTC' }).format(d) + ' UTC';
};
defineProposalEffects('agenda.appointments.book', (input, locale) => [{ 'pt-BR': 'Nova consulta em', en: 'New appointment on', es: 'Nueva cita el' }[locale] + ' ' + fmtWhen(input.startsAt, locale)]);
defineProposalEffects('agenda.appointments.reschedule', (input, locale) => [
  { 'pt-BR': 'Consulta remarcada para', en: 'Appointment moved to', es: 'Cita reprogramada para' }[locale] + ' ' + fmtWhen(input.startsAt, locale),
  ...(input.applyTo && input.applyTo !== 'this' ? [{ 'pt-BR': 'Aplica-se a outras datas da série', en: 'Applies to other dates of the series', es: 'Se aplica a otras fechas de la serie' }[locale]] : []),
]);
defineProposalEffects('agenda.appointments.cancel', (_input, locale) => [{ 'pt-BR': 'Consulta cancelada (pode ser restaurada)', en: 'Appointment cancelled (can be restored)', es: 'Cita cancelada (se puede restaurar)' }[locale]]);

export const appointmentActions = [listAppointments, monthOverview, getAppointment, patientAttendance, findSlots, bookAppointment, rescheduleAppointment, cancelAppointment, restoreAppointment, checkInAppointment, markNoShow, updateAppointmentNotes];

export { appointmentHref, localDateOf };
