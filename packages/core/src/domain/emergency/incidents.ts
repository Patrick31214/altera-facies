import { createHash } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  emergencyIncidentEvents,
  emergencyIncidents,
  emergencyProtocols,
  emergencyProtocolVersions,
  emergencyReferralContacts,
  encodeCursor,
  memberships,
  newId,
  patients,
  products,
  stockLots,
  storedObjects,
  treatmentSessions,
  type EmergencyDose,
} from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { AppError, isAppError } from '../../errors';
import { clinicChannel } from '../../platform/realtime';
import { fileUrl } from '../uploads';
import { iso, isoOrNull, pageLimit, readCursor, requireActor, S, zId, zIso, zPageInput } from '../shared';
import { openText, sealText } from '../clinical/crypto';
import { patientDisplayName } from '../clinical/patients';
import { canOn, orgOf, wide } from '../clinical/shared';
import { consumeLot, findLotByCode } from '../clinical/stock';
import { callResponders } from './escalation';
import { displayNames } from './people';
import { stepsOut, TAGS, tenantClinicScope, zStepOut } from './shared';

/**
 * Incidents (intercorrências) and their timeline. Both are created on the device with UUIDv7 ids so
 * a professional can work through a protocol with no connection: `PUT /incidents/{id}` is an
 * idempotent upsert and `POST /incidents/{id}/events` accepts each event once (replays are accepted
 * again, never duplicated). A dose given is recorded with product and lot and deducted from stock when
 * possible; when it cannot be (no lot, lot expired), the event is still recorded and says why.
 */
type IncidentRow = typeof emergencyIncidents.$inferSelect;

/** The iPhone app's `IncidentHeader`. */
export const zIncidentHeader = z.object({
  id: zId(),
  sessionId: zId().nullable(),
  patientId: zId().nullable(),
  protocolId: zId(),
  protocolVersion: z.string(),
  startedAt: zIso(),
  context: z.string().nullable(),
});

const CLIENT_KINDS = ['started', 'step_completed', 'step_reopened', 'note', 'photo_attached', 'call_started', 'dose_given', 'ended'] as const;

/** The iPhone app's `IncidentEvent` (the web adds dose, photo and contact details). */
export const zIncidentEventIn = z.object({
  id: zId(),
  incidentId: zId(),
  kind: z.enum(CLIENT_KINDS),
  stepId: z.string().max(80).nullish(),
  occurredAt: zIso(),
  elapsedSeconds: z.number().min(0).max(7 * 24 * 3600),
  note: z.string().trim().max(2000).nullish(),
  recordedBy: zId().nullish(),
  dose: z
    .object({
      productId: zId().nullish(),
      productName: z.string().max(160).nullish(),
      lotId: zId().nullish(),
      lotCode: z.string().max(80).nullish(),
      quantity: z.number().positive().max(100_000),
      unit: z.enum(['U', 'ml', 'vial']),
    })
    .nullish(),
  objectId: zId().nullish(),
  contactId: zId().nullish(),
});

const zEventOut = z.object({
  id: zId(),
  incidentId: zId(),
  kind: z.enum(['started', 'step_completed', 'step_reopened', 'note', 'photo_attached', 'call_started', 'dose_given', 'acknowledged', 'escalated', 'ended']),
  stepId: z.string().nullable(),
  occurredAt: zIso(),
  elapsedSeconds: z.number(),
  note: z.string().nullable(),
  recordedBy: zId().nullable(),
  recordedByName: z.string().nullable(),
  dose: z
    .object({ productId: zId().nullable(), productName: z.string().nullable(), lotId: zId().nullable(), lotCode: z.string().nullable(), quantity: z.number(), unit: z.enum(['U', 'ml', 'vial']), stock: z.enum(['deducted', 'not_deducted']), reason: z.string().nullable() })
    .nullable(),
  photo: z.object({ objectId: zId(), url: z.string().nullable(), expiresAt: zIso().nullable() }).nullable(),
  contact: z.object({ id: zId(), name: z.string(), phone: z.string() }).nullable(),
  source: z.enum(['web', 'ios', 'system']),
  receivedAt: zIso(),
});

