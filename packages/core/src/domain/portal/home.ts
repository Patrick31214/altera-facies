import { and, asc, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { agendaBookings, carePlans, clinics, encodeCursor, portalLinks, portalNotifications, portalPhotoShares, procedures, treatmentSessions, users } from '@af/db';
import { defineAction } from '../../actions/define';
import { enterPatientTenant } from '../../actions/executor';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { OK, S, iso, isoOrNull, okOutput, pageLimit, readCursor, zId, zIso, zPageInput } from '../shared';
import { PORTAL_PERMS } from './permissions';
import { requirePatient } from './sessions';

/**
 * The portal's home (screen 11's layout): the clinic, the next appointments, the aftercare
 * follow-ups waiting for an answer, unread messages and notifications, and how many photos the
 * clinic shared. Plus the appointment history and the "messages read" marker.
 */
const TAGS = ['portal'];
const base = { tags: TAGS, auth: 'patient', tenant: 'none', permission: PORTAL_PERMS.SELF, ai: 'never' } as const;

const zAppointment = z.object({
  id: zId(),
  startsAt: zIso(),
  endsAt: zIso().nullable(),
  timeZone: z.string(),
  clinicName: z.string(),
  professionalName: z.string().nullable(),
  procedureName: z.string().nullable(),
  status: z.enum(['scheduled', 'in_progress', 'completed', 'cancelled', 'no_show']),
  confirmation: z.enum(['unconfirmed', 'requested', 'confirmed', 'declined']),
});

function appointmentQuery(ctx: ActionContext) {
  return ctx.tx
    .select({ s: treatmentSessions, confirmation: agendaBookings.confirmationStatus, clinicName: clinics.name, tz: clinics.timeZone, pro: users.displayName, proc: procedures.name })
    .from(treatmentSessions)
    .innerJoin(clinics, eq(clinics.id, treatmentSessions.clinicId))
    .leftJoin(agendaBookings, eq(agendaBookings.sessionId, treatmentSessions.id))
    .leftJoin(users, eq(users.id, treatmentSessions.professionalId))
    .leftJoin(procedures, eq(procedures.id, treatmentSessions.procedureId));
}

type AppointmentRow = Awaited<ReturnType<ReturnType<typeof appointmentQuery>['where']>>[number];
const appointmentOut = (r: AppointmentRow): z.input<typeof zAppointment> => ({
  id: r.s.id,
  startsAt: iso(r.s.startsAt),
  endsAt: isoOrNull(r.s.endsAt),
  timeZone: r.tz,
  clinicName: r.clinicName,
  professionalName: r.pro,
  procedureName: r.proc,
  status: r.s.status,
  confirmation: r.confirmation ?? 'unconfirmed',
});

async function linkOf(ctx: ActionContext, patientId: string) {
  const principal = requirePatient(ctx);
  const tenant = await enterPatientTenant(ctx, patientId);
  const [link] = await ctx.tx
    .select()
    .from(portalLinks)
    .where(and(eq(portalLinks.patientId, patientId), eq(portalLinks.accountId, principal.accountId), eq(portalLinks.status, 'active'), isNull(portalLinks.deletedAt)));
  if (!link) throw new AppError('not_found', { details: { resource: 'patient' } });
  return { link, orgId: tenant.orgId, accountId: principal.accountId };
}

export const portalHome = defineAction({
  ...base,
  id: 'portal.home',
  method: 'GET',
  path: '/portal/patients/{patientId}/home',
  summary: S('Início do portal', 'Portal home', 'Inicio del portal'),
  audit: 'read',
  input: z.object({ patientId: zId() }),
  output: z.object({
    clinic: z.object({ id: zId(), name: z.string(), timeZone: z.string() }),
    nextAppointments: z.array(zAppointment),
    care: z.array(z.object({ planId: zId(), protocolName: z.string(), day: z.number().int(), status: z.enum(['starting', 'active']), awaitingAnswer: z.boolean() })),
    messages: z.object({ unread: z.number().int(), lastAt: zIso().nullable() }),
    notificationsUnread: z.number().int(),
    sharedPhotos: z.number().int(),
  }),
  handler: async (ctx, input) => {
    const { link, accountId } = await linkOf(ctx, input.patientId);
    const now = ctx.services.now();
    const [clinic] = await ctx.tx.select({ id: clinics.id, name: clinics.name, tz: clinics.timeZone }).from(clinics).where(eq(clinics.id, link.clinicId));
    const next = await appointmentQuery(ctx)
      .where(and(eq(treatmentSessions.patientId, link.patientId), isNull(treatmentSessions.deletedAt), eq(treatmentSessions.status, 'scheduled'), gt(treatmentSessions.startsAt, now)))
      .orderBy(asc(treatmentSessions.startsAt))
      .limit(3);
    const plans = await ctx.tx
      .select({ id: carePlans.id, status: carePlans.status, snapshot: carePlans.protocolSnapshot, procedureAt: carePlans.procedureAt, waiting: sql<boolean>`exists (select 1 from care_checkins k where k.plan_id = ${carePlans.id} and k.status = 'sent' and k.deleted_at is null)` })
      .from(carePlans)
      .where(and(eq(carePlans.patientId, link.patientId), inArray(carePlans.status, ['starting', 'active']), isNull(carePlans.deletedAt)))
      .orderBy(desc(carePlans.procedureAt))
      .limit(5);
    const since = link.messagesReadAt ?? link.acceptedAt ?? link.createdAt;
    const msg = await ctx.tx.execute<{ unread: number; last_at: Date | null }>(sql`
      select count(*) filter (where m.created_at > ${since})::int as unread, max(m.created_at) as last_at
      from messages m join conversations c on c.id = m.conversation_id
      where c.patient_id = ${link.patientId} and c.deleted_at is null and m.deleted_at is null
        and m.direction = 'outbound' and m.status <> 'failed'`);
    const [{ n: notificationsUnread } = { n: 0 }] = await ctx.tx.select({ n: sql<number>`count(*)::int` }).from(portalNotifications).where(and(eq(portalNotifications.accountId, accountId), isNull(portalNotifications.readAt), isNull(portalNotifications.deletedAt)));
    const [{ n: sharedPhotos } = { n: 0 }] = await ctx.tx.select({ n: sql<number>`count(*)::int` }).from(portalPhotoShares).where(and(eq(portalPhotoShares.patientId, link.patientId), isNull(portalPhotoShares.deletedAt)));
    const lastAt = msg.rows[0]?.last_at;
    return {
      clinic: { id: clinic!.id, name: clinic!.name, timeZone: clinic!.tz },
      nextAppointments: next.map(appointmentOut),
      care: plans.map((p) => ({ planId: p.id, protocolName: p.snapshot.name, day: Math.max(0, Math.floor((now.getTime() - p.procedureAt.getTime()) / 86_400_000)), status: p.status as 'starting' | 'active', awaitingAnswer: !!p.waiting })),
      messages: { unread: Number(msg.rows[0]?.unread ?? 0), lastAt: lastAt ? iso(new Date(lastAt)) : null },
      notificationsUnread,
      sharedPhotos,
    };
  },
});

export const appointmentHistory = defineAction({
  ...base,
  id: 'portal.appointments.history',
  method: 'GET',
  path: '/portal/patients/{patientId}/appointments/history',
  summary: S('Minhas consultas anteriores', 'My past appointments', 'Mis citas anteriores'),
  audit: 'read',
  input: z.object({ patientId: zId(), ...zPageInput }),
  output: z.object({ items: z.array(zAppointment), nextCursor: z.string().nullable() }),
  handler: async (ctx, input) => {
    const { link } = await linkOf(ctx, input.patientId);
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const now = ctx.services.now();
    const rows = await appointmentQuery(ctx)
      .where(
        and(
          eq(treatmentSessions.patientId, link.patientId),
          isNull(treatmentSessions.deletedAt),
          sql`(${treatmentSessions.status} in ('completed', 'cancelled', 'no_show') or ${treatmentSessions.startsAt} <= ${now})`,
          cursor ? sql`(${treatmentSessions.startsAt}, ${treatmentSessions.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(treatmentSessions.startsAt), desc(treatmentSessions.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return { items: page.map(appointmentOut), nextCursor: rows.length > limit && last ? encodeCursor([iso(last.s.startsAt), last.s.id]) : null };
  },
});

export const markMessagesRead = defineAction({
  ...base,
  id: 'portal.messages.mark_read',
  method: 'POST',
  path: '/portal/patients/{patientId}/messages/read',
  summary: S('Marcar as mensagens como lidas', 'Mark the messages as read', 'Marcar los mensajes como leídos'),
  audit: 'none',
  successStatus: 200,
  input: z.object({ patientId: zId() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const { link, accountId } = await linkOf(ctx, input.patientId);
    // The database clock: the same one that stamps the messages (no skew between servers).
    await ctx.tx.update(portalLinks).set({ messagesReadAt: sql`now()` }).where(eq(portalLinks.id, link.id));
    await ctx.tx
      .update(portalNotifications)
      .set({ readAt: ctx.services.now() })
      .where(and(eq(portalNotifications.accountId, accountId), eq(portalNotifications.patientId, link.patientId), eq(portalNotifications.category, 'portal.message'), isNull(portalNotifications.readAt), sql`${portalNotifications.createdAt} <= now()`));
    return OK;
  },
});

export const homeActions = [portalHome, appointmentHistory, markMessagesRead];
