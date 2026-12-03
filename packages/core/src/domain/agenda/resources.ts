import { and, asc, eq, gt, inArray, isNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { agendaAvailabilityExceptions, agendaProfessionals, agendaRooms, agendaWorkingHours, memberships, newId, users } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { iso, S, zId, zIso, zReason } from '../shared';
import { clinicOf, orgOf, ownScope, unitScope } from '../clinical/shared';
import { agendaReach, requireOnAppointment } from './access';
import { activeRoom, clinicTimeZone } from './model';
import { AGENDA_PERMISSIONS as P } from './permissions';
import { dayRange, isRealDate, parseTime, zDateRe, zTimeRe } from './time';

/**
 * Agenda resources of a unit: rooms, the professionals who attend there (colour, default room,
 * booking grid), their weekly working hours in local time, and exceptions (time off or extra
 * hours). Archiving is soft and restorable; history keeps pointing at archived rooms.
 */
const TAGS = ['agenda'];
const zColor = () => z.string().regex(/^#[0-9A-Fa-f]{6}$/);

export const zRoom = z.object({ id: zId(), name: z.string(), color: z.string().nullable(), sortOrder: z.number().int(), active: z.boolean(), archived: z.boolean() });
const roomOut = (r: typeof agendaRooms.$inferSelect) => ({ id: r.id, name: r.name, color: r.color, sortOrder: r.sortOrder, active: r.active, archived: r.deletedAt !== null });

export const zWorkingInterval = z.object({ weekday: z.number().int().min(0).max(6), start: z.string().regex(zTimeRe), end: z.string().regex(zTimeRe), roomId: zId().nullable() });

export const zProfessional = z.object({
  id: zId(),
  userId: zId(),
  name: z.string(),
  color: z.string().nullable(),
  defaultRoomId: zId().nullable(),
  slotMinutes: z.number().int(),
  active: z.boolean(),
  archived: z.boolean(),
  workingHours: z.array(zWorkingInterval),
});

type ProfessionalRow = typeof agendaProfessionals.$inferSelect;

async function professionalViews(ctx: ActionContext, rows: ProfessionalRow[]) {
  if (rows.length === 0) return [];
  const [names, hours] = await Promise.all([
    ctx.tx.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, rows.map((r) => r.userId))),
    ctx.tx
      .select()
      .from(agendaWorkingHours)
      .where(and(inArray(agendaWorkingHours.professionalId, rows.map((r) => r.id)), isNull(agendaWorkingHours.deletedAt)))
      .orderBy(asc(agendaWorkingHours.weekday), asc(agendaWorkingHours.startTime)),
  ]);
  return rows.map((r) => ({
    id: r.id,
    userId: r.userId,
    name: names.find((n) => n.id === r.userId)?.name ?? '',
    color: r.color,
    defaultRoomId: r.defaultRoomId,
    slotMinutes: r.slotMinutes,
    active: r.active,
    archived: r.deletedAt !== null,
    workingHours: hours.filter((h) => h.professionalId === r.id).map((h) => ({ weekday: h.weekday, start: h.startTime.slice(0, 5), end: h.endTime.slice(0, 5), roomId: h.roomId })),
  }));
}

function requireClinicParam(ctx: ActionContext, clinicId: string): string {
  if (clinicId !== clinicOf(ctx)) throw new AppError('tenant_invalid', { details: { path: 'clinicId' } });
  return clinicId;
}