const zIncident = zIncidentHeader.extend({
  clinicId: zId(),
  status: z.enum(['open', 'closed']),
  protocol: z.object({ title: z.string(), versionId: zId(), steps: z.array(zStepOut) }),
  patientName: z.string().nullable(),
  startedBy: zId(),
  startedByName: z.string().nullable(),
  acknowledgedAt: zIso().nullable(),
  acknowledgedBy: zId().nullable(),
  acknowledgedByName: z.string().nullable(),
  escalationLevel: z.number().int(),
  closedAt: zIso().nullable(),
  outcome: z.enum(['resolved', 'referred', 'transferred', 'other']).nullable(),
  outcomeNote: z.string().nullable(),
  eventCount: z.number().int(),
  events: z.array(zEventOut),
});

const headerHash = (h: { id: string; sessionId: string | null; patientId: string | null; protocolId: string; protocolVersion: string; startedAt: string; context: string | null }) =>
  createHash('sha256')
    .update(JSON.stringify([h.id, h.sessionId, h.patientId, h.protocolId, h.protocolVersion, new Date(h.startedAt).toISOString(), h.context ?? null]))
    .digest('hex');

async function headerOut(ctx: ActionContext, i: IncidentRow) {
  return {
    id: i.id,
    sessionId: i.sessionId,
    patientId: i.patientId,
    protocolId: i.protocolId,
    protocolVersion: i.protocolVersion,
    startedAt: iso(i.startedAt),
    context: i.contextCiphertext ? await openText(ctx.services.crypto, 'emergency_incidents', 'context', i.id, i.contextCiphertext) : null,
  };
}

/** The incident may be seen by who started it, by responders and by readers of the unit. */
function canSee(ctx: ActionContext, i: IncidentRow): boolean {
  return canOn(ctx, 'emergency.incident.read', i.clinicId, i.startedBy) || canOn(ctx, 'emergency.incident.respond', i.clinicId, null);
}

async function loadIncident(ctx: ActionContext, id: string, lock = false): Promise<IncidentRow> {
  const q = ctx.tx.select().from(emergencyIncidents).where(and(eq(emergencyIncidents.id, id), eq(emergencyIncidents.organizationId, orgOf(ctx)), isNull(emergencyIncidents.deletedAt)));
  const [i] = lock ? await q.for('update') : await q;
  if (!i) throw new AppError('not_found', { details: { resource: 'incident' } });
  return i;
}

async function incidentOut(ctx: ActionContext, i: IncidentRow) {
  const [version] = await ctx.tx.select().from(emergencyProtocolVersions).where(eq(emergencyProtocolVersions.id, i.protocolVersionId));
  const events = await ctx.tx.select().from(emergencyIncidentEvents).where(and(eq(emergencyIncidentEvents.incidentId, i.id), isNull(emergencyIncidentEvents.deletedAt))).orderBy(asc(emergencyIncidentEvents.occurredAt), asc(emergencyIncidentEvents.id));
  const names = await displayNames(ctx.tx, [i.startedBy, i.acknowledgedBy, ...events.map((e) => e.recordedBy)]);
  const objectIds = events.map((e) => e.objectId).filter((x): x is string => !!x);
  const objects = objectIds.length ? await ctx.tx.select().from(storedObjects).where(inArray(storedObjects.id, objectIds)) : [];
  const contactIds = events.map((e) => e.contactId).filter((x): x is string => !!x);
  const contacts = contactIds.length ? await ctx.tx.select().from(emergencyReferralContacts).where(inArray(emergencyReferralContacts.id, contactIds)) : [];
  const showPhotos = canOn(ctx, 'files.incident_photo.read', i.clinicId, null);
  let patientName: string | null = null;
  if (i.patientId) {
    const [p] = await ctx.tx.select().from(patients).where(eq(patients.id, i.patientId));
    if (p) patientName = await patientDisplayName(ctx, p);
  }
  const outEvents = [];
  for (const e of events) {
    const o = e.objectId ? objects.find((x) => x.id === e.objectId) : undefined;
    const link = o && showPhotos ? fileUrl(ctx, o, ['w640.webp', 'w1280.webp']) : null;
    const c = e.contactId ? contacts.find((x) => x.id === e.contactId) : undefined;
    outEvents.push({
      id: e.id,
      incidentId: e.incidentId,
      kind: e.kind,
      stepId: e.stepId,
      occurredAt: iso(e.occurredAt),
      elapsedSeconds: Number(e.elapsedSeconds),
      note: e.noteCiphertext ? await openText(ctx.services.crypto, 'emergency_incident_events', 'note', e.id, e.noteCiphertext) : null,
      recordedBy: e.recordedBy,
      recordedByName: e.recordedBy ? (names.get(e.recordedBy) ?? null) : null,
      dose: e.dose ? { productId: e.dose.productId, productName: e.dose.productName, lotId: e.dose.lotId, lotCode: e.dose.lotCode, quantity: e.dose.quantity, unit: e.dose.unit, stock: e.dose.stock, reason: e.dose.reason ?? null } : null,
      photo: e.objectId ? { objectId: e.objectId, url: link?.url ?? null, expiresAt: link?.expiresAt ?? null } : null,
      contact: c ? { id: c.id, name: c.name, phone: c.phone } : null,
      source: e.source,
      receivedAt: iso(e.receivedAt),
    });
  }
  return {
    ...(await headerOut(ctx, i)),
    clinicId: i.clinicId,
    status: i.status,
    protocol: { title: version?.title ?? '', versionId: i.protocolVersionId, steps: version ? stepsOut(version.steps) : [] },
    patientName,
    startedBy: i.startedBy,
    startedByName: names.get(i.startedBy) ?? null,
    acknowledgedAt: isoOrNull(i.acknowledgedAt),
    acknowledgedBy: i.acknowledgedBy,
    acknowledgedByName: i.acknowledgedBy ? (names.get(i.acknowledgedBy) ?? null) : null,
    escalationLevel: i.escalationLevel,
    closedAt: isoOrNull(i.closedAt),
    outcome: i.outcome,
    outcomeNote: i.outcomeNoteCiphertext ? await openText(ctx.services.crypto, 'emergency_incidents', 'outcome_note', i.id, i.outcomeNoteCiphertext) : null,
    eventCount: i.eventCount,
    events: outEvents,
  };
}

