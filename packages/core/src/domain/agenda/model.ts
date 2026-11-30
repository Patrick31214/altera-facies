import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { agendaBookings, agendaProfessionals, agendaRooms, newId, patients, procedures, treatmentSessions, users } from '@af/db';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { clinicChannel, userChannel } from '../../platform/realtime';
import { iso, isoOrNull, zId, zIso } from '../shared';
import { openText } from '../clinical/crypto';
import { patientDisplayName } from '../clinical/patients';
import { orgOf } from '../clinical/shared';
import { clinicTimeZone } from '../clinical/stock';

/**
 * The agenda's read model: an appointment is a treatment session plus its booking (room,
 * series, confirmation, check-in, cancellation, no-show). Sessions created outside the agenda
 * (walk-ins, the clinical flow) have no booking yet and read with the defaults.
 */
export type SessionRow = typeof treatmentSessions.$inferSelect;
export type BookingRow = typeof agendaBookings.$inferSelect;
export interface AppointmentRow {
  readonly session: SessionRow;
  readonly booking: BookingRow | null;
}

export const SESSION_STATUSES = ['scheduled', 'in_progress', 'completed', 'cancelled', 'no_show'] as const;
export const zConfirmationStatus = z.enum(['unconfirmed', 'requested', 'confirmed', 'declined']);
export const zConfirmationVia = z.enum(['link', 'portal', 'reply', 'phone', 'in_person']);
/** A patient who has not arrived 15 minutes after the start is "late" (follow-up). */
export const LATE_AFTER_MS = 15 * 60_000;
export const DEFAULT_DURATION_MIN = 30;

export const zAppointment = z.object({
  id: zId(),
  clinicId: zId(),
  number: z.number().int(),
  status: z.enum(SESSION_STATUSES),
  startsAt: zIso(),
  endsAt: zIso(),
  durationMinutes: z.number().int(),
  bufferMinutes: z.number().int(),
  patient: z.object({ id: zId(), displayName: z.string(), recordNumber: z.number().int(), firstVisit: z.boolean(), noShowCount: z.number().int() }),
  professional: z.object({ id: zId(), name: z.string() }).nullable(),
  room: z.object({ id: zId(), name: z.string(), color: z.string().nullable() }).nullable(),
  procedure: z.object({ id: zId(), name: z.string(), category: z.string(), color: z.string().nullable() }).nullable(),
  procedureSummary: z.string().nullable(),
  confirmation: z.object({ status: zConfirmationStatus, at: zIso().nullable(), via: zConfirmationVia.nullable() }),
  series: z.object({ id: zId(), occurrenceOn: z.string().nullable() }).nullable(),
  source: z.enum(['agenda', 'series', 'waitlist', 'portal', 'session']),
  checkedInAt: zIso().nullable(),
  cancelledAt: zIso().nullable(),
  cancellationReason: z.string().nullable(),
  cancelledByPatient: z.boolean(),
  noShowAt: zIso().nullable(),
  late: z.boolean(),
  /** Changes whenever the appointment changes: offline edits send it back to detect conflicts. */
  version: z.string(),
});
export type AppointmentView = z.infer<typeof zAppointment>;

export const appointmentHref = (id: string) => `/agenda/consultas/${id}`;

export function versionOf(row: AppointmentRow): string {
  const t = Math.max(row.session.updatedAt.getTime(), row.booking?.updatedAt.getTime() ?? 0);
  return new Date(t).toISOString();
}

const endOf = (s: SessionRow) => s.endsAt ?? new Date(s.startsAt.getTime() + DEFAULT_DURATION_MIN * 60_000);