export const getResources = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'agenda.resources.get',
  method: 'GET',
  path: '/agenda/clinics/{clinicId}/resources',
  summary: S('Profissionais e salas da agenda', 'Schedule professionals and rooms', 'Profesionales y salas de la agenda'),
  tags: TAGS,
  permission: P.READ,
  scope: ownScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ clinicId: zId(), includeArchived: z.coerce.boolean().optional() }),
  output: z.object({ timeZone: z.string(), professionals: z.array(zProfessional), rooms: z.array(zRoom) }),
  handler: async (ctx, input) => {
    const clinicId = requireClinicParam(ctx, input.clinicId);
    agendaReach(ctx, P.READ, clinicId);
    const [pros, rooms, timeZone] = await Promise.all([
      ctx.tx.select().from(agendaProfessionals).where(and(eq(agendaProfessionals.clinicId, clinicId), input.includeArchived ? undefined : isNull(agendaProfessionals.deletedAt))),
      ctx.tx
        .select()
        .from(agendaRooms)
        .where(and(eq(agendaRooms.clinicId, clinicId), input.includeArchived ? undefined : isNull(agendaRooms.deletedAt)))
        .orderBy(asc(agendaRooms.sortOrder), asc(agendaRooms.name)),
      clinicTimeZone(ctx.tx, clinicId),
    ]);
    const views = await professionalViews(ctx, pros);
    return { timeZone, professionals: views.sort((a, b) => a.name.localeCompare(b.name)), rooms: rooms.map(roomOut) };
  },
});

export const listStaff = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'agenda.staff.list',
  method: 'GET',
  path: '/agenda/clinics/{clinicId}/staff',
  summary: S('Equipe que pode atender nesta unidade', 'Team members who can attend at this unit', 'Equipo que puede atender en esta unidad'),
  tags: TAGS,
  permission: P.RESOURCES,
  scope: unitScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ clinicId: zId() }),
  output: z.object({ items: z.array(z.object({ userId: zId(), name: z.string(), attending: z.boolean() })) }),
  handler: async (ctx, input) => {
    const clinicId = requireClinicParam(ctx, input.clinicId);
    const rows = await ctx.tx.execute<{ user_id: string; name: string; attending: boolean }>(sql`
      select u.id as user_id, u.display_name as name,
             exists (select 1 from agenda_professionals p where p.clinic_id = ${clinicId} and p.user_id = u.id and p.deleted_at is null) as attending
      from memberships m join users u on u.id = m.user_id
      where m.organization_id = ${orgOf(ctx)} and m.deleted_at is null and m.status = 'active' and u.status = 'active'
        and (exists (select 1 from membership_clinics mc where mc.membership_id = m.id and mc.clinic_id = ${clinicId} and mc.deleted_at is null)
             or not exists (select 1 from membership_clinics mc where mc.membership_id = m.id and mc.deleted_at is null))
      order by u.display_name`);
    return { items: rows.rows.map((r) => ({ userId: r.user_id, name: r.name, attending: r.attending })) };
  },
});

// ── Rooms ─────────────────────────────────────────────────────────────────────────────
const resourceBase = { auth: 'session', tenant: 'clinic', tags: TAGS, permission: P.RESOURCES, scope: unitScope, audit: 'mutation', ai: 'propose' } as const;

async function loadRoom(ctx: ActionContext, roomId: string) {
  const [r] = await ctx.tx.select().from(agendaRooms).where(and(eq(agendaRooms.id, roomId), eq(agendaRooms.clinicId, clinicOf(ctx)))).for('update');
  if (!r) throw new AppError('not_found', { details: { resource: 'room' } });
  return r;
}

export const createRoom = defineAction({
  ...resourceBase,
  id: 'agenda.rooms.create',
  method: 'POST',
  path: '/agenda/rooms',
  summary: S('Criar sala', 'Create a room', 'Crear sala'),
  input: z.object({ name: z.string().trim().min(1).max(80), color: zColor().nullish(), sortOrder: z.number().int().min(0).max(10000).default(0) }),
  output: zRoom,
  handler: async (ctx, input) => {
    const [r] = await ctx.tx.insert(agendaRooms).values({ id: newId(), organizationId: orgOf(ctx), clinicId: clinicOf(ctx), name: input.name, color: input.color ?? null, sortOrder: input.sortOrder }).returning();
    await ctx.audit({ action: 'agenda.rooms.create', targetType: 'room', targetId: r!.id, clinicId: r!.clinicId, after: roomOut(r!) });
    return roomOut(r!);
  },
});