function publish(ctx: ActionContext, i: { organizationId: string; clinicId: string; id: string }, type: string) {
  ctx.afterCommit(() => ctx.services.realtime.publish(clinicChannel(i.organizationId, i.clinicId, 'emergency'), { type, data: { incidentId: i.id } }));
}

export const openIncident = defineAction({
  id: 'emergency.incidents.open',
  method: 'PUT',
  path: '/incidents/{incidentId}',
  summary: S('Registrar o início de uma intercorrência', 'Record the start of an incident', 'Registrar el inicio de un incidente'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'emergency.assist.use',
  scope: tenantClinicScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({
    incidentId: zId(),
    id: zId(),
    sessionId: zId().nullish(),
    patientId: zId().nullish(),
    protocolId: zId(),
    protocolVersion: z.string().regex(/^\d{1,6}$/),
    startedAt: zIso(),
    context: z.string().trim().max(300).nullish(),
  }),
  output: zIncidentHeader,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    if (input.incidentId !== input.id) throw new AppError('validation_failed', { details: { fields: { id: 'path_mismatch' } } });
    const header = { id: input.id, sessionId: input.sessionId ?? null, patientId: input.patientId ?? null, protocolId: input.protocolId, protocolVersion: input.protocolVersion, startedAt: input.startedAt, context: input.context ?? null };
    const hash = headerHash(header);
    // Idempotent upsert: the same header again is the same incident.
    const [existing] = await ctx.tx.select().from(emergencyIncidents).where(eq(emergencyIncidents.id, input.id)).for('update');
    if (existing) {
      if (existing.organizationId !== orgOf(ctx) || existing.headerHash !== hash) throw new AppError('conflict', { details: { resource: 'incident', reason: 'different_header' } });
      return headerOut(ctx, existing);
    }
    const clinicId = ctx.tenant.clinicId!;
    // The protocol may have been archived or superseded since the device cached it: the version used is what counts.
    const [protocol] = await ctx.tx.select().from(emergencyProtocols).where(and(eq(emergencyProtocols.id, input.protocolId), eq(emergencyProtocols.organizationId, orgOf(ctx)), eq(emergencyProtocols.clinicId, clinicId)));
    if (!protocol) throw new AppError('not_found', { details: { resource: 'protocol' } });
    const [version] = await ctx.tx.select().from(emergencyProtocolVersions).where(and(eq(emergencyProtocolVersions.protocolId, protocol.id), eq(emergencyProtocolVersions.number, Number(input.protocolVersion))));
    if (!version || (version.status !== 'approved' && version.status !== 'superseded')) throw new AppError('protocol_not_approved', { details: { protocolId: protocol.id, version: input.protocolVersion } });
    let patientId = header.patientId;
    if (header.sessionId) {
      const [s] = await ctx.tx.select().from(treatmentSessions).where(and(eq(treatmentSessions.id, header.sessionId), eq(treatmentSessions.organizationId, orgOf(ctx))));
      if (!s) throw new AppError('not_found', { details: { resource: 'session' } });
      if (patientId && patientId !== s.patientId) throw new AppError('validation_failed', { details: { fields: { patientId: 'session_mismatch' } } });
      patientId = s.patientId;
    }
    if (patientId) {
      const [p] = await ctx.tx.select({ id: patients.id }).from(patients).where(and(eq(patients.id, patientId), eq(patients.organizationId, orgOf(ctx))));
      if (!p) throw new AppError('not_found', { details: { resource: 'patient' } });
    }
    const startedAt = new Date(header.startedAt);
    if (startedAt.getTime() > ctx.services.now().getTime() + 5 * 60_000) throw new AppError('validation_failed', { details: { fields: { startedAt: 'in_the_future' } } });
    const [row] = await ctx.tx
      .insert(emergencyIncidents)
      .values({
        id: input.id,
        organizationId: orgOf(ctx),
        clinicId,
        protocolId: protocol.id,
        protocolVersionId: version.id,
        protocolVersion: input.protocolVersion,
        patientId,
        sessionId: header.sessionId,
        startedAt,
        startedBy: actor.userId,
        contextCiphertext: header.context ? sealText(ctx.services.crypto, 'emergency_incidents', 'context', input.id, header.context) : null,
        headerHash: hash,
        source: actor.sessionKind === 'mobile' ? 'ios' : 'web',
      })
      .returning();
    await ctx.audit({ action: 'emergency.incidents.open', targetType: 'emergency_incident', targetId: input.id, after: { protocolId: protocol.id, version: version.number, patientId, sessionId: header.sessionId, startedAt: header.startedAt } });
    await callResponders(ctx, row!, 0);
    publish(ctx, row!, 'emergency.incident.opened');
    return headerOut(ctx, row!);
  },
});

