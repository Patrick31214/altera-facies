import { and, asc, desc, eq, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { agendaWaitlistEntries, encodeCursor, newId, patients, procedures, treatmentSessions, users } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { defineProposalEffects } from '../../ai/effects';
import { AppError } from '../../errors';
import { notify } from '../../platform/notifications';
import { clinicChannel } from '../../platform/realtime';
import { iso, pageLimit, readCursor, S, zId, zIso, zPageInput, zReason } from '../shared';
import { openText, sealText } from '../clinical/crypto';
import { patientDisplayName } from '../clinical/patients';
import { clinicOf, loadPatient, orgOf, unitScope } from '../clinical/shared';
import { requireOnAppointment } from './access';
import { createAppointment, onSlotFreed, type FreedSlot } from './booking';
import { WAITLIST_MATCH_CATEGORY } from './messages';
import { appointmentView, clinicPeopleWith, clinicTimeZone, loadAppointment, zAppointment } from './model';
import { AGENDA_PERMISSIONS as P } from './permissions';
import { isRealDate, localParts, parseTime, zDateRe, zTimeRe } from './time';

/**
 * The waitlist: patients waiting for a slot, with preferences (procedure, professional,
 * weekdays, a local time window, a date range, priority). When a slot frees up (cancellation or
 * move), the matching entries are proposed to the people who manage the waitlist; a person
 * books the slot (law 8: nothing is booked by itself).
 */
const TAGS = ['agenda'];
const zDate = () => z.string().regex(zDateRe).refine(isRealDate, 'validation.agenda_date');

export const zWaitlistEntry = z.object({
  id: zId(),
  clinicId: zId(),
  patient: z.object({ id: zId(), displayName: z.string() }),
  procedure: z.object({ id: zId(), name: z.string() }).nullable(),
  professional: z.object({ id: zId(), name: z.string() }).nullable(),
  durationMinutes: z.number().int(),
  weekdays: z.array(z.number().int()),
  windowStart: z.string().nullable(),
  windowEnd: z.string().nullable(),
  earliestOn: z.string().nullable(),
  latestOn: z.string().nullable(),
  priority: z.number().int(),
  notes: z.string().nullable(),
  status: z.enum(['waiting', 'booked']),
  bookedAppointmentId: zId().nullable(),
  createdAt: zIso(),
  removed: z.boolean(),
});

type EntryRow = typeof agendaWaitlistEntries.$inferSelect;

async function entryViews(ctx: ActionContext, rows: EntryRow[]) {
  if (rows.length === 0) return [];
  const patientIds = [...new Set(rows.map((r) => r.patientId))];
  const procIds = [...new Set(rows.map((r) => r.procedureId).filter((x): x is string => !!x))];
  const proIds = [...new Set(rows.map((r) => r.professionalId).filter((x): x is string => !!x))];
  const [pats, procs, pros] = await Promise.all([
    ctx.tx.select().from(patients).where(inArray(patients.id, patientIds)),
    procIds.length ? ctx.tx.select({ id: procedures.id, name: procedures.name }).from(procedures).where(inArray(procedures.id, procIds)) : Promise.resolve([]),
    proIds.length ? ctx.tx.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, proIds)) : Promise.resolve([]),
  ]);
  const names = new Map<string, string>();
  await Promise.all(pats.map(async (p) => names.set(p.id, await patientDisplayName(ctx, p))));
  return Promise.all(
    rows.map(async (r) => ({
      id: r.id,
      clinicId: r.clinicId,
      patient: { id: r.patientId, displayName: names.get(r.patientId) ?? '' },
      procedure: r.procedureId ? (procs.find((p) => p.id === r.procedureId) ?? null) : null,
      professional: r.professionalId ? (pros.find((p) => p.id === r.professionalId) ?? null) : null,
      durationMinutes: r.durationMinutes,
      weekdays: r.weekdays,
      windowStart: r.windowStart?.slice(0, 5) ?? null,
      windowEnd: r.windowEnd?.slice(0, 5) ?? null,
      earliestOn: r.earliestOn,
      latestOn: r.latestOn,
      priority: r.priority,
      notes: r.notesCiphertext ? await openText(ctx.services.crypto, 'agenda_waitlist_entries', 'notes', r.id, r.notesCiphertext) : null,
      status: r.status,
      bookedAppointmentId: r.bookedSessionId,
      createdAt: iso(r.createdAt),
      removed: r.deletedAt !== null,
    })),
  );
}