export const updateRoom = defineAction({
  ...resourceBase,
  id: 'agenda.rooms.update',
  method: 'PATCH',
  path: '/agenda/rooms/{roomId}',
  summary: S('Editar sala', 'Edit a room', 'Editar sala'),
  input: z.object({ roomId: zId(), name: z.string().trim().min(1).max(80).optional(), color: zColor().nullable().optional(), sortOrder: z.number().int().min(0).max(10000).optional(), active: z.boolean().optional() }),
  output: zRoom,
  handler: async (ctx, input) => {
    const before = await loadRoom(ctx, input.roomId);
    if (before.deletedAt) throw new AppError('invalid_state', { details: { reason: 'archived' } });
    const { roomId, ...patch } = input;
    const [r] = await ctx.tx.update(agendaRooms).set(patch).where(eq(agendaRooms.id, roomId)).returning();
    await ctx.audit({ action: 'agenda.rooms.update', targetType: 'room', targetId: roomId, clinicId: r!.clinicId, before: roomOut(before), after: roomOut(r!) });
    return roomOut(r!);
  },
});

export const archiveRoom = defineAction({
  ...resourceBase,
  id: 'agenda.rooms.archive',
  method: 'POST',
  path: '/agenda/rooms/{roomId}/archive',
  summary: S('Arquivar sala', 'Archive a room', 'Archivar sala'),
  successStatus: 200,
  input: z.object({ roomId: zId(), reason: zReason() }),
  output: zRoom,
  handler: async (ctx, input) => {
    const before = await loadRoom(ctx, input.roomId);
    if (before.deletedAt) throw new AppError('invalid_state', { details: { reason: 'archived' } });
    const [r] = await ctx.tx.update(agendaRooms).set({ deletedAt: ctx.services.now(), deletedBy: ctx.actor?.userId ?? null, deletionReason: input.reason }).where(eq(agendaRooms.id, input.roomId)).returning();
    await ctx.audit({ action: 'agenda.rooms.archive', targetType: 'room', targetId: input.roomId, clinicId: r!.clinicId, reason: input.reason });
    return roomOut(r!);
  },
});

export const restoreRoom = defineAction({
  ...resourceBase,
  id: 'agenda.rooms.restore',
  method: 'POST',
  path: '/agenda/rooms/{roomId}/restore',
  summary: S('Restaurar sala', 'Restore a room', 'Restaurar sala'),
  successStatus: 200,
  input: z.object({ roomId: zId() }),
  output: zRoom,
  handler: async (ctx, input) => {
    const before = await loadRoom(ctx, input.roomId);
    if (!before.deletedAt) throw new AppError('invalid_state', { details: { reason: 'not_archived' } });
    const [r] = await ctx.tx.update(agendaRooms).set({ deletedAt: null, deletionReason: null }).where(eq(agendaRooms.id, input.roomId)).returning();
    await ctx.audit({ action: 'agenda.rooms.restore', targetType: 'room', targetId: input.roomId, clinicId: r!.clinicId });
    return roomOut(r!);
  },
});

// ── Professionals ─────────────────────────────────────────────────────────────────────
async function loadProfile(ctx: ActionContext, profileId: string, lock = true) {
  const q = ctx.tx.select().from(agendaProfessionals).where(and(eq(agendaProfessionals.id, profileId), eq(agendaProfessionals.organizationId, orgOf(ctx))));
  const [p] = lock ? await q.for('update') : await q;
  if (!p) throw new AppError('not_found', { details: { resource: 'professional' } });
  return p;
}

