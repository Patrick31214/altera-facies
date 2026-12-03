import { and, asc, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { clinicalRecords, encodeCursor, newId, patientConsents, patients, procedures, products, recordApplications, stockLocations, stockLots, treatmentSessions, users } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { clinicChannel, defineRealtimeTopic } from '../../platform/realtime';
import { S, iso, isoOrNull, pageLimit, readCursor, requireActor, zId, zIso, zPageInput } from '../shared';
import { openJson, sealJson } from './crypto';
import { consentOut, patientDisplayName } from './patients';
import { canOn, clinicOf, loadPatient, orgOf, ownScope, requireOn } from './shared';
import { clinicTimeZone, expiryInstant, localDate } from './stock';
import { dayRange } from '../agenda/time';

/**
 * Treatment sessions ("sessão 3" of a patient): the clinical side of an appointment, with the
 * Clinical Checklist (before, during, after). The iPhone app reads a unit's sessions of a day
 * (`GET /clinics/{clinicId}/sessions?date=YYYY-MM-DD`, in the clinic's time zone) and one session.
 */
export const AGENDA_TOPIC = defineRealtimeTopic({ topic: 'agenda', level: 'clinic', permission: 'clinical.session.read' });
const TAGS = ['agenda', 'clinical'];

/** The iPhone app's SessionContext (with its PatientSummary and ConsentRecords). */
export const zSessionContext = z.object({
  id: zId(),
  number: z.number().int(),
  patient: z.object({
    id: zId(),
    displayName: z.string(),
    subjectRef: z.string(),
    consents: z.array(z.object({ purpose: z.string(), grantedAt: zIso(), revokedAt: zIso().nullable(), recordedBy: zId().nullable() })),
  }),
  clinicId: zId(),
  professionalName: z.string().nullable(),
  startsAt: zIso(),
  procedureSummary: z.string().nullable(),
});

export const zSession = zSessionContext.extend({
  status: z.enum(['scheduled', 'in_progress', 'completed', 'cancelled', 'no_show']),
  endsAt: zIso().nullable(),
  professionalId: zId().nullable(),
  procedureId: zId().nullable(),
  appointmentId: zId().nullable(),
  startedAt: zIso().nullable(),
  completedAt: zIso().nullable(),
  checklist: z.record(z.string(), z.unknown()),
});

type SessionRow = typeof treatmentSessions.$inferSelect;

/** Builds the session views for many rows with a fixed number of queries (no N+1). */
export async function sessionViews(ctx: ActionContext, rows: SessionRow[]) {
  if (rows.length === 0) return [];
  const patientIds = [...new Set(rows.map((r) => r.patientId))];
  const proIds = [...new Set(rows.map((r) => r.professionalId).filter((x): x is string => !!x))];
  const [pats, pros, consents] = await Promise.all([
    ctx.tx.select().from(patients).where(inArray(patients.id, patientIds)),
    proIds.length ? ctx.tx.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, proIds)) : Promise.resolve([]),
    ctx.tx.select().from(patientConsents).where(and(inArray(patientConsents.patientId, patientIds), isNull(patientConsents.deletedAt))).orderBy(desc(patientConsents.grantedAt)),
  ]);
  const names = new Map<string, string>();
  for (const p of pats) names.set(p.id, await patientDisplayName(ctx, p));
  return Promise.all(
    rows.map(async (r) => {
      const p = pats.find((x) => x.id === r.patientId)!;
      const checklist = (await openJson<Record<string, unknown>>(ctx.services.crypto, 'treatment_sessions', 'notes', r.id, r.notesCiphertext)) ?? {};
      return {
        id: r.id,
        number: r.number,
        patient: {
          id: p.id,
          displayName: names.get(p.id)!,
          subjectRef: p.subjectRef,
          consents: consents.filter((c) => c.patientId === p.id).map((c) => {
            const o = consentOut(c);
            return { purpose: o.purpose, grantedAt: o.grantedAt, revokedAt: o.revokedAt, recordedBy: o.recordedBy };
          }),
        },
        clinicId: r.clinicId,
        professionalName: pros.find((x) => x.id === r.professionalId)?.name ?? null,
        startsAt: iso(r.startsAt),
        procedureSummary: r.procedureSummary,
        status: r.status,
        endsAt: isoOrNull(r.endsAt),
        professionalId: r.professionalId,
        procedureId: r.procedureId,
        appointmentId: r.appointmentId,
        startedAt: isoOrNull(r.startedAt),
        completedAt: isoOrNull(r.completedAt),
        checklist: { ...r.checklist, ...checklist },
      };
    }),
  );
}

