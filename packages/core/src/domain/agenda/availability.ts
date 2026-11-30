import { and, eq, gt, inArray, isNull, lt, notInArray, sql } from 'drizzle-orm';
import { agendaAvailabilityExceptions, agendaBookings, agendaWorkingHours, treatmentSessions } from '@af/db';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { iso } from '../shared';
import { localParts, parseTime, zonedToUtc } from './time';

/**
 * Conflict detection for bookings and moves (always server-side). Hard conflicts: the
 * professional, the room or the patient already has a blocking appointment in the range
 * (buffers included for the professional and the room), or the professional blocked that time.
 * `outside_hours` is reported when the professional has working hours and the range is outside
 * them (and not opened as extra hours); the person may book anyway by saying so explicitly.
 */
export type ConflictKind = 'professional' | 'room' | 'patient' | 'unavailable' | 'outside_hours';

export interface Conflict {
  readonly kind: ConflictKind;
  readonly appointmentId: string | null;
  readonly exceptionId: string | null;
  readonly startsAt: string;
  readonly endsAt: string;
}

export interface SlotRequest {
  readonly clinicId: string;
  readonly timeZone: string;
  readonly professionalUserId: string;
  /** The professional's agenda profile in this unit (working hours, exceptions). */
  readonly professionalProfileId: string | null;
  readonly patientId: string | null;
  readonly roomId: string | null;
  readonly start: Date;
  /** End of the appointment itself (the buffer comes after it). */
  readonly end: Date;
  readonly bufferMinutes: number;
  readonly excludeSessionIds: readonly string[];
}

/** No appointment is longer than 12 h plus a 4 h buffer: the window for index range scans. */
const LOOKBACK_MS = 17 * 3_600_000;
const DEFAULT_LENGTH = sql`interval '30 minutes'`;
const BLOCKING = ['scheduled', 'in_progress'] as const;