export const addProfessional = defineAction({
  ...resourceBase,
  id: 'agenda.professionals.add',
  method: 'POST',
  path: '/agenda/professionals',
  summary: S('Incluir profissional na agenda', 'Add a professional to the schedule', 'Incluir profesional en la agenda'),
  input: z.object({ userId: zId(), color: zColor().nullish(), defaultRoomId: zId().nullish(), slotMinutes: z.union([z.literal(5), z.literal(10), z.literal(15), z.literal(20), z.literal(30), z.literal(60)]).default(15) }),
  output: zProfessional,
  handler: async (ctx, input) => {
    const clinicId = clinicOf(ctx);
    const [m] = await ctx.tx.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.organizationId, orgOf(ctx)), eq(memberships.userId, input.userId), isNull(memberships.deletedAt), eq(memberships.status, 'active')));
    if (!m) throw new AppError('validation_failed', { details: { fields: { userId: 'validation.agenda_member' } } });
    if (input.defaultRoomId) await activeRoom(ctx, clinicId, input.defaultRoomId);
    const [existing] = await ctx.tx.select({ id: agendaProfessionals.id }).from(agendaProfessionals).where(and(eq(agendaProfessionals.clinicId, clinicId), eq(agendaProfessionals.userId, input.userId), isNull(agendaProfessionals.deletedAt)));
    if (existing) throw new AppError('already_exists', { details: { resource: 'professional' } });
    const [p] = await ctx.tx
      .insert(agendaProfessionals)
      .values({ id: newId(), organizationId: orgOf(ctx), clinicId, userId: input.userId, color: input.color ?? null, defaultRoomId: input.defaultRoomId ?? null, slotMinutes: input.slotMinutes })
      .returning();
    await ctx.audit({ action: 'agenda.professionals.add', targetType: 'agenda_professional', targetId: p!.id, clinicId, after: { userId: input.userId, defaultRoomId: p!.defaultRoomId, slotMinutes: p!.slotMinutes } });
    return (await professionalViews(ctx, [p!]))[0]!;
  },
});

export const updateProfessional = defineAction({
  ...resourceBase,
  id: 'agenda.professionals.update',
  method: 'PATCH',
  path: '/agenda/professionals/{profileId}',
  summary: S('Editar profissional da agenda', 'Edit a schedule professional', 'Editar profesional de la agenda'),
  input: z.object({ profileId: zId(), color: zColor().nullable().optional(), defaultRoomId: zId().nullable().optional(), slotMinutes: z.union([z.literal(5), z.literal(10), z.literal(15), z.literal(20), z.literal(30), z.literal(60)]).optional(), active: z.boolean().optional() }),
  output: zProfessional,
  handler: async (ctx, input) => {
    const before = await loadProfile(ctx, input.profileId);
    if (before.clinicId !== clinicOf(ctx) || before.deletedAt) throw new AppError('not_found', { details: { resource: 'professional' } });
    if (input.defaultRoomId) await activeRoom(ctx, before.clinicId, input.defaultRoomId);
    const { profileId, ...patch } = input;
    const [p] = await ctx.tx.update(agendaProfessionals).set(patch).where(eq(agendaProfessionals.id, profileId)).returning();
    await ctx.audit({ action: 'agenda.professionals.update', targetType: 'agenda_professional', targetId: profileId, clinicId: before.clinicId, before: { color: before.color, defaultRoomId: before.defaultRoomId, slotMinutes: before.slotMinutes, active: before.active }, after: patch });
    return (await professionalViews(ctx, [p!]))[0]!;
  },
});

export const archiveProfessional = defineAction({
  ...resourceBase,
  id: 'agenda.professionals.archive',
  method: 'POST',
  path: '/agenda/professionals/{profileId}/archive',
  summary: S('Retirar profissional da agenda', 'Remove a professional from the schedule', 'Retirar profesional de la agenda'),
  successStatus: 200,
  input: z.object({ profileId: zId(), reason: zReason() }),
  output: zProfessional,
  handler: async (ctx, input) => {
    const before = await loadProfile(ctx, input.profileId);
    if (before.clinicId !== clinicOf(ctx) || before.deletedAt) throw new AppError('invalid_state', { details: { reason: 'archived' } });
    const [p] = await ctx.tx.update(agendaProfessionals).set({ deletedAt: ctx.services.now(), deletedBy: ctx.actor?.userId ?? null, deletionReason: input.reason }).where(eq(agendaProfessionals.id, input.profileId)).returning();
    await ctx.audit({ action: 'agenda.professionals.archive', targetType: 'agenda_professional', targetId: input.profileId, clinicId: before.clinicId, reason: input.reason });
    return (await professionalViews(ctx, [p!]))[0]!;
  },
});