async function loadEntry(ctx: ActionContext, entryId: string): Promise<EntryRow> {
  const [e] = await ctx.tx.select().from(agendaWaitlistEntries).where(and(eq(agendaWaitlistEntries.id, entryId), eq(agendaWaitlistEntries.clinicId, clinicOf(ctx)))).for('update');
  if (!e) throw new AppError('not_found', { details: { resource: 'waitlist_entry' } });
  return e;
}

export const listWaitlist = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'agenda.waitlist.list',
  method: 'GET',
  path: '/agenda/clinics/{clinicId}/waitlist',
  summary: S('Lista de espera', 'Waitlist', 'Lista de espera'),
  tags: TAGS,
  permission: P.WAITLIST_READ,
  scope: unitScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ clinicId: zId(), status: z.enum(['waiting', 'booked', 'removed']).default('waiting'), ...zPageInput }),
  output: z.object({ items: z.array(zWaitlistEntry), nextCursor: z.string().nullable() }),
  handler: async (ctx, input) => {
    if (input.clinicId !== clinicOf(ctx)) throw new AppError('tenant_invalid', { details: { path: 'clinicId' } });
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 3);
    const rows = await ctx.tx
      .select()
      .from(agendaWaitlistEntries)
      .where(
        and(
          eq(agendaWaitlistEntries.clinicId, input.clinicId),
          input.status === 'removed' ? sql`${agendaWaitlistEntries.deletedAt} is not null` : and(isNull(agendaWaitlistEntries.deletedAt), eq(agendaWaitlistEntries.status, input.status)),
          cursor
            ? sql`(-${agendaWaitlistEntries.priority}, ${agendaWaitlistEntries.createdAt}, ${agendaWaitlistEntries.id}) > (${-Number(cursor[0])}, ${cursor[1]}::timestamptz, ${cursor[2]}::uuid)`
            : undefined,
        ),
      )
      .orderBy(desc(agendaWaitlistEntries.priority), asc(agendaWaitlistEntries.createdAt), asc(agendaWaitlistEntries.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return { items: await entryViews(ctx, page), nextCursor: rows.length > limit && last ? encodeCursor([last.priority, iso(last.createdAt), last.id]) : null };
  },
});

const zEntryFields = {
  procedureId: zId().nullish(),
  professionalId: zId().nullish(),
  durationMinutes: z.number().int().min(5).max(720).multipleOf(5).nullish(),
  weekdays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  windowStart: z.string().regex(zTimeRe).nullish(),
  windowEnd: z.string().regex(zTimeRe).nullish(),
  earliestOn: zDate().nullish(),
  latestOn: zDate().nullish(),
  priority: z.number().int().min(0).max(2).optional(),
  notes: z.string().trim().max(1000).nullish(),
};

function checkWindow(v: { windowStart?: string | null; windowEnd?: string | null; earliestOn?: string | null; latestOn?: string | null }) {
  if (!!v.windowStart !== !!v.windowEnd || (v.windowStart && v.windowEnd && parseTime(v.windowEnd) <= parseTime(v.windowStart))) throw new AppError('validation_failed', { details: { fields: { windowEnd: 'validation.agenda_range' } } });
  if (v.earliestOn && v.latestOn && v.latestOn < v.earliestOn) throw new AppError('validation_failed', { details: { fields: { latestOn: 'validation.agenda_range' } } });
}