/** Serialises bookings that touch the same professional, room or patient (sorted: no deadlocks). */
export async function lockAgenda(ctx: Pick<ActionContext, 'tx'>, keys: readonly (string | null | undefined)[]): Promise<void> {
  for (const key of [...new Set(keys.filter((k): k is string => !!k))].sort()) {
    await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`agenda:${key}`}))`);
  }
}

export const lockKeys = (r: { professionalUserId: string | null; roomId: string | null; patientId: string | null }) => [
  r.professionalUserId ? `pro:${r.professionalUserId}` : null,
  r.roomId ? `room:${r.roomId}` : null,
  r.patientId ? `patient:${r.patientId}` : null,
];

export async function findConflicts(ctx: Pick<ActionContext, 'tx'>, r: SlotRequest, opts: { allowOutsideHours: boolean }): Promise<Conflict[]> {
  const blockEnd = new Date(r.end.getTime() + r.bufferMinutes * 60_000);
  const from = new Date(r.start.getTime() - LOOKBACK_MS);
  const sEnd = sql`coalesce(${treatmentSessions.endsAt}, ${treatmentSessions.startsAt} + ${DEFAULT_LENGTH})`;
  const notSelf = r.excludeSessionIds.length ? notInArray(treatmentSessions.id, [...r.excludeSessionIds]) : undefined;
  const sessionBase = and(isNull(treatmentSessions.deletedAt), inArray(treatmentSessions.status, [...BLOCKING]), gt(treatmentSessions.startsAt, from), notSelf);
  const [pros, pats, rooms, exceptions] = await Promise.all([
    ctx.tx
      .select({ id: treatmentSessions.id, startsAt: treatmentSessions.startsAt, endsAt: sql<Date>`${sEnd}` })
      .from(treatmentSessions)
      .leftJoin(agendaBookings, eq(agendaBookings.sessionId, treatmentSessions.id))
      .where(
        and(
          eq(treatmentSessions.professionalId, r.professionalUserId),
          sessionBase,
          lt(treatmentSessions.startsAt, blockEnd),
          sql`${sEnd} + make_interval(mins => coalesce(${agendaBookings.bufferMinutes}, 0)) > ${r.start}`,
        ),
      ),
    r.patientId
      ? ctx.tx
          .select({ id: treatmentSessions.id, startsAt: treatmentSessions.startsAt, endsAt: sql<Date>`${sEnd}` })
          .from(treatmentSessions)
          .where(and(eq(treatmentSessions.patientId, r.patientId), sessionBase, lt(treatmentSessions.startsAt, r.end), sql`${sEnd} > ${r.start}`))
      : Promise.resolve([]),
    r.roomId
      ? ctx.tx
          .select({ id: agendaBookings.sessionId, startsAt: agendaBookings.startsAt, endsAt: agendaBookings.endsAt })
          .from(agendaBookings)
          .where(
            and(
              eq(agendaBookings.roomId, r.roomId),
              eq(agendaBookings.blocking, true),
              isNull(agendaBookings.deletedAt),
              gt(agendaBookings.startsAt, from),
              lt(agendaBookings.startsAt, blockEnd),
              gt(agendaBookings.endsAt, r.start),
              r.excludeSessionIds.length ? notInArray(agendaBookings.sessionId, [...r.excludeSessionIds]) : undefined,
            ),
          )
      : Promise.resolve([]),
    r.professionalProfileId
      ? ctx.tx
          .select()
          .from(agendaAvailabilityExceptions)
          .where(
            and(
              eq(agendaAvailabilityExceptions.professionalId, r.professionalProfileId),
              isNull(agendaAvailabilityExceptions.deletedAt),
              lt(agendaAvailabilityExceptions.startsAt, blockEnd),
              gt(agendaAvailabilityExceptions.endsAt, r.start),
            ),
          )
      : Promise.resolve([]),
  ]);
  const toIso = (d: Date | string) => (d instanceof Date ? iso(d) : new Date(d).toISOString());
  const out: Conflict[] = [
    ...pros.map((s) => ({ kind: 'professional' as const, appointmentId: s.id, exceptionId: null, startsAt: toIso(s.startsAt), endsAt: toIso(s.endsAt) })),
    ...rooms.map((s) => ({ kind: 'room' as const, appointmentId: s.id, exceptionId: null, startsAt: toIso(s.startsAt), endsAt: toIso(s.endsAt) })),
    ...pats.map((s) => ({ kind: 'patient' as const, appointmentId: s.id, exceptionId: null, startsAt: toIso(s.startsAt), endsAt: toIso(s.endsAt) })),
    ...exceptions.filter((e) => e.kind === 'unavailable').map((e) => ({ kind: 'unavailable' as const, appointmentId: null, exceptionId: e.id, startsAt: iso(e.startsAt), endsAt: iso(e.endsAt) })),
  ];
  if (!opts.allowOutsideHours && r.professionalProfileId) {
    const extra = exceptions.filter((e) => e.kind === 'available');
    if (!(await withinHours(ctx, r.professionalProfileId, r.timeZone, r.start, r.end, extra))) {
      out.push({ kind: 'outside_hours', appointmentId: null, exceptionId: null, startsAt: iso(r.start), endsAt: iso(r.end) });
    }
  }
  return out;
}

/** Throws schedule_conflict with every conflict found (details for the person to decide). */
export async function assertNoConflicts(ctx: Pick<ActionContext, 'tx'>, r: SlotRequest, opts: { allowOutsideHours: boolean }): Promise<void> {
  const conflicts = await findConflicts(ctx, r, opts);
  if (conflicts.length) throw new AppError('schedule_conflict', { details: { conflicts } });
}

interface Interval {
  readonly weekday: number;
  readonly start: number;
  readonly end: number;
}

async function workingIntervals(ctx: Pick<ActionContext, 'tx'>, profileId: string): Promise<Interval[]> {
  const rows = await ctx.tx
    .select({ weekday: agendaWorkingHours.weekday, start: agendaWorkingHours.startTime, end: agendaWorkingHours.endTime })
    .from(agendaWorkingHours)
    .where(and(eq(agendaWorkingHours.professionalId, profileId), isNull(agendaWorkingHours.deletedAt)));
  return rows.map((r) => ({ weekday: r.weekday, start: parseTime(r.start), end: parseTime(r.end) }));
}

/**
 * Inside the weekly hours (local time) or inside extra hours the professional opened. A
 * professional without configured hours is bookable at any time.
 */
async function withinHours(ctx: Pick<ActionContext, 'tx'>, profileId: string, timeZone: string, start: Date, end: Date, extra: readonly { startsAt: Date; endsAt: Date }[]): Promise<boolean> {
  if (extra.some((e) => e.startsAt <= start && e.endsAt >= end)) return true;
  const intervals = await workingIntervals(ctx, profileId);
  if (intervals.length === 0) return true;
  const a = localParts(start, timeZone);
  const b = localParts(end, timeZone);
  // An appointment ending exactly at local midnight ends at minute 1440 of its start day.
  const endMinutes = b.date === a.date ? b.minutes : b.minutes === 0 && end.getTime() - start.getTime() <= 86_400_000 ? 1440 : -1;
  if (endMinutes < 0) return false;
  return intervals.some((i) => i.weekday === a.weekday && i.start <= a.minutes && i.end >= endMinutes);
}

export interface FreeSlot {
  readonly startsAt: string;
  readonly endsAt: string;
}

/**
 * Free slots of one professional on local dates: inside working hours (or extra hours), outside
 * time off and existing appointments (buffers included), optionally with a free room.
 */
export async function freeSlots(
  ctx: Pick<ActionContext, 'tx'>,
  q: { profileId: string; professionalUserId: string; timeZone: string; dates: readonly string[]; durationMinutes: number; bufferMinutes: number; slotMinutes: number; roomId: string | null; notBefore: Date; limit: number },
  dayRange: (date: string) => [Date, Date],
): Promise<FreeSlot[]> {
  if (q.dates.length === 0) return [];
  const [rangeStart] = dayRange(q.dates[0]!);
  const [, rangeEnd] = dayRange(q.dates[q.dates.length - 1]!);
  const sEnd = sql`coalesce(${treatmentSessions.endsAt}, ${treatmentSessions.startsAt} + ${DEFAULT_LENGTH})`;
  const [intervals, busy, exceptions, roomBusy] = await Promise.all([
    workingIntervals(ctx, q.profileId),
    ctx.tx
      .select({ startsAt: treatmentSessions.startsAt, endsAt: sql<Date>`${sEnd} + make_interval(mins => coalesce(${agendaBookings.bufferMinutes}, 0))` })
      .from(treatmentSessions)
      .leftJoin(agendaBookings, eq(agendaBookings.sessionId, treatmentSessions.id))
      .where(
        and(
          eq(treatmentSessions.professionalId, q.professionalUserId),
          isNull(treatmentSessions.deletedAt),
          inArray(treatmentSessions.status, [...BLOCKING]),
          gt(treatmentSessions.startsAt, new Date(rangeStart.getTime() - LOOKBACK_MS)),
          lt(treatmentSessions.startsAt, rangeEnd),
        ),
      ),
    ctx.tx
      .select()
      .from(agendaAvailabilityExceptions)
      .where(and(eq(agendaAvailabilityExceptions.professionalId, q.profileId), isNull(agendaAvailabilityExceptions.deletedAt), lt(agendaAvailabilityExceptions.startsAt, rangeEnd), gt(agendaAvailabilityExceptions.endsAt, rangeStart))),
    q.roomId
      ? ctx.tx
          .select({ startsAt: agendaBookings.startsAt, endsAt: agendaBookings.endsAt })
          .from(agendaBookings)
          .where(and(eq(agendaBookings.roomId, q.roomId), eq(agendaBookings.blocking, true), isNull(agendaBookings.deletedAt), gt(agendaBookings.startsAt, new Date(rangeStart.getTime() - LOOKBACK_MS)), lt(agendaBookings.startsAt, rangeEnd)))
      : Promise.resolve([]),
  ]);
  const ms = (d: Date | string) => new Date(d).getTime();
  const blocked = [...busy, ...roomBusy, ...exceptions.filter((e) => e.kind === 'unavailable')].map((b) => [ms(b.startsAt), ms(b.endsAt)] as const);
  const extra = exceptions.filter((e) => e.kind === 'available').map((e) => [ms(e.startsAt), ms(e.endsAt)] as const);
  const step = q.slotMinutes * 60_000;
  const length = q.durationMinutes * 60_000;
  const total = (q.durationMinutes + q.bufferMinutes) * 60_000;
  const out: FreeSlot[] = [];
  const seen = new Set<number>();
  const consider = (t: number, windowEnd: number) => {
    if (t < q.notBefore.getTime() || t + length > windowEnd || seen.has(t)) return;
    if (blocked.some(([s, e]) => s < t + total && e > t)) return;
    seen.add(t);
    out.push({ startsAt: new Date(t).toISOString(), endsAt: new Date(t + length).toISOString() });
  };
  for (const date of q.dates) {
    const [dayStart, dayEnd] = dayRange(date);
    const windows: [number, number][] = [];
    const weekday = localParts(new Date(dayStart.getTime() + 12 * 3_600_000), q.timeZone).weekday;
    for (const i of intervals.filter((x) => x.weekday === weekday)) {
      // Local minutes → instants through the zone (DST days have 23 or 25 hours).
      windows.push([localInstant(date, i.start, q.timeZone, dayRange), localInstant(date, i.end, q.timeZone, dayRange)]);
    }
    for (const [s, e] of extra) if (s < dayEnd.getTime() && e > dayStart.getTime()) windows.push([Math.max(s, dayStart.getTime()), Math.min(e, dayEnd.getTime())]);
    for (const [ws, we] of windows.sort((a, b) => a[0] - b[0])) {
      for (let t = ws; t + length <= we; t += step) {
        consider(t, we);
        if (out.length >= q.limit) return out.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
      }
    }
  }
  return out.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

function localInstant(date: string, minutes: number, timeZone: string, dayRange: (date: string) => [Date, Date]): number {
  if (minutes >= 1440) return dayRange(date)[1].getTime();
  const hh = String(Math.floor(minutes / 60)).padStart(2, '0');
  const mm = String(minutes % 60).padStart(2, '0');
  return zonedToUtc(date, `${hh}:${mm}`, timeZone).getTime();
}