export const restoreProfessional = defineAction({
  ...resourceBase,
  id: 'agenda.professionals.restore',
  method: 'POST',
  path: '/agenda/professionals/{profileId}/restore',
  summary: S('Devolver profissional à agenda', 'Restore a professional to the schedule', 'Devolver profesional a la agenda'),
  successStatus: 200,
  input: z.object({ profileId: zId() }),
  output: zProfessional,
  handler: async (ctx, input) => {
    const before = await loadProfile(ctx, input.profileId);
    if (before.clinicId !== clinicOf(ctx) || !before.deletedAt) throw new AppError('invalid_state', { details: { reason: 'not_archived' } });
    const [dup] = await ctx.tx.select({ id: agendaProfessionals.id }).from(agendaProfessionals).where(and(eq(agendaProfessionals.clinicId, before.clinicId), eq(agendaProfessionals.userId, before.userId), isNull(agendaProfessionals.deletedAt)));
    if (dup) throw new AppError('already_exists', { details: { resource: 'professional' } });
    const [p] = await ctx.tx.update(agendaProfessionals).set({ deletedAt: null, deletionReason: null }).where(eq(agendaProfessionals.id, input.profileId)).returning();
    await ctx.audit({ action: 'agenda.professionals.restore', targetType: 'agenda_professional', targetId: input.profileId, clinicId: before.clinicId });
    return (await professionalViews(ctx, [p!]))[0]!;
  },
});

export const setWorkingHours = defineAction({
  ...resourceBase,
  id: 'agenda.professionals.hours',
  method: 'PUT',
  path: '/agenda/professionals/{profileId}/hours',
  summary: S('Definir horários de atendimento', 'Set working hours', 'Definir horarios de atención'),
  successStatus: 200,
  input: z.object({ profileId: zId(), intervals: z.array(zWorkingInterval).max(70) }),
  output: zProfessional,
  handler: async (ctx, input) => {
    const p = await loadProfile(ctx, input.profileId);
    if (p.clinicId !== clinicOf(ctx) || p.deletedAt) throw new AppError('not_found', { details: { resource: 'professional' } });
    const sorted = [...input.intervals].sort((a, b) => a.weekday - b.weekday || parseTime(a.start) - parseTime(b.start));
    for (let i = 0; i < sorted.length; i++) {
      const cur = sorted[i]!;
      if (parseTime(cur.end) <= parseTime(cur.start)) throw new AppError('validation_failed', { details: { fields: { [`intervals.${i}.end`]: 'validation.agenda_range' } } });
      const prev = sorted[i - 1];
      if (prev && prev.weekday === cur.weekday && parseTime(prev.end) > parseTime(cur.start)) throw new AppError('validation_failed', { details: { fields: { intervals: 'validation.agenda_hours_overlap' } } });
    }
    for (const roomId of new Set(sorted.map((s) => s.roomId).filter((x): x is string => !!x))) await activeRoom(ctx, p.clinicId, roomId);
    const before = await professionalViews(ctx, [p]);
    // Replaced intervals are archived (history), never deleted.
    await ctx.tx.update(agendaWorkingHours).set({ deletedAt: ctx.services.now(), deletedBy: ctx.actor?.userId ?? null, deletionReason: 'replaced' }).where(and(eq(agendaWorkingHours.professionalId, p.id), isNull(agendaWorkingHours.deletedAt)));
    if (sorted.length) {
      await ctx.tx.insert(agendaWorkingHours).values(sorted.map((s) => ({ id: newId(), organizationId: p.organizationId, clinicId: p.clinicId, professionalId: p.id, weekday: s.weekday, startTime: s.start, endTime: s.end, roomId: s.roomId })));
    }
    const after = (await professionalViews(ctx, [p]))[0]!;
    await ctx.audit({ action: 'agenda.professionals.hours', targetType: 'agenda_professional', targetId: p.id, clinicId: p.clinicId, before: before[0]?.workingHours, after: after.workingHours });
    return after;
  },
});