export const addToWaitlist = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'agenda.waitlist.add',
  method: 'POST',
  path: '/agenda/waitlist',
  summary: S('Incluir na lista de espera', 'Add to the waitlist', 'Incluir en la lista de espera'),
  tags: TAGS,
  permission: P.WAITLIST_MANAGE,
  scope: unitScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ patientId: zId(), ...zEntryFields }),
  output: zWaitlistEntry,
  handler: async (ctx, input) => {
    checkWindow(input);
    const patient = await loadPatient(ctx, input.patientId);
    let duration = input.durationMinutes ?? null;
    if (input.procedureId) {
      const [proc] = await ctx.tx.select().from(procedures).where(and(eq(procedures.id, input.procedureId), eq(procedures.organizationId, orgOf(ctx)), isNull(procedures.deletedAt)));
      if (!proc) throw new AppError('validation_failed', { details: { fields: { procedureId: 'validation.agenda_procedure' } } });
      duration ??= proc.durationMinutes;
    }
    const id = newId();
    const [e] = await ctx.tx
      .insert(agendaWaitlistEntries)
      .values({
        id,
        organizationId: orgOf(ctx),
        clinicId: clinicOf(ctx),
        patientId: patient.id,
        procedureId: input.procedureId ?? null,
        professionalId: input.professionalId ?? null,
        durationMinutes: duration ?? 30,
        weekdays: input.weekdays ?? [],
        windowStart: input.windowStart ?? null,
        windowEnd: input.windowEnd ?? null,
        earliestOn: input.earliestOn ?? null,
        latestOn: input.latestOn ?? null,
        priority: input.priority ?? 0,
        notesCiphertext: input.notes ? sealText(ctx.services.crypto, 'agenda_waitlist_entries', 'notes', id, input.notes) : null,
      })
      .returning();
    await ctx.audit({ action: 'agenda.waitlist.add', targetType: 'waitlist_entry', targetId: id, clinicId: e!.clinicId, after: { patientId: patient.id, procedureId: e!.procedureId, professionalId: e!.professionalId, weekdays: e!.weekdays, windowStart: e!.windowStart, windowEnd: e!.windowEnd, priority: e!.priority } });
    return (await entryViews(ctx, [e!]))[0]!;
  },
});

export const updateWaitlistEntry = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'agenda.waitlist.update',
  method: 'PATCH',
  path: '/agenda/waitlist/{entryId}',
  summary: S('Editar preferências da lista de espera', 'Edit waitlist preferences', 'Editar preferencias de la lista de espera'),
  tags: TAGS,
  permission: P.WAITLIST_MANAGE,
  scope: unitScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ entryId: zId(), ...zEntryFields }),
  output: zWaitlistEntry,
  handler: async (ctx, input) => {
    const e = await loadEntry(ctx, input.entryId);
    if (e.deletedAt || e.status !== 'waiting') throw new AppError('invalid_state', { details: { status: e.deletedAt ? 'removed' : e.status } });
    const next = {
      windowStart: input.windowStart === undefined ? e.windowStart : input.windowStart,
      windowEnd: input.windowEnd === undefined ? e.windowEnd : input.windowEnd,
      earliestOn: input.earliestOn === undefined ? e.earliestOn : input.earliestOn,
      latestOn: input.latestOn === undefined ? e.latestOn : input.latestOn,
    };
    checkWindow(next);
    const patch: Partial<typeof agendaWaitlistEntries.$inferInsert> = { ...next };
    if (input.procedureId !== undefined) patch.procedureId = input.procedureId;
    if (input.professionalId !== undefined) patch.professionalId = input.professionalId;
    if (input.durationMinutes) patch.durationMinutes = input.durationMinutes;
    if (input.weekdays) patch.weekdays = input.weekdays;
    if (input.priority !== undefined) patch.priority = input.priority;
    if (input.notes !== undefined) patch.notesCiphertext = input.notes ? sealText(ctx.services.crypto, 'agenda_waitlist_entries', 'notes', e.id, input.notes) : null;
    const [after] = await ctx.tx.update(agendaWaitlistEntries).set(patch).where(eq(agendaWaitlistEntries.id, e.id)).returning();
    const { notesCiphertext: _a, ...beforeSafe } = e;
    const { notesCiphertext: _b, ...afterSafe } = after!;
    await ctx.audit({ action: 'agenda.waitlist.update', targetType: 'waitlist_entry', targetId: e.id, clinicId: e.clinicId, before: beforeSafe, after: afterSafe });
    return (await entryViews(ctx, [after!]))[0]!;
  },
});