/** Records a dose: deducted from the lot when possible, otherwise recorded with the reason. */
async function doseOf(ctx: ActionContext, clinicId: string, eventId: string, d: NonNullable<z.infer<typeof zIncidentEventIn>['dose']>): Promise<{ dose: EmergencyDose; movementId: string | null }> {
  let lot: { lot: typeof stockLots.$inferSelect; product: typeof products.$inferSelect } | undefined;
  if (d.lotId) {
    const [r] = await ctx.tx.select({ lot: stockLots, product: products }).from(stockLots).innerJoin(products, eq(products.id, stockLots.productId)).where(and(eq(stockLots.id, d.lotId), eq(stockLots.clinicId, clinicId)));
    lot = r;
  } else if (d.lotCode) {
    lot = (await findLotByCode(ctx, clinicId, d.lotCode, d.productId ?? null))[0];
  }
  const base = { productId: lot?.product.id ?? d.productId ?? null, productName: lot?.product.name ?? d.productName ?? null, lotId: lot?.lot.id ?? null, lotCode: lot?.lot.code ?? d.lotCode ?? null, quantity: d.quantity, unit: d.unit };
  if (!lot) return { dose: { ...base, stock: 'not_deducted', reason: d.lotId || d.lotCode ? 'lot_not_found' : 'no_lot' }, movementId: null };
  try {
    // A savepoint: a failed deduction never loses the clinical record of the dose.
    const out = await ctx.tx.transaction(async (sp) => consumeLot({ ...ctx, tx: sp }, { lotId: lot.lot.id, productId: lot.product.id, quantity: d.quantity, unit: d.unit, sourceType: 'emergency_dose', sourceId: eventId }));
    return { dose: { ...base, stock: 'deducted', reason: null }, movementId: out.movementId };
  } catch (error) {
    if (!isAppError(error)) throw error;
    return { dose: { ...base, stock: 'not_deducted', reason: error.code }, movementId: null };
  }
}