// ── Exceptions (time off, extra hours) ────────────────────────────────────────────────
export const zException = z.object({ id: zId(), professionalId: zId(), userId: zId(), kind: z.enum(['unavailable', 'available']), startsAt: zIso(), endsAt: zIso(), reason: z.string().nullable(), removed: z.boolean() });
type ExceptionRow = typeof agendaAvailabilityExceptions.$inferSelect;
const exceptionOut = (e: ExceptionRow, userId: string) => ({ id: e.id, professionalId: e.professionalId, userId, kind: e.kind, startsAt: iso(e.startsAt), endsAt: iso(e.endsAt), reason: e.reason, removed: e.deletedAt !== null });

export const listExceptions = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'agenda.exceptions.list',
  method: 'GET',
  path: '/agenda/clinics/{clinicId}/exceptions',
  summary: S('Bloqueios e horários extras', 'Time off and extra hours', 'Bloqueos y horarios extra'),
  tags: TAGS,
  permission: P.READ,
  scope: ownScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ clinicId: zId(), from: z.string().regex(zDateRe).refine(isRealDate), to: z.string().regex(zDateRe).refine(isRealDate) }),
  output: z.object({ items: z.array(zException) }),
  handler: async (ctx, input) => {
    const clinicId = requireClinicParam(ctx, input.clinicId);
    const reach = agendaReach(ctx, P.READ, clinicId);
    if (input.to < input.from) throw new AppError('validation_failed', { details: { fields: { to: 'validation.agenda_range' } } });
    const tz = await clinicTimeZone(ctx.tx, clinicId);
    const [start] = dayRange(input.from, tz);
    const [, end] = dayRange(input.to, tz);
    const rows = await ctx.tx
      .select({ e: agendaAvailabilityExceptions, userId: agendaProfessionals.userId })
      .from(agendaAvailabilityExceptions)
      .innerJoin(agendaProfessionals, eq(agendaProfessionals.id, agendaAvailabilityExceptions.professionalId))
      .where(
        and(
          eq(agendaAvailabilityExceptions.clinicId, clinicId),
          isNull(agendaAvailabilityExceptions.deletedAt),
          lt(agendaAvailabilityExceptions.startsAt, end),
          gt(agendaAvailabilityExceptions.endsAt, start),
          reach.wide ? undefined : eq(agendaProfessionals.userId, reach.userId),
        ),
      )
      .orderBy(asc(agendaAvailabilityExceptions.startsAt))
      .limit(500);
    return { items: rows.map((r) => exceptionOut(r.e, r.userId)) };
  },
});

export const createException = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'agenda.exceptions.create',
  method: 'POST',
  path: '/agenda/professionals/{profileId}/exceptions',
  summary: S('Bloquear horário ou abrir horário extra', 'Block time or open extra hours', 'Bloquear horario o abrir horario extra'),
  tags: TAGS,
  permission: P.AVAILABILITY,
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ profileId: zId(), kind: z.enum(['unavailable', 'available']), startsAt: zIso(), endsAt: zIso(), reason: z.string().trim().max(200).nullish() }),
  output: zException,
  handler: async (ctx, input) => {
    const p = await loadProfile(ctx, input.profileId, false);
    if (p.clinicId !== clinicOf(ctx) || p.deletedAt) throw new AppError('not_found', { details: { resource: 'professional' } });
    requireOnAppointment(ctx, P.AVAILABILITY, { clinicId: p.clinicId, professionalId: p.userId });
    const startsAt = new Date(input.startsAt);
    const endsAt = new Date(input.endsAt);
    if (endsAt <= startsAt || endsAt.getTime() - startsAt.getTime() > 366 * 86_400_000) throw new AppError('validation_failed', { details: { fields: { endsAt: 'validation.agenda_range' } } });
    const [e] = await ctx.tx.insert(agendaAvailabilityExceptions).values({ id: newId(), organizationId: p.organizationId, clinicId: p.clinicId, professionalId: p.id, kind: input.kind, startsAt, endsAt, reason: input.reason ?? null }).returning();
    await ctx.audit({ action: 'agenda.exceptions.create', targetType: 'agenda_exception', targetId: e!.id, clinicId: p.clinicId, after: exceptionOut(e!, p.userId) });
    return exceptionOut(e!, p.userId);
  },
});