export const removeFromWaitlist = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'agenda.waitlist.remove',
  method: 'POST',
  path: '/agenda/waitlist/{entryId}/remove',
  summary: S('Retirar da lista de espera', 'Remove from the waitlist', 'Quitar de la lista de espera'),
  tags: TAGS,
  permission: P.WAITLIST_MANAGE,
  scope: unitScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ entryId: zId(), reason: zReason() }),
  output: zWaitlistEntry,
  handler: async (ctx, input) => {
    const e = await loadEntry(ctx, input.entryId);
    if (e.deletedAt) throw new AppError('invalid_state', { details: { status: 'removed' } });
    const [after] = await ctx.tx.update(agendaWaitlistEntries).set({ deletedAt: ctx.services.now(), deletedBy: ctx.actor?.userId ?? null, deletionReason: input.reason }).where(eq(agendaWaitlistEntries.id, e.id)).returning();
    await ctx.audit({ action: 'agenda.waitlist.remove', targetType: 'waitlist_entry', targetId: e.id, clinicId: e.clinicId, reason: input.reason });
    return (await entryViews(ctx, [after!]))[0]!;
  },
});

export const restoreToWaitlist = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'agenda.waitlist.restore',
  method: 'POST',
  path: '/agenda/waitlist/{entryId}/restore',
  summary: S('Devolver à lista de espera', 'Restore to the waitlist', 'Devolver a la lista de espera'),
  tags: TAGS,
  permission: P.WAITLIST_MANAGE,
  scope: unitScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ entryId: zId() }),
  output: zWaitlistEntry,
  handler: async (ctx, input) => {
    const e = await loadEntry(ctx, input.entryId);
    if (!e.deletedAt) throw new AppError('invalid_state', { details: { status: e.status } });
    const [after] = await ctx.tx.update(agendaWaitlistEntries).set({ deletedAt: null, deletionReason: null }).where(eq(agendaWaitlistEntries.id, e.id)).returning();
    await ctx.audit({ action: 'agenda.waitlist.restore', targetType: 'waitlist_entry', targetId: e.id, clinicId: e.clinicId });
    return (await entryViews(ctx, [after!]))[0]!;
  },
});

// ── Matching ──────────────────────────────────────────────────────────────────────────
export interface OpenSlot {
  readonly clinicId: string;
  readonly professionalId: string | null;
  readonly start: Date;
  readonly end: Date;
}

/**
 * Entries that fit a slot: waiting, for that professional (or anyone), on that weekday and date
 * range, whose time window holds the start and whose duration fits; patients already booked at
 * that time are left out. Ranked by priority, then waiting time.
 */
