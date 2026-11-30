import { eq } from 'drizzle-orm';
import { agendaBookings, newId, treatmentSessions, type BookingSource } from '@af/db';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { iso } from '../shared';
import { sealText } from '../clinical/crypto';
import { loadPatient } from '../clinical/shared';
import { createSessionRow } from '../clinical/sessions';
import { assertNoConflicts, findConflicts, lockAgenda, lockKeys, type Conflict } from './availability';
import { activeProcedure, activeRoom, attendingProfessional, clinicTimeZone, DEFAULT_DURATION_MIN, ensureBooking, loadAppointment, publishAppointment, refreshNextVisit, versionOf, type AppointmentRow } from './model';

/**
 * The booking core shared by the agenda actions, recurring series and the waitlist: resolve the
 * professional/room/procedure, lock the resources, check conflicts, then write the session and
 * its booking in the caller's transaction (audited, published in realtime after commit).
 */
export interface NewAppointment {
  readonly clinicId: string;
  readonly patientId: string;
  readonly professionalUserId: string;
  readonly procedureId: string | null;
  readonly roomId: string | null;
  readonly start: Date;
  readonly durationMinutes: number | null;
  readonly notes: string | null;
  readonly allowOutsideHours: boolean;
  readonly source: BookingSource;
  readonly seriesId?: string | null;
  readonly occurrenceOn?: string | null;
  readonly waitlistEntryId?: string | null;
  /** Series: conflicts were already checked for every occurrence under the same locks. */
  readonly checked?: boolean;
}

export interface ResolvedSlot {
  readonly profileId: string;
  readonly roomId: string | null;
  readonly procedure: { id: string; name: string } | null;
  readonly durationMinutes: number;
  readonly bufferMinutes: number;
  readonly timeZone: string;
}

/** Resolves what a booking needs; explicit duration wins over the procedure's. */
export async function resolveSlot(
  ctx: ActionContext,
  v: { clinicId: string; professionalUserId: string; procedureId: string | null; roomId: string | null; durationMinutes: number | null; keepRoom?: boolean },
): Promise<ResolvedSlot> {
  const [profile, procedure, timeZone] = await Promise.all([
    attendingProfessional(ctx, v.clinicId, v.professionalUserId),
    v.procedureId ? activeProcedure(ctx, v.procedureId) : Promise.resolve(null),
    clinicTimeZone(ctx.tx, v.clinicId),
  ]);
  // New bookings fall back to the professional's default room; moves keep (or clear) the room as asked.
  const roomId = v.keepRoom === undefined ? (v.roomId ?? profile.defaultRoomId ?? null) : v.roomId;
  if (roomId && !v.keepRoom) await activeRoom(ctx, v.clinicId, roomId);
  const durationMinutes = v.durationMinutes ?? procedure?.durationMinutes ?? DEFAULT_DURATION_MIN;
  return { profileId: profile.id, roomId, procedure: procedure ? { id: procedure.id, name: procedure.name } : null, durationMinutes, bufferMinutes: procedure?.bufferMinutes ?? 0, timeZone };
}

function assertNotPast(ctx: ActionContext, end: Date): void {
  if (end.getTime() <= ctx.services.now().getTime()) throw new AppError('validation_failed', { details: { fields: { startsAt: 'validation.agenda_past' } } });
}