export const appendEvents = defineAction({
  id: 'emergency.incidents.events.append',
  method: 'POST',
  path: '/incidents/{incidentId}/events',
  summary: S('Registrar eventos da intercorrência', 'Record incident events', 'Registrar eventos del incidente'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'emergency.assist.use',
  scope: tenantClinicScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ incidentId: zId(), events: z.array(zIncidentEventIn).min(1).max(200) }),
  output: z.object({ accepted: z.array(zId()), rejected: z.array(z.object({ id: zId(), code: z.string() })) }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const incident = await loadIncident(ctx, input.incidentId, true);
    if (incident.clinicId !== ctx.tenant.clinicId) throw new AppError('not_found', { details: { resource: 'incident' } });
    const [version] = await ctx.tx.select({ steps: emergencyProtocolVersions.steps }).from(emergencyProtocolVersions).where(eq(emergencyProtocolVersions.id, incident.protocolVersionId));
    const stepIds = new Set((version?.steps ?? []).map((s) => s.id));
    const ids = input.events.map((e) => e.id);
    const known = await ctx.tx.select({ id: emergencyIncidentEvents.id, incidentId: emergencyIncidentEvents.incidentId }).from(emergencyIncidentEvents).where(inArray(emergencyIncidentEvents.id, ids));
    const members = new Set(
      (
        await ctx.tx
          .select({ userId: memberships.userId })
          .from(memberships)
          .where(and(eq(memberships.organizationId, incident.organizationId), isNull(memberships.deletedAt), inArray(memberships.userId, [...new Set(input.events.map((e) => e.recordedBy).filter((x): x is string => !!x))].concat([actor.userId]))))
      ).map((m) => m.userId),
    );
    const accepted: string[] = [];
    const rejected: { id: string; code: string }[] = [];
    let inserted = 0;
    let last: Date | null = incident.lastEventAt;
    let ended: Date | null = null;
    const seen = new Set<string>();
    for (const e of input.events) {
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      const prior = known.find((k) => k.id === e.id);
      if (prior) {
        // A replay of an event already received is accepted again (once only); the same id elsewhere is not.
        if (prior.incidentId === incident.id) accepted.push(e.id);
        else rejected.push({ id: e.id, code: 'conflict' });
        continue;
      }
      if (e.incidentId !== incident.id) {
        rejected.push({ id: e.id, code: 'incident_mismatch' });
        continue;
      }
      if ((e.kind === 'step_completed' || e.kind === 'step_reopened') && (!e.stepId || !stepIds.has(e.stepId))) {
        rejected.push({ id: e.id, code: 'unknown_step' });
        continue;
      }
      if (e.kind === 'dose_given' && !e.dose) {
        rejected.push({ id: e.id, code: 'dose_required' });
        continue;
      }
      let objectId: string | null = null;
      if (e.kind === 'photo_attached' && e.objectId) {
        const [o] = await ctx.tx.select().from(storedObjects).where(and(eq(storedObjects.id, e.objectId), eq(storedObjects.organizationId, incident.organizationId), isNull(storedObjects.deletedAt)));
        if (!o || o.kind !== 'incident_photo') {
          rejected.push({ id: e.id, code: 'photo_not_found' });
          continue;
        }
        if (!o.ownerId || o.ownerType !== 'emergency_incident') await ctx.tx.update(storedObjects).set({ ownerType: 'emergency_incident', ownerId: incident.id }).where(eq(storedObjects.id, o.id));
        objectId = o.id;
      }
      let contactId: string | null = null;
      if (e.contactId) {
        const [c] = await ctx.tx.select({ id: emergencyReferralContacts.id }).from(emergencyReferralContacts).where(and(eq(emergencyReferralContacts.id, e.contactId), eq(emergencyReferralContacts.clinicId, incident.clinicId)));
        contactId = c?.id ?? null;
      }
      const dose = e.kind === 'dose_given' && e.dose ? await doseOf(ctx, incident.clinicId, e.id, e.dose) : null;
      const occurredAt = new Date(e.occurredAt);
      await ctx.tx.insert(emergencyIncidentEvents).values({
        id: e.id,
        incidentId: incident.id,
        organizationId: incident.organizationId,
        kind: e.kind,
        stepId: e.stepId ?? null,
        occurredAt,
        elapsedSeconds: e.elapsedSeconds.toFixed(3),
        noteCiphertext: e.note ? sealText(ctx.services.crypto, 'emergency_incident_events', 'note', e.id, e.note) : null,
        recordedBy: e.recordedBy && members.has(e.recordedBy) ? e.recordedBy : actor.userId,
        receivedBy: actor.userId,
        dose: dose?.dose ?? null,
        stockMovementId: dose?.movementId ?? null,
        objectId,
        contactId,
        source: actor.sessionKind === 'mobile' ? 'ios' : 'web',
      });
      inserted++;
      accepted.push(e.id);
      if (!last || occurredAt > last) last = occurredAt;
      if (e.kind === 'ended') ended = occurredAt;
    }
    if (inserted) {
      await ctx.tx
        .update(emergencyIncidents)
        .set({
          eventCount: sql`${emergencyIncidents.eventCount} + ${inserted}`,
          lastEventAt: last,
          ...(ended && incident.status === 'open' ? { status: 'closed' as const, closedAt: ended, closedBy: actor.userId } : {}),
        })
        .where(eq(emergencyIncidents.id, incident.id));
      publish(ctx, incident, ended ? 'emergency.incident.closed' : 'emergency.incident.events');
    }
    // Clinical notes stay out of the audit log: kinds and counts only.
    await ctx.audit({ action: 'emergency.incidents.events.append', targetType: 'emergency_incident', targetId: incident.id, metadata: { inserted, accepted: accepted.length, rejected, kinds: input.events.map((e) => e.kind) } });
    return { accepted, rejected };
  },
});