/** Builds views for many appointments with a fixed number of queries (no N+1). */
export async function appointmentViews(ctx: ActionContext, rows: readonly AppointmentRow[]): Promise<AppointmentView[]> {
  if (rows.length === 0) return [];
  const patientIds = [...new Set(rows.map((r) => r.session.patientId))];
  const proIds = [...new Set(rows.map((r) => r.session.professionalId).filter((x): x is string => !!x))];
  const roomIds = [...new Set(rows.map((r) => r.booking?.roomId).filter((x): x is string => !!x))];
  const procIds = [...new Set(rows.map((r) => r.session.procedureId).filter((x): x is string => !!x))];
  const [pats, pros, rooms, procs, history] = await Promise.all([
    ctx.tx.select().from(patients).where(inArray(patients.id, patientIds)),
    proIds.length ? ctx.tx.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, proIds)) : Promise.resolve([]),
    roomIds.length ? ctx.tx.select().from(agendaRooms).where(inArray(agendaRooms.id, roomIds)) : Promise.resolve([]),
    procIds.length ? ctx.tx.select().from(procedures).where(inArray(procedures.id, procIds)) : Promise.resolve([]),
    ctx.tx
      .select({
        patientId: treatmentSessions.patientId,
        noShows: sql<number>`(count(*) filter (where ${treatmentSessions.status} = 'no_show'))::int`,
        firstAttended: sql<Date | null>`min(${treatmentSessions.startsAt}) filter (where ${treatmentSessions.status} in ('completed', 'in_progress'))`,
      })
      .from(treatmentSessions)
      .where(and(inArray(treatmentSessions.patientId, patientIds), isNull(treatmentSessions.deletedAt)))
      .groupBy(treatmentSessions.patientId),
  ]);
  const names = new Map<string, string>();
  await Promise.all(pats.map(async (p) => names.set(p.id, await patientDisplayName(ctx, p))));
  const now = ctx.services.now().getTime();
  return rows.map(({ session: s, booking: b }) => {
    const p = pats.find((x) => x.id === s.patientId)!;
    const h = history.find((x) => x.patientId === s.patientId);
    const first = h?.firstAttended ? new Date(h.firstAttended) : null;
    const room = b?.roomId ? rooms.find((x) => x.id === b.roomId) : undefined;
    const proc = s.procedureId ? procs.find((x) => x.id === s.procedureId) : undefined;
    const end = endOf(s);
    return {
      id: s.id,
      clinicId: s.clinicId,
      number: s.number,
      status: s.status,
      startsAt: iso(s.startsAt),
      endsAt: iso(end),
      durationMinutes: Math.round((end.getTime() - s.startsAt.getTime()) / 60_000),
      bufferMinutes: b?.bufferMinutes ?? 0,
      patient: { id: p.id, displayName: names.get(p.id)!, recordNumber: p.recordNumber, firstVisit: !first || first.getTime() >= s.startsAt.getTime(), noShowCount: h?.noShows ?? 0 },
      professional: s.professionalId ? { id: s.professionalId, name: pros.find((x) => x.id === s.professionalId)?.name ?? '' } : null,
      room: room ? { id: room.id, name: room.name, color: room.color } : null,
      procedure: proc ? { id: proc.id, name: proc.name, category: proc.category, color: proc.color } : null,
      procedureSummary: s.procedureSummary,
      confirmation: { status: b?.confirmationStatus ?? 'unconfirmed', at: isoOrNull(b?.confirmationAt), via: b?.confirmationVia ?? null },
      series: b?.seriesId ? { id: b.seriesId, occurrenceOn: b.occurrenceOn } : null,
      source: b?.source ?? 'session',
      checkedInAt: isoOrNull(b?.checkedInAt),
      cancelledAt: isoOrNull(b?.cancelledAt),
      cancellationReason: b?.cancellationReason ?? null,
      cancelledByPatient: b?.cancelledByPatient ?? false,
      noShowAt: isoOrNull(b?.noShowAt),
      late: s.status === 'scheduled' && !b?.checkedInAt && now > s.startsAt.getTime() + LATE_AFTER_MS,
      version: versionOf({ session: s, booking: b }),
    };
  });
}

export async function appointmentView(ctx: ActionContext, row: AppointmentRow): Promise<AppointmentView> {
  return (await appointmentViews(ctx, [row]))[0]!;
}

/** Loads an appointment of this organization (session + booking), optionally locked. */
export async function loadAppointment(ctx: ActionContext, sessionId: string, lock = false): Promise<AppointmentRow> {
  const q = ctx.tx
    .select()
    .from(treatmentSessions)
    .where(and(eq(treatmentSessions.id, sessionId), eq(treatmentSessions.organizationId, orgOf(ctx)), isNull(treatmentSessions.deletedAt)));
  const [session] = lock ? await q.for('update') : await q;
  if (!session) throw new AppError('not_found', { details: { resource: 'appointment' } });
  const bq = ctx.tx.select().from(agendaBookings).where(eq(agendaBookings.sessionId, session.id));
  const [booking] = lock ? await bq.for('update') : await bq;
  return { session, booking: booking ?? null };
}