export async function waitlistMatches(ctx: Pick<ActionContext, 'tx'>, slot: OpenSlot, limit = 20): Promise<EntryRow[]> {
  const tz = await clinicTimeZone(ctx.tx, slot.clinicId);
  const local = localParts(slot.start, tz);
  const slotMinutes = Math.round((slot.end.getTime() - slot.start.getTime()) / 60_000);
  const candidates = await ctx.tx
    .select()
    .from(agendaWaitlistEntries)
    .where(
      and(
        eq(agendaWaitlistEntries.clinicId, slot.clinicId),
        eq(agendaWaitlistEntries.status, 'waiting'),
        isNull(agendaWaitlistEntries.deletedAt),
        sql`${agendaWaitlistEntries.durationMinutes} <= ${slotMinutes}`,
        slot.professionalId ? or(isNull(agendaWaitlistEntries.professionalId), eq(agendaWaitlistEntries.professionalId, slot.professionalId)) : isNull(agendaWaitlistEntries.professionalId),
        sql`(${agendaWaitlistEntries.earliestOn} is null or ${agendaWaitlistEntries.earliestOn} <= ${local.date}::date)`,
        sql`(${agendaWaitlistEntries.latestOn} is null or ${agendaWaitlistEntries.latestOn} >= ${local.date}::date)`,
        sql`(cardinality(${agendaWaitlistEntries.weekdays}) = 0 or ${local.weekday}::smallint = any(${agendaWaitlistEntries.weekdays}))`,
      ),
    )
    .orderBy(desc(agendaWaitlistEntries.priority), asc(agendaWaitlistEntries.createdAt))
    .limit(200);
  const fits = candidates.filter((e) => !e.windowStart || !e.windowEnd || (parseTime(e.windowStart) <= local.minutes && parseTime(e.windowEnd) >= local.minutes + e.durationMinutes));
  if (fits.length === 0) return [];
  const busy = await ctx.tx
    .select({ patientId: treatmentSessions.patientId })
    .from(treatmentSessions)
    .where(
      and(
        inArray(treatmentSessions.patientId, [...new Set(fits.map((f) => f.patientId))]),
        isNull(treatmentSessions.deletedAt),
        inArray(treatmentSessions.status, ['scheduled', 'in_progress']),
        lt(treatmentSessions.startsAt, slot.end),
        gt(sql`coalesce(${treatmentSessions.endsAt}, ${treatmentSessions.startsAt} + interval '30 minutes')`, slot.start),
      ),
    );
  const taken = new Set(busy.map((b) => b.patientId));
  return fits.filter((f) => !taken.has(f.patientId)).slice(0, limit);
}

export const findWaitlistMatches = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'agenda.waitlist.matches',
  method: 'GET',
  path: '/agenda/clinics/{clinicId}/waitlist/matches',
  summary: S('Quem da lista de espera cabe neste horário', 'Who on the waitlist fits this slot', 'Quién de la lista de espera encaja en este horario'),
  tags: TAGS,
  permission: P.WAITLIST_READ,
  scope: unitScope,
  audit: 'none',
  ai: 'read',
  input: z.object({
    clinicId: zId(),
    /** A cancelled (or moved) appointment whose slot is free now… */
    appointmentId: zId().optional(),
    /** …or an explicit slot. */
    professionalId: zId().optional(),
    startsAt: zIso().optional(),
    durationMinutes: z.coerce.number().int().min(5).max(720).optional(),
  }),
  output: z.object({ slot: z.object({ professionalId: zId().nullable(), startsAt: zIso(), endsAt: zIso() }), items: z.array(zWaitlistEntry) }),
  handler: async (ctx, input) => {
    if (input.clinicId !== clinicOf(ctx)) throw new AppError('tenant_invalid', { details: { path: 'clinicId' } });
    let slot: OpenSlot;
    if (input.appointmentId) {
      const row = await loadAppointment(ctx, input.appointmentId);
      const s = row.session;
      slot = { clinicId: s.clinicId, professionalId: s.professionalId, start: s.startsAt, end: s.endsAt ?? new Date(s.startsAt.getTime() + 30 * 60_000) };
    } else if (input.startsAt && input.durationMinutes) {
      const start = new Date(input.startsAt);
      slot = { clinicId: input.clinicId, professionalId: input.professionalId ?? null, start, end: new Date(start.getTime() + input.durationMinutes * 60_000) };
    } else {
      throw new AppError('validation_failed', { details: { fields: { appointmentId: 'validation.required', startsAt: 'validation.required' } } });
    }
    const matches = await waitlistMatches(ctx, slot);
    return { slot: { professionalId: slot.professionalId, startsAt: iso(slot.start), endsAt: iso(slot.end) }, items: await entryViews(ctx, matches) };
  },
});