export async function createAppointment(ctx: ActionContext, v: NewAppointment): Promise<AppointmentRow> {
  const patient = await loadPatient(ctx, v.patientId);
  const slot = await resolveSlot(ctx, v);
  const end = new Date(v.start.getTime() + slot.durationMinutes * 60_000);
  assertNotPast(ctx, end);
  if (!v.checked) {
    await lockAgenda(ctx, lockKeys({ professionalUserId: v.professionalUserId, roomId: slot.roomId, patientId: patient.id }));
    await assertNoConflicts(
      ctx,
      { clinicId: v.clinicId, timeZone: slot.timeZone, professionalUserId: v.professionalUserId, professionalProfileId: slot.profileId, patientId: patient.id, roomId: slot.roomId, start: v.start, end, bufferMinutes: slot.bufferMinutes, excludeSessionIds: [] },
      { allowOutsideHours: v.allowOutsideHours },
    );
  }
  const session = await createSessionRow(ctx, { clinicId: v.clinicId, patientId: patient.id, professionalId: v.professionalUserId, procedureId: slot.procedure?.id ?? null, appointmentId: null, startsAt: v.start, endsAt: end, summary: slot.procedure?.name ?? null });
  const bookingId = newId();
  const [booking] = await ctx.tx
    .insert(agendaBookings)
    .values({
      id: bookingId,
      organizationId: session.organizationId,
      clinicId: v.clinicId,
      sessionId: session.id,
      roomId: slot.roomId,
      seriesId: v.seriesId ?? null,
      occurrenceOn: v.occurrenceOn ?? null,
      bufferMinutes: slot.bufferMinutes,
      source: v.source,
      waitlistEntryId: v.waitlistEntryId ?? null,
      notesCiphertext: v.notes ? sealText(ctx.services.crypto, 'agenda_bookings', 'notes', bookingId, v.notes) : null,
      startsAt: v.start,
      endsAt: new Date(end.getTime() + slot.bufferMinutes * 60_000),
      blocking: true,
    })
    .returning();
  await ctx.audit({
    action: 'agenda.appointments.book',
    targetType: 'appointment',
    targetId: session.id,
    clinicId: v.clinicId,
    after: { patientId: patient.id, professionalId: v.professionalUserId, roomId: slot.roomId, procedureId: slot.procedure?.id ?? null, startsAt: iso(v.start), endsAt: iso(end), source: v.source, seriesId: v.seriesId ?? null, outsideHoursAllowed: v.allowOutsideHours },
  });
  publishAppointment(ctx, v.clinicId, session.id, [v.professionalUserId], 'booked');
  return { session, booking: booking! };
}

export interface Move {
  readonly start: Date;
  readonly durationMinutes?: number | null;
  readonly professionalUserId?: string;
  /** undefined keeps the room; null frees it. */
  readonly roomId?: string | null;
}

export function assertVersion(row: AppointmentRow, expectedVersion: string | null | undefined): void {
  if (expectedVersion && expectedVersion !== versionOf(row)) {
    throw new AppError('conflict', { details: { reason: 'appointment_changed', currentVersion: versionOf(row) } });
  }
}

/** The new range of a move, before conflicts are checked (series check every occurrence first). */
export async function planMove(ctx: ActionContext, row: AppointmentRow, m: Move) {
  const s = row.session;
  const professionalUserId = m.professionalUserId ?? s.professionalId;
  if (!professionalUserId) throw new AppError('validation_failed', { details: { fields: { professionalId: 'validation.agenda_professional' } } });
  const currentDuration = Math.round(((s.endsAt ?? new Date(s.startsAt.getTime() + DEFAULT_DURATION_MIN * 60_000)).getTime() - s.startsAt.getTime()) / 60_000);
  const keepRoom = m.roomId === undefined;
  const roomId = keepRoom ? (row.booking?.roomId ?? null) : (m.roomId ?? null);
  const slot = await resolveSlot(ctx, { clinicId: s.clinicId, professionalUserId, procedureId: null, roomId, durationMinutes: m.durationMinutes ?? currentDuration, keepRoom });
  const bufferMinutes = row.booking?.bufferMinutes ?? 0;
  const end = new Date(m.start.getTime() + slot.durationMinutes * 60_000);
  return {
    professionalUserId,
    roomId: slot.roomId,
    profileId: slot.profileId,
    timeZone: slot.timeZone,
    start: m.start,
    end,
    bufferMinutes,
  };
}
export type PlannedMove = Awaited<ReturnType<typeof planMove>>;

export async function moveConflicts(ctx: ActionContext, row: AppointmentRow, p: PlannedMove, allowOutsideHours: boolean, extraExclude: readonly string[] = []): Promise<Conflict[]> {
  return findConflicts(
    ctx,
    { clinicId: row.session.clinicId, timeZone: p.timeZone, professionalUserId: p.professionalUserId, professionalProfileId: p.profileId, patientId: row.session.patientId, roomId: p.roomId, start: p.start, end: p.end, bufferMinutes: p.bufferMinutes, excludeSessionIds: [row.session.id, ...extraExclude] },
    { allowOutsideHours },
  );
}