const zListItem = z.object({
  id: zId(),
  status: z.enum(['open', 'closed']),
  protocolTitle: z.string(),
  startedAt: zIso(),
  startedByName: z.string().nullable(),
  patientId: zId().nullable(),
  acknowledgedAt: zIso().nullable(),
  closedAt: zIso().nullable(),
  outcome: z.string().nullable(),
  eventCount: z.number().int(),
});

export const listIncidents = defineAction({
  id: 'emergency.incidents.list',
  method: 'GET',
  path: '/emergency/incidents',
  summary: S('Intercorrências da unidade', 'The unit’s incidents', 'Incidentes de la unidad'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'emergency.incident.read',
  scope: (_i, ctx) => ({ kind: 'own', orgId: ctx.tenant.orgId ?? '', clinicId: ctx.tenant.clinicId, ownerUserId: ctx.actor?.userId ?? '' }),
  audit: 'read',
  ai: 'read',
  input: z.object({ status: z.enum(['open', 'closed']).optional(), patientId: zId().optional(), ...zPageInput }),
  output: z.object({ items: z.array(zListItem), nextCursor: z.string().nullable() }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const clinicId = ctx.tenant.clinicId!;
    const all = wide(ctx, 'emergency.incident.read', clinicId) || wide(ctx, 'emergency.incident.respond', clinicId);
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const rows = await ctx.tx
      .select({ i: emergencyIncidents, title: emergencyProtocolVersions.title })
      .from(emergencyIncidents)
      .innerJoin(emergencyProtocolVersions, eq(emergencyProtocolVersions.id, emergencyIncidents.protocolVersionId))
      .where(
        and(
          eq(emergencyIncidents.clinicId, clinicId),
          isNull(emergencyIncidents.deletedAt),
          all ? undefined : eq(emergencyIncidents.startedBy, actor.userId),
          input.status ? eq(emergencyIncidents.status, input.status) : undefined,
          input.patientId ? eq(emergencyIncidents.patientId, input.patientId) : undefined,
          cursor ? sql`(${emergencyIncidents.startedAt}, ${emergencyIncidents.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(emergencyIncidents.startedAt), desc(emergencyIncidents.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const names = await displayNames(ctx.tx, page.map((r) => r.i.startedBy));
    const last = page[page.length - 1];
    return {
      items: page.map(({ i, title }) => ({
        id: i.id,
        status: i.status,
        protocolTitle: title,
        startedAt: iso(i.startedAt),
        startedByName: names.get(i.startedBy) ?? null,
        patientId: i.patientId,
        acknowledgedAt: isoOrNull(i.acknowledgedAt),
        closedAt: isoOrNull(i.closedAt),
        outcome: i.outcome,
        eventCount: i.eventCount,
      })),
      nextCursor: rows.length > limit && last ? encodeCursor([iso(last.i.startedAt), last.i.id]) : null,
    };
  },
});

const ownOrUnit = (_i: unknown, ctx: Pick<ActionContext, 'tenant' | 'actor'>) => ({ kind: 'own' as const, orgId: ctx.tenant.orgId ?? '', clinicId: ctx.tenant.clinicId, ownerUserId: ctx.actor?.userId ?? '' });

export const getIncident = defineAction({
  id: 'emergency.incidents.get',
  method: 'GET',
  path: '/emergency/incidents/{incidentId}',
  summary: S('Intercorrência e linha do tempo', 'Incident and timeline', 'Incidente y línea de tiempo'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'emergency.assist.use',
  scope: ownOrUnit,
  audit: 'read',
  ai: 'read',
  input: z.object({ incidentId: zId() }),
  output: zIncident,
  handler: async (ctx, input) => {
    const i = await loadIncident(ctx, input.incidentId);
    if (!canSee(ctx, i)) throw new AppError('permission_denied', { details: { permission: 'emergency.incident.read' } });
    return incidentOut(ctx, i);
  },
});

export const acknowledgeIncident = defineAction({
  id: 'emergency.incidents.acknowledge',
  method: 'POST',
  path: '/emergency/incidents/{incidentId}/acknowledge',
  summary: S('Assumir o atendimento da intercorrência', 'Take over the incident', 'Asumir la atención del incidente'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'emergency.incident.respond',
  scope: tenantClinicScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ incidentId: zId(), eventId: zId().optional() }),
  output: zIncident,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const i = await loadIncident(ctx, input.incidentId, true);
    if (i.clinicId !== ctx.tenant.clinicId) throw new AppError('not_found', { details: { resource: 'incident' } });
    if (i.acknowledgedAt || i.status !== 'open') return incidentOut(ctx, i);
    const now = ctx.services.now();
    const [row] = await ctx.tx.update(emergencyIncidents).set({ acknowledgedAt: now, acknowledgedBy: actor.userId }).where(eq(emergencyIncidents.id, i.id)).returning();
    await ctx.tx.insert(emergencyIncidentEvents).values({
      id: input.eventId ?? newId(),
      incidentId: i.id,
      organizationId: i.organizationId,
      kind: 'acknowledged',
      occurredAt: now,
      elapsedSeconds: Math.max(0, (now.getTime() - i.startedAt.getTime()) / 1000).toFixed(3),
      recordedBy: actor.userId,
      receivedBy: actor.userId,
      source: actor.sessionKind === 'mobile' ? 'ios' : 'web',
    });
    await ctx.tx.update(emergencyIncidents).set({ eventCount: sql`${emergencyIncidents.eventCount} + 1`, lastEventAt: now }).where(eq(emergencyIncidents.id, i.id));
    publish(ctx, i, 'emergency.incident.acknowledged');
    return incidentOut(ctx, { ...row!, eventCount: row!.eventCount + 1 });
  },
});

export const closeIncident = defineAction({
  id: 'emergency.incidents.close',
  method: 'POST',
  path: '/emergency/incidents/{incidentId}/close',
  summary: S('Encerrar a intercorrência', 'Close the incident', 'Cerrar el incidente'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'emergency.assist.use',
  scope: tenantClinicScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ incidentId: zId(), outcome: z.enum(['resolved', 'referred', 'transferred', 'other']), note: z.string().trim().max(2000).nullish() }),
  output: zIncident,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const i = await loadIncident(ctx, input.incidentId, true);
    if (i.clinicId !== ctx.tenant.clinicId) throw new AppError('not_found', { details: { resource: 'incident' } });
    if (i.startedBy !== actor.userId && !canOn(ctx, 'emergency.incident.respond', i.clinicId, null)) throw new AppError('permission_denied', { details: { permission: 'emergency.incident.respond' } });
    const now = ctx.services.now();
    const [row] = await ctx.tx
      .update(emergencyIncidents)
      .set({
        status: 'closed',
        closedAt: i.closedAt ?? now,
        closedBy: i.closedBy ?? actor.userId,
        outcome: input.outcome,
        outcomeNoteCiphertext: input.note ? sealText(ctx.services.crypto, 'emergency_incidents', 'outcome_note', i.id, input.note) : i.outcomeNoteCiphertext,
      })
      .where(eq(emergencyIncidents.id, i.id))
      .returning();
    await ctx.audit({ action: 'emergency.incidents.close', targetType: 'emergency_incident', targetId: i.id, before: { status: i.status, outcome: i.outcome }, after: { status: 'closed', outcome: input.outcome } });
    publish(ctx, i, 'emergency.incident.closed');
    return incidentOut(ctx, row!);
  },
});

export const incidentActions = [openIncident, appendEvents, listIncidents, getIncident, acknowledgeIncident, closeIncident];