export const bookFromWaitlist = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'agenda.waitlist.book',
  method: 'POST',
  path: '/agenda/waitlist/{entryId}/book',
  summary: S('Encaixar paciente da lista de espera', 'Book a waitlisted patient', 'Encajar paciente de la lista de espera'),
  tags: TAGS,
  permission: P.WAITLIST_MANAGE,
  scope: unitScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ entryId: zId(), professionalId: zId(), startsAt: zIso(), roomId: zId().nullish(), durationMinutes: z.number().int().min(5).max(720).multipleOf(5).nullish(), allowOutsideHours: z.boolean().default(false) }),
  output: zAppointment,
  handler: async (ctx, input) => {
    const e = await loadEntry(ctx, input.entryId);
    if (e.deletedAt || e.status !== 'waiting') throw new AppError('invalid_state', { details: { status: e.deletedAt ? 'removed' : e.status } });
    requireOnAppointment(ctx, P.BOOK, { clinicId: e.clinicId, professionalId: input.professionalId });
    const row = await createAppointment(ctx, {
      clinicId: e.clinicId,
      patientId: e.patientId,
      professionalUserId: input.professionalId,
      procedureId: e.procedureId,
      roomId: input.roomId ?? null,
      start: new Date(input.startsAt),
      durationMinutes: input.durationMinutes ?? e.durationMinutes,
      notes: null,
      allowOutsideHours: input.allowOutsideHours,
      source: 'waitlist',
      waitlistEntryId: e.id,
    });
    await ctx.tx.update(agendaWaitlistEntries).set({ status: 'booked', bookedSessionId: row.session.id, bookedAt: ctx.services.now(), bookedBy: ctx.actor?.userId ?? null }).where(eq(agendaWaitlistEntries.id, e.id));
    await ctx.audit({ action: 'agenda.waitlist.book', targetType: 'waitlist_entry', targetId: e.id, clinicId: e.clinicId, after: { appointmentId: row.session.id, startsAt: input.startsAt } });
    return appointmentView(ctx, row);
  },
});

defineProposalEffects('agenda.waitlist.book', (_input, locale) => [{ 'pt-BR': 'Paciente da lista de espera agendado', en: 'Waitlisted patient booked', es: 'Paciente de la lista de espera agendado' }[locale]]);

/** A slot freed up: tell the waitlist managers when someone fits (a person decides). */
onSlotFreed(async (ctx: ActionContext, slot: FreedSlot) => {
  const matches = await waitlistMatches(ctx, { clinicId: slot.clinicId, professionalId: slot.professionalId, start: slot.start, end: slot.end }, 50);
  if (matches.length === 0) return;
  const orgId = orgOf(ctx);
  const recipients = (await clinicPeopleWith(ctx, orgId, slot.clinicId, P.WAITLIST_MANAGE)).filter((id) => id !== ctx.actor?.userId);
  const tz = await clinicTimeZone(ctx.tx, slot.clinicId);
  const when = localParts(slot.start, tz);
  if (recipients.length) {
    await notify(ctx, {
      userIds: recipients,
      category: WAITLIST_MATCH_CATEGORY.key,
      orgId,
      clinicId: slot.clinicId,
      title: { 'pt-BR': 'Horário liberado: {n} na lista de espera', en: 'Slot freed: {n} on the waitlist', es: 'Horario liberado: {n} en la lista de espera' },
      body: { 'pt-BR': '{date} às {time} — escolha quem encaixar.', en: '{date} at {time} — choose whom to book.', es: '{date} a las {time} — elija a quién encajar.' },
      params: { n: matches.length, date: when.date.split('-').reverse().join('/'), time: when.time },
      link: `/agenda/lista-de-espera?vaga=${slot.sessionId}`,
      source: { type: 'agenda_freed_slot', id: `${slot.sessionId}:${slot.start.toISOString()}` },
    });
  }
  ctx.afterCommit(() => ctx.services.realtime.publish(clinicChannel(orgId, slot.clinicId, 'agenda'), { type: 'waitlist.matches', data: { appointmentId: slot.sessionId, count: matches.length } }));
});

export const waitlistActions = [listWaitlist, addToWaitlist, updateWaitlistEntry, removeFromWaitlist, restoreToWaitlist, findWaitlistMatches, bookFromWaitlist];