/** Writes a planned move (conflicts already checked under the locks). */
export async function applyMove(ctx: ActionContext, row: AppointmentRow, p: PlannedMove, kind: 'rescheduled' | 'restored' = 'rescheduled'): Promise<AppointmentRow> {
  const s = row.session;
  const booking = await ensureBooking(ctx, row);
  const timeChanged = s.startsAt.getTime() !== p.start.getTime() || (s.endsAt?.getTime() ?? 0) !== p.end.getTime() || s.professionalId !== p.professionalUserId;
  await ctx.tx.update(treatmentSessions).set({ startsAt: p.start, endsAt: p.end, professionalId: p.professionalUserId }).where(eq(treatmentSessions.id, s.id));
  await ctx.tx
    .update(agendaBookings)
    .set({
      roomId: p.roomId,
      // A patient confirmed the old time: a new time needs a new confirmation.
      ...(timeChanged && booking.confirmationStatus !== 'unconfirmed' ? { confirmationStatus: 'unconfirmed' as const, confirmationAt: null, confirmationVia: null } : {}),
    })
    .where(eq(agendaBookings.id, booking.id));
  await refreshNextVisit(ctx, s.patientId);
  const after = await loadAppointment(ctx, s.id);
  await ctx.audit({
    action: kind === 'restored' ? 'agenda.appointments.restore' : 'agenda.appointments.reschedule',
    targetType: 'appointment',
    targetId: s.id,
    clinicId: s.clinicId,
    before: { startsAt: iso(s.startsAt), endsAt: s.endsAt ? iso(s.endsAt) : null, professionalId: s.professionalId, roomId: row.booking?.roomId ?? null, status: s.status },
    after: { startsAt: iso(p.start), endsAt: iso(p.end), professionalId: p.professionalUserId, roomId: p.roomId, status: after.session.status },
  });
  publishAppointment(ctx, s.clinicId, s.id, [s.professionalId, p.professionalUserId], kind);
  return after;
}

/** Moves one appointment: plan, lock, check, write. */
export async function moveAppointment(ctx: ActionContext, row: AppointmentRow, m: Move, allowOutsideHours: boolean): Promise<AppointmentRow> {
  const plan = await planMove(ctx, row, m);
  assertNotPast(ctx, plan.end);
  await lockAgenda(ctx, lockKeys({ professionalUserId: plan.professionalUserId, roomId: plan.roomId, patientId: row.session.patientId }));
  const conflicts = await moveConflicts(ctx, row, plan, allowOutsideHours);
  if (conflicts.length) throw new AppError('schedule_conflict', { details: { conflicts } });
  const before = { start: row.session.startsAt, end: row.session.endsAt, professionalId: row.session.professionalId };
  const after = await applyMove(ctx, row, plan);
  await slotFreed(ctx, { clinicId: row.session.clinicId, professionalId: before.professionalId, start: before.start, end: before.end ?? new Date(before.start.getTime() + DEFAULT_DURATION_MIN * 60_000), sessionId: row.session.id });
  return after;
}

/** Cancels one scheduled appointment (soft: restorable, with the reason). */
export async function cancelAppointmentRow(ctx: ActionContext, row: AppointmentRow, v: { reason: string; byPatient: boolean }): Promise<AppointmentRow> {
  const s = row.session;
  if (s.status !== 'scheduled') throw new AppError('invalid_state', { details: { status: s.status } });
  const booking = await ensureBooking(ctx, row);
  const now = ctx.services.now();
  await ctx.tx.update(treatmentSessions).set({ status: 'cancelled' }).where(eq(treatmentSessions.id, s.id));
  await ctx.tx.update(agendaBookings).set({ cancelledAt: now, cancelledBy: ctx.actor?.userId ?? null, cancellationReason: v.reason, cancelledByPatient: v.byPatient }).where(eq(agendaBookings.id, booking.id));
  await refreshNextVisit(ctx, s.patientId);
  await ctx.audit({ action: 'agenda.appointments.cancel', targetType: 'appointment', targetId: s.id, clinicId: s.clinicId, reason: v.reason, before: { status: s.status }, after: { status: 'cancelled', byPatient: v.byPatient } });
  publishAppointment(ctx, s.clinicId, s.id, [s.professionalId], 'cancelled');
  await slotFreed(ctx, { clinicId: s.clinicId, professionalId: s.professionalId, start: s.startsAt, end: s.endsAt ?? new Date(s.startsAt.getTime() + DEFAULT_DURATION_MIN * 60_000), sessionId: s.id });
  return loadAppointment(ctx, s.id);
}

// ── Freed slots (the waitlist registers its matcher) ───────────────────────────────────
export interface FreedSlot {
  readonly clinicId: string;
  readonly professionalId: string | null;
  readonly start: Date;
  readonly end: Date;
  readonly sessionId: string;
}
type FreedHandler = (ctx: ActionContext, slot: FreedSlot) => Promise<void>;
const freedHandlers: FreedHandler[] = [];

export function onSlotFreed(fn: FreedHandler): void {
  freedHandlers.push(fn);
}

async function slotFreed(ctx: ActionContext, slot: FreedSlot): Promise<void> {
  if (slot.end.getTime() <= ctx.services.now().getTime()) return;
  for (const fn of freedHandlers) await fn(ctx, slot);
}