async function loadException(ctx: ActionContext, exceptionId: string) {
  const [row] = await ctx.tx
    .select({ e: agendaAvailabilityExceptions, userId: agendaProfessionals.userId })
    .from(agendaAvailabilityExceptions)
    .innerJoin(agendaProfessionals, eq(agendaProfessionals.id, agendaAvailabilityExceptions.professionalId))
    .where(and(eq(agendaAvailabilityExceptions.id, exceptionId), eq(agendaAvailabilityExceptions.organizationId, orgOf(ctx))))
    .for('update', { of: agendaAvailabilityExceptions });
  if (!row) throw new AppError('not_found', { details: { resource: 'agenda_exception' } });
  requireOnAppointment(ctx, P.AVAILABILITY, { clinicId: row.e.clinicId, professionalId: row.userId });
  return row;
}

export const removeException = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'agenda.exceptions.remove',
  method: 'POST',
  path: '/agenda/exceptions/{exceptionId}/remove',
  summary: S('Remover bloqueio ou horário extra', 'Remove time off or extra hours', 'Quitar bloqueo u horario extra'),
  tags: TAGS,
  permission: P.AVAILABILITY,
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ exceptionId: zId(), reason: zReason() }),
  output: zException,
  handler: async (ctx, input) => {
    const { e, userId } = await loadException(ctx, input.exceptionId);
    if (e.deletedAt) throw new AppError('invalid_state', { details: { reason: 'removed' } });
    const [after] = await ctx.tx.update(agendaAvailabilityExceptions).set({ deletedAt: ctx.services.now(), deletedBy: ctx.actor?.userId ?? null, deletionReason: input.reason }).where(eq(agendaAvailabilityExceptions.id, e.id)).returning();
    await ctx.audit({ action: 'agenda.exceptions.remove', targetType: 'agenda_exception', targetId: e.id, clinicId: e.clinicId, reason: input.reason });
    return exceptionOut(after!, userId);
  },
});

export const restoreException = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'agenda.exceptions.restore',
  method: 'POST',
  path: '/agenda/exceptions/{exceptionId}/restore',
  summary: S('Restaurar bloqueio ou horário extra', 'Restore time off or extra hours', 'Restaurar bloqueo u horario extra'),
  tags: TAGS,
  permission: P.AVAILABILITY,
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ exceptionId: zId() }),
  output: zException,
  handler: async (ctx, input) => {
    const { e, userId } = await loadException(ctx, input.exceptionId);
    if (!e.deletedAt) throw new AppError('invalid_state', { details: { reason: 'not_removed' } });
    const [after] = await ctx.tx.update(agendaAvailabilityExceptions).set({ deletedAt: null, deletionReason: null }).where(eq(agendaAvailabilityExceptions.id, e.id)).returning();
    await ctx.audit({ action: 'agenda.exceptions.restore', targetType: 'agenda_exception', targetId: e.id, clinicId: e.clinicId });
    return exceptionOut(after!, userId);
  },
});

export const resourceActions = [getResources, listStaff, createRoom, updateRoom, archiveRoom, restoreRoom, addProfessional, updateProfessional, archiveProfessional, restoreProfessional, setWorkingHours, listExceptions, createException, removeException, restoreException];