/** The booking of a session, created with defaults for sessions opened outside the agenda. */
export async function ensureBooking(ctx: Pick<ActionContext, 'tx'>, row: AppointmentRow): Promise<BookingRow> {
  if (row.booking) return row.booking;
  const s = row.session;
  const [b] = await ctx.tx
    .insert(agendaBookings)
    .values({ id: newId(), organizationId: s.organizationId, clinicId: s.clinicId, sessionId: s.id, startsAt: s.startsAt, endsAt: endOf(s), blocking: s.status === 'scheduled' || s.status === 'in_progress', source: 'agenda' })
    .returning();
  return b!;
}

export async function reloadAppointment(ctx: ActionContext, sessionId: string): Promise<AppointmentRow> {
  return loadAppointment(ctx, sessionId);
}

export async function decryptNotes(ctx: ActionContext, b: BookingRow | null): Promise<string | null> {
  return b?.notesCiphertext ? openText(ctx.services.crypto, 'agenda_bookings', 'notes', b.id, b.notesCiphertext) : null;
}

/** Realtime: the unit's agenda channel and the professional's own channel (own-scope agendas). */
export function publishAppointment(ctx: Pick<ActionContext, 'tenant' | 'afterCommit' | 'services'>, clinicId: string, sessionId: string, professionalIds: readonly (string | null)[], kind: string, orgId: string = orgOf(ctx)): void {
  const event = { type: 'appointment.changed', data: { appointmentId: sessionId, kind } };
  ctx.afterCommit(async () => {
    await ctx.services.realtime.publish(clinicChannel(orgId, clinicId, 'agenda'), event);
    for (const id of new Set(professionalIds.filter((x): x is string => !!x))) await ctx.services.realtime.publish(userChannel(id), event);
  });
}

/** Keeps the patient's "próxima visita" right after moves and cancellations. */
export async function refreshNextVisit(ctx: Pick<ActionContext, 'tx'>, patientId: string): Promise<void> {
  await ctx.tx.execute(sql`
    update patients set next_visit_at = (
      select min(s.starts_at) from treatment_sessions s
      where s.patient_id = ${patientId} and s.status = 'scheduled' and s.deleted_at is null and s.starts_at > now()
    ) where id = ${patientId}`);
}

/** People of a unit who hold `key` there (for notices that must reach a named human). */
export async function clinicPeopleWith(ctx: Pick<ActionContext, 'tx' | 'services'>, orgId: string, clinicId: string, key: string): Promise<string[]> {
  const rows = await ctx.tx.execute<{ user_id: string }>(sql`
    select distinct m.user_id from memberships m
    where m.organization_id = ${orgId} and m.deleted_at is null and m.status = 'active'
      and (exists (select 1 from membership_clinics mc where mc.membership_id = m.id and mc.clinic_id = ${clinicId} and mc.deleted_at is null)
           or not exists (select 1 from membership_clinics mc where mc.membership_id = m.id and mc.deleted_at is null))
    limit 500`);
  const out: string[] = [];
  for (const r of rows.rows) {
    const perms = await ctx.services.permissions.forUser(r.user_id);
    if (perms.can(key, { kind: 'clinic', orgId, clinicId })) out.push(r.user_id);
  }
  return out;
}

// ── Resources ─────────────────────────────────────────────────────────────────────────

/** The active agenda profile of a professional in a unit, or a validation error. */
export async function attendingProfessional(ctx: ActionContext, clinicId: string, userId: string) {
  const [p] = await ctx.tx
    .select()
    .from(agendaProfessionals)
    .where(and(eq(agendaProfessionals.clinicId, clinicId), eq(agendaProfessionals.userId, userId), isNull(agendaProfessionals.deletedAt), eq(agendaProfessionals.active, true)));
  if (!p) throw new AppError('validation_failed', { details: { fields: { professionalId: 'validation.agenda_professional' } } });
  return p;
}

export async function activeRoom(ctx: ActionContext, clinicId: string, roomId: string) {
  const [r] = await ctx.tx.select().from(agendaRooms).where(and(eq(agendaRooms.id, roomId), eq(agendaRooms.clinicId, clinicId), isNull(agendaRooms.deletedAt), eq(agendaRooms.active, true)));
  if (!r) throw new AppError('validation_failed', { details: { fields: { roomId: 'validation.agenda_room' } } });
  return r;
}

export async function activeProcedure(ctx: ActionContext, procedureId: string) {
  const [p] = await ctx.tx.select().from(procedures).where(and(eq(procedures.id, procedureId), eq(procedures.organizationId, orgOf(ctx)), isNull(procedures.deletedAt), eq(procedures.active, true)));
  if (!p) throw new AppError('validation_failed', { details: { fields: { procedureId: 'validation.agenda_procedure' } } });
  return p;
}

export { clinicTimeZone };