/** [start, end) instants of a local day in a time zone (DST days have 23 or 25 hours). */
export function dayBounds(day: string, timeZone: string): [Date, Date] {
  return dayRange(day, timeZone);
}

export const listClinicSessions = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'agenda.sessions.list',
  method: 'GET',
  path: '/clinics/{clinicId}/sessions',
  summary: S('Sessões do dia', 'Sessions of the day', 'Sesiones del día'),
  tags: TAGS,
  permission: 'clinical.session.read',
  scope: ownScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ clinicId: zId(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), ...zPageInput, professionalId: zId().optional(), status: z.enum(['scheduled', 'in_progress', 'completed', 'cancelled', 'no_show']).optional() }),
  output: z.object({ items: z.array(zSession), nextCursor: z.string().nullable() }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    if (input.clinicId !== clinicOf(ctx)) throw new AppError('tenant_invalid', { details: { path: 'clinicId' } });
    const [from, to] = dayBounds(input.date, await clinicTimeZone(ctx.tx, input.clinicId));
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const wide = ctx.perms!.can('clinical.session.read', { kind: 'clinic', orgId: orgOf(ctx), clinicId: input.clinicId });
    const rows = await ctx.tx
      .select()
      .from(treatmentSessions)
      .where(
        and(
          eq(treatmentSessions.clinicId, input.clinicId),
          isNull(treatmentSessions.deletedAt),
          sql`${treatmentSessions.startsAt} >= ${from} and ${treatmentSessions.startsAt} < ${to}`,
          wide ? undefined : eq(treatmentSessions.professionalId, actor.userId),
          input.professionalId ? eq(treatmentSessions.professionalId, input.professionalId) : undefined,
          input.status ? eq(treatmentSessions.status, input.status) : undefined,
          cursor ? sql`(${treatmentSessions.startsAt}, ${treatmentSessions.id}) > (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
        ),
      )
      .orderBy(asc(treatmentSessions.startsAt), asc(treatmentSessions.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return { items: await sessionViews(ctx, page), nextCursor: rows.length > limit && last ? encodeCursor([iso(last.startsAt), last.id]) : null };
  },
});

async function loadSession(ctx: ActionContext, sessionId: string, lock = false) {
  const q = ctx.tx.select().from(treatmentSessions).where(and(eq(treatmentSessions.id, sessionId), eq(treatmentSessions.organizationId, orgOf(ctx)), isNull(treatmentSessions.deletedAt)));
  const [s] = lock ? await q.for('update') : await q;
  if (!s) throw new AppError('not_found', { details: { resource: 'session' } });
  return s;
}

export const getSession = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'sessions.get',
  method: 'GET',
  path: '/sessions/{sessionId}',
  summary: S('Sessão', 'Session', 'Sesión'),
  tags: TAGS,
  permission: 'clinical.session.read',
  scope: ownScope,
  audit: 'read',
  ai: 'read',
  input: z.object({ sessionId: zId() }),
  output: zSession,
  handler: async (ctx, input) => {
    const s = await loadSession(ctx, input.sessionId);
    requireOn(ctx, 'clinical.session.read', s.clinicId, s.professionalId);
    return (await sessionViews(ctx, [s]))[0]!;
  },
});

export const listPatientSessions = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'sessions.by_patient',
  method: 'GET',
  path: '/patients/{patientId}/sessions',
  summary: S('Sessões do paciente', 'Patient sessions', 'Sesiones del paciente'),
  tags: TAGS,
  permission: 'clinical.session.read',
  scope: ownScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ patientId: zId(), ...zPageInput }),
  output: z.object({ items: z.array(zSession), nextCursor: z.string().nullable() }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const p = await loadPatient(ctx, input.patientId);
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const orgWide = ctx.perms!.can('clinical.session.read', { kind: 'organization', orgId: orgOf(ctx) });
    const clinicWide = ctx.tenant.clinicId ? ctx.perms!.can('clinical.session.read', { kind: 'clinic', orgId: orgOf(ctx), clinicId: ctx.tenant.clinicId }) : false;
    const rows = await ctx.tx
      .select()
      .from(treatmentSessions)
      .where(
        and(
          eq(treatmentSessions.patientId, p.id),
          isNull(treatmentSessions.deletedAt),
          orgWide ? undefined : clinicWide ? eq(treatmentSessions.clinicId, ctx.tenant.clinicId!) : eq(treatmentSessions.professionalId, actor.userId),
          cursor ? sql`(${treatmentSessions.startsAt}, ${treatmentSessions.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(treatmentSessions.startsAt), desc(treatmentSessions.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return { items: await sessionViews(ctx, page), nextCursor: rows.length > limit && last ? encodeCursor([iso(last.startsAt), last.id]) : null };
  },
});

function publishAgenda(ctx: ActionContext, s: SessionRow, kind: string) {
  const orgId = orgOf(ctx);
  ctx.afterCommit(() => ctx.services.realtime.publish(clinicChannel(orgId, s.clinicId, 'agenda'), { type: 'session.changed', data: { sessionId: s.id, kind } }));
}

/** Creates a session (from the agenda when an appointment starts, or directly). */
export async function createSessionRow(ctx: ActionContext, v: { clinicId: string; patientId: string; professionalId: string | null; procedureId: string | null; appointmentId: string | null; startsAt: Date; endsAt: Date | null; summary: string | null }) {
  const orgId = orgOf(ctx);
  // Serialise numbering per patient (the unique index is the last line of defence).
  await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`session-number:${v.patientId}`}))`);
  const [{ n } = { n: 0 }] = await ctx.tx
    .select({ n: sql<number>`coalesce(max(${treatmentSessions.number}), 0)::int` })
    .from(treatmentSessions)
    .where(eq(treatmentSessions.patientId, v.patientId));
  let summary = v.summary;
  if (!summary && v.procedureId) {
    const [proc] = await ctx.tx.select({ name: procedures.name }).from(procedures).where(eq(procedures.id, v.procedureId));
    summary = proc?.name ?? null;
  }
  const [row] = await ctx.tx
    .insert(treatmentSessions)
    .values({ id: newId(), organizationId: orgId, clinicId: v.clinicId, patientId: v.patientId, number: n + 1, professionalId: v.professionalId, procedureId: v.procedureId, appointmentId: v.appointmentId, startsAt: v.startsAt, endsAt: v.endsAt, procedureSummary: summary })
    .returning();
  await ctx.tx.update(patients).set({ nextVisitAt: sql`least(coalesce(${patients.nextVisitAt}, ${v.startsAt}), ${v.startsAt})` }).where(and(eq(patients.id, v.patientId), sql`${v.startsAt} > now()`));
  publishAgenda(ctx, row!, 'created');
  return row!;
}

export const createSession = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'sessions.create',
  method: 'POST',
  path: '/sessions',
  summary: S('Abrir sessão de atendimento', 'Open a treatment session', 'Abrir sesión de atención'),
  tags: TAGS,
  permission: 'clinical.session.manage',
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ patientId: zId(), professionalId: zId().nullish(), procedureId: zId().nullish(), startsAt: zIso(), endsAt: zIso().nullish(), procedureSummary: z.string().trim().max(200).nullish() }),
  output: zSession,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const clinicId = clinicOf(ctx);
    const professionalId = input.professionalId ?? actor.userId;
    requireOn(ctx, 'clinical.session.manage', clinicId, professionalId);
    const p = await loadPatient(ctx, input.patientId);
    const row = await createSessionRow(ctx, { clinicId, patientId: p.id, professionalId, procedureId: input.procedureId ?? null, appointmentId: null, startsAt: new Date(input.startsAt), endsAt: input.endsAt ? new Date(input.endsAt) : null, summary: input.procedureSummary ?? null });
    return (await sessionViews(ctx, [row]))[0]!;
  },
});

/** The Clinical Checklist (before, during, after); the clinic's template defines the items. */
const zChecklist = z.object({
  phase: z.enum(['before', 'during', 'after']),
  items: z.array(z.object({ key: z.string().regex(/^[a-z][a-z0-9_]*$/), done: z.boolean(), note: z.string().max(500).nullish() })).max(60),
});

export const updateSessionChecklist = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'sessions.checklist.update',
  method: 'PUT',
  path: '/sessions/{sessionId}/checklist',
  summary: S('Atualizar o Checklist Clínico', 'Update the Clinical Checklist', 'Actualizar el Checklist Clínico'),
  tags: TAGS,
  permission: 'clinical.session.manage',
  scope: ownScope,
  audit: 'mutation',
  ai: 'never',
  input: zChecklist.extend({ sessionId: zId() }),
  output: zSession,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const s = await loadSession(ctx, input.sessionId, true);
    requireOn(ctx, 'clinical.session.manage', s.clinicId, s.professionalId);
    if (s.status === 'cancelled' || s.status === 'no_show') throw new AppError('invalid_state', { details: { status: s.status } });
    const notes = (await openJson<Record<string, unknown>>(ctx.services.crypto, 'treatment_sessions', 'notes', s.id, s.notesCiphertext)) ?? {};
    const phase = { items: input.items.map((i) => ({ ...i, by: actor.userId, at: iso(ctx.services.now()) })) };
    const nextNotes = { ...notes, [`checklist_${input.phase}`]: phase };
    // The done/total summary stays queryable; item notes are encrypted.
    const summary = { ...s.checklist, [input.phase]: { done: input.items.filter((i) => i.done).length, total: input.items.length } };
    const [row] = await ctx.tx
      .update(treatmentSessions)
      .set({ notesCiphertext: sealJson(ctx.services.crypto, 'treatment_sessions', 'notes', s.id, nextNotes), checklist: summary })
      .where(eq(treatmentSessions.id, s.id))
      .returning();
    return (await sessionViews(ctx, [row!]))[0]!;
  },
});

/** Listeners told (in the same transaction) when a session starts or ends, e.g. the Beauty Plan's progress. */
type SessionStatusListener = (ctx: ActionContext, session: SessionRow, previous: SessionRow['status']) => Promise<void>;
const statusListeners: SessionStatusListener[] = [];
export function onSessionStatusChanged(fn: SessionStatusListener): void {
  statusListeners.push(fn);
}

const transitions: Record<string, string[]> = {
  scheduled: ['in_progress', 'cancelled', 'no_show'],
  in_progress: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
  no_show: [],
};

export const setSessionStatus = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'sessions.status',
  method: 'POST',
  path: '/sessions/{sessionId}/status',
  summary: S('Iniciar, concluir ou cancelar a sessão', 'Start, complete or cancel the session', 'Iniciar, concluir o cancelar la sesión'),
  tags: TAGS,
  permission: 'clinical.session.manage',
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ sessionId: zId(), status: z.enum(['in_progress', 'completed', 'cancelled', 'no_show']), reason: z.string().trim().max(300).nullish() }),
  output: zSession,
  handler: async (ctx, input) => {
    const s = await loadSession(ctx, input.sessionId, true);
    requireOn(ctx, 'clinical.session.manage', s.clinicId, s.professionalId);
    if (!transitions[s.status]!.includes(input.status)) throw new AppError('invalid_state', { details: { from: s.status, to: input.status } });
    const now = ctx.services.now();
    const [row] = await ctx.tx
      .update(treatmentSessions)
      .set({ status: input.status, ...(input.status === 'in_progress' ? { startedAt: now } : {}), ...(input.status === 'completed' ? { completedAt: now, endsAt: s.endsAt ?? now } : {}) })
      .where(eq(treatmentSessions.id, s.id))
      .returning();
    if (input.status === 'completed') await ctx.tx.update(patients).set({ lastVisitAt: now }).where(eq(patients.id, s.patientId));
    await ctx.audit({ action: 'sessions.status', targetType: 'treatment_session', targetId: s.id, before: { status: s.status }, after: { status: input.status }, reason: input.reason ?? null });
    for (const fn of statusListeners) await fn(ctx, row!, s.status);
    publishAgenda(ctx, row!, input.status);
    return (await sessionViews(ctx, [row!]))[0]!;
  },
});

const zSafetyLot = z.object({
  id: zId(),
  code: z.string(),
  productName: z.string(),
  remaining: z.object({ value: z.number(), unit: z.enum(['U', 'ml', 'vial']) }),
  expiresOn: z.string(),
  expiresAt: zIso(),
  expiringSoon: z.boolean(),
  location: z.string().nullable(),
});

/**
 * Safety of a session (screen 2, "Segurança desta sessão"): whether it involves a filler (by its
 * procedure or by what the record applies) and the hyaluronidase on hand at the session's unit — lot,
 * quantity and expiry of every usable lot, FEFO order. It is a safety element: anyone who can read the
 * session sees it, even without access to the stock module.
 */
export const getSessionSafety = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'sessions.safety',
  method: 'GET',
  path: '/sessions/{sessionId}/safety',
  summary: S('Segurança da sessão (hialuronidase disponível)', 'Session safety (hyaluronidase on hand)', 'Seguridad de la sesión (hialuronidasa disponible)'),
  tags: TAGS,
  permission: 'clinical.session.read',
  scope: ownScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ sessionId: zId() }),
  output: z.object({
    sessionId: zId(),
    clinicId: zId(),
    filler: z.boolean(),
    hyaluronidase: z.object({ available: z.boolean(), lots: z.array(zSafetyLot), totals: z.array(z.object({ value: z.number(), unit: z.enum(['U', 'ml', 'vial']) })) }),
  }),
  handler: async (ctx, input) => {
    const s = await loadSession(ctx, input.sessionId);
    requireOn(ctx, 'clinical.session.read', s.clinicId, s.professionalId);
    const tz = await clinicTimeZone(ctx.tx, s.clinicId);
    const now = ctx.services.now();
    const today = localDate(now, tz);
    const [proc, applied, lots] = await Promise.all([
      s.procedureId ? ctx.tx.select({ category: procedures.category }).from(procedures).where(eq(procedures.id, s.procedureId)) : Promise.resolve([]),
      ctx.tx
        .select({ n: sql<number>`count(*)::int` })
        .from(recordApplications)
        .innerJoin(clinicalRecords, eq(clinicalRecords.id, recordApplications.recordId))
        .where(and(eq(clinicalRecords.sessionId, s.id), isNull(clinicalRecords.deletedAt), isNull(recordApplications.deletedAt), eq(recordApplications.productKind, 'filler'))),
      ctx.tx
        .select({ lot: stockLots, product: products, location: stockLocations.name })
        .from(stockLots)
        .innerJoin(products, eq(products.id, stockLots.productId))
        .leftJoin(stockLocations, eq(stockLocations.id, stockLots.locationId))
        .where(
          and(
            eq(stockLots.clinicId, s.clinicId),
            isNull(stockLots.deletedAt),
            eq(products.kind, 'hyaluronidase'),
            eq(stockLots.status, 'active'),
            gt(stockLots.quantityRemaining, '0'),
            sql`${stockLots.expiresOn} >= ${today}::date`,
          ),
        )
        .orderBy(asc(stockLots.expiresOn), asc(stockLots.id))
        .limit(50),
    ]);
    const usable = lots
      .map((r) => ({ r, expiresAt: expiryInstant(r.lot.expiresOn, tz) }))
      .filter((x) => x.expiresAt > now)
      .map(({ r, expiresAt }) => ({
        id: r.lot.id,
        code: r.lot.code,
        productName: r.product.name,
        remaining: { value: Math.round(Number(r.lot.quantityRemaining) * 1000) / 1000, unit: r.product.stockUnit },
        expiresOn: r.lot.expiresOn,
        expiresAt: iso(expiresAt),
        expiringSoon: expiresAt.getTime() - now.getTime() <= 60 * 86_400_000,
        location: r.location,
      }));
    const totals = new Map<'U' | 'ml' | 'vial', number>();
    for (const l of usable) totals.set(l.remaining.unit, Math.round(((totals.get(l.remaining.unit) ?? 0) + l.remaining.value) * 1000) / 1000);
    return {
      sessionId: s.id,
      clinicId: s.clinicId,
      filler: proc[0]?.category === 'filler' || (applied[0]?.n ?? 0) > 0,
      hyaluronidase: { available: usable.length > 0, lots: usable, totals: [...totals].map(([unit, value]) => ({ value, unit })) },
    };
  },
});

export const sessionActions = [listClinicSessions, getSession, listPatientSessions, createSession, updateSessionChecklist, setSessionStatus, getSessionSafety];

export { canOn };
