import { and, count, desc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { encodeCursor, lgpdExports, lgpdRequests, lgpdSettings, newId, patientConsents, patients, portalLinks, storedObjects, users } from '@af/db';
import { defineAction } from '../../actions/define';
import { enterPatientTenant } from '../../actions/executor';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { L } from '../../i18n/index';
import { signFileUrl } from '../../platform/signed-urls';
import { openJson, sealJson, sealText } from '../clinical/crypto';
import { addContact, consentPurposes, patientDetail, patientDisplayName, removeContact, revokeConsentRow, updatePatient } from '../clinical/patients';
import { canOn, loadPatient, orgOf, unitScope, wide } from '../clinical/shared';
import { ingestBytes, mediaPipeline } from '../messaging/media';
import { revokeLinksForConsent } from '../passport/links';
import { requirePatient } from '../portal/sessions';
import { S, iso, pageLimit, readCursor, requireActor, zId, zIso, zPageInput, zReason } from '../shared';
import { LGPD_PERMS as PERM } from './permissions';
import { LGPD_KINDS, LGPD_LEGAL_BASES, LGPD_POLICY, LGPD_SECTIONS, consentRevocableInPortal, dueAfter, isOpenStatus, moveProblem, rejectionProblem } from './policy';
import {
  KIND_TEXT,
  deciders,
  notifyPatient,
  notifyStaff,
  requestsOut,
  settingsOf,
  staffRequestsOut,
  zRequest,
  zSettings,
  zStaffRequest,
  type RequestRow,
} from './store';

/**
 * LGPD data subject requests (art. 18): a copy of the data (export, built by a job), correction
 * of incomplete or wrong data, and deletion/anonymisation. The patient asks in the portal; staff
 * may register a request received at the desk. Corrections are applied through the normal
 * patient actions (with the before/after values kept encrypted with the request); deletions are
 * decided by the clinic with their legal basis — clinical records must be kept (CFM 1.821/2007,
 * Lei 13.787/2018), so the record is archived (restorable, law 3) and every revocable consent
 * ends, but nothing is hard-deleted. Every request has a deadline (at most 15 days).
 */
const TAGS = ['lgpd'];
type PatientRow = typeof patients.$inferSelect;

// ── Shared ───────────────────────────────────────────────────────────────────────────
export async function loadRequest(ctx: ActionContext, id: string, lock = false): Promise<RequestRow> {
  const q = ctx.tx.select().from(lgpdRequests).where(and(eq(lgpdRequests.id, id), isNull(lgpdRequests.deletedAt)));
  const [r] = lock ? await q.for('update') : await q;
  if (!r) throw new AppError('not_found', { details: { resource: 'lgpd_request' } });
  return r;
}

/** Holders over the request's unit, or over the whole organization (requests without a unit). */
function canOnRequest(ctx: ActionContext, key: string, r: Pick<RequestRow, 'clinicId'>): boolean {
  return wide(ctx, key, null) || (!!r.clinicId && wide(ctx, key, r.clinicId));
}
export function requireOnRequest(ctx: ActionContext, key: string, r: Pick<RequestRow, 'clinicId'>): void {
  if (!canOnRequest(ctx, key, r)) throw new AppError('permission_denied', { details: { permission: key } });
}

function assertMove(r: RequestRow) {
  const problem = moveProblem(r);
  if (problem) throw new AppError('invalid_state', { details: { reason: problem, status: r.status } });
}

const zDetails = z.string().trim().max(4000);

interface NewRequest {
  readonly kind: (typeof LGPD_KINDS)[number];
  readonly section?: (typeof LGPD_SECTIONS)[number] | null | undefined;
  readonly details?: string | null | undefined;
  readonly attachmentObjectId?: string | null | undefined;
  readonly source: 'portal' | 'staff';
  readonly accountId: string | null;
  readonly userId: string | null;
  readonly staffReason: string | null;
  readonly clinicId: string | null;
}

async function createRequest(ctx: ActionContext, p: PatientRow, v: NewRequest): Promise<RequestRow> {
  if (v.kind === 'correction' && (!v.section || !v.details || v.details.length < 5)) throw new AppError('validation_failed', { details: { fields: { [v.section ? 'details' : 'section']: 'required' } } });
  if (v.kind !== 'correction' && v.section) throw new AppError('validation_failed', { details: { fields: { section: 'only_for_corrections' } } });
  const [{ n } = { n: 0 }] = await ctx.tx
    .select({ n: count() })
    .from(lgpdRequests)
    .where(and(eq(lgpdRequests.patientId, p.id), eq(lgpdRequests.kind, v.kind), inArray(lgpdRequests.status, ['open', 'in_review']), isNull(lgpdRequests.deletedAt)));
  if (n >= LGPD_POLICY.maxOpenPerKind) throw new AppError('conflict', { details: { reason: 'too_many_open_requests', max: LGPD_POLICY.maxOpenPerKind } });
  if (v.attachmentObjectId) {
    const [o] = await ctx.tx.select({ id: storedObjects.id, status: storedObjects.status }).from(storedObjects).where(and(eq(storedObjects.id, v.attachmentObjectId), eq(storedObjects.patientId, p.id), eq(storedObjects.kind, 'clinical_document'), isNull(storedObjects.deletedAt)));
    if (!o || o.status !== 'available') throw new AppError('validation_failed', { details: { fields: { attachmentId: 'not_available' } } });
  }
  const settings = await settingsOf(ctx.tx, p.organizationId);
  const now = ctx.services.now();
  const id = newId();
  const [row] = await ctx.tx
    .insert(lgpdRequests)
    .values({
      id,
      organizationId: p.organizationId,
      clinicId: v.clinicId ?? p.primaryClinicId,
      patientId: p.id,
      kind: v.kind,
      // An export is handled by its job at once; the others wait for a person.
      status: v.kind === 'export' ? 'in_review' : 'open',
      source: v.source,
      requestedByAccount: v.accountId,
      requestedByUser: v.userId,
      staffReason: v.staffReason,
      section: v.section ?? null,
      detailsCiphertext: v.details ? sealText(ctx.services.crypto, 'lgpd_requests', 'details', id, v.details) : null,
      attachmentObjectId: v.attachmentObjectId ?? null,
      dueAt: dueAfter(now, settings.responseDays),
    })
    .returning();
  if (v.kind === 'export') {
    const exportId = newId();
    await ctx.tx.insert(lgpdExports).values({ id: exportId, organizationId: p.organizationId, requestId: id, patientId: p.id });
    ctx.afterCommit(async () => {
      await ctx.services.jobs.enqueue('lgpd.export_build', { exportId });
    });
  } else {
    await notifyStaff(ctx, row!, await deciders(ctx.services, p.organizationId, row!.clinicId), {
      title: L('Novo pedido de {kind} (LGPD)', 'New {kind} request (LGPD)', 'Nueva solicitud de {kind} (LGPD)'),
      params: { kind: KIND_TEXT[v.kind]['pt-BR'] },
      source: 'lgpd_request_new',
    });
  }
  await ctx.audit({
    action: v.source === 'portal' ? 'lgpd.portal.requests.create' : 'lgpd.requests.create',
    organizationId: p.organizationId,
    clinicId: row!.clinicId,
    targetType: 'lgpd_request',
    targetId: id,
    reason: v.staffReason,
    after: { patientId: p.id, kind: v.kind, section: v.section ?? null, attachment: !!v.attachmentObjectId, dueAt: iso(row!.dueAt) },
  });
  return row!;
}

// ── Clinic side ──────────────────────────────────────────────────────────────────────
const staff = { tags: TAGS, auth: 'session' as const, tenant: 'organization' as const, scope: unitScope };
const patientNameOf = (ctx: ActionContext) => (p: PatientRow) => patientDisplayName(ctx, p);

export const listRequests = defineAction({
  ...staff,
  id: 'lgpd.requests.list',
  method: 'GET',
  path: '/lgpd/requests',
  summary: S('Pedidos de privacidade (LGPD)', 'Privacy requests (LGPD)', 'Solicitudes de privacidad (LGPD)'),
  permission: PERM.REQUEST_READ,
  audit: 'none',
  ai: 'read',
  input: z.object({
    status: z.enum(['open', 'closed', 'all']).default('open'),
    kind: z.enum(LGPD_KINDS).optional(),
    assigned: z.enum(['me', 'nobody', 'anyone']).default('anyone'),
    overdue: z.boolean().optional(),
    patientId: zId().optional(),
    ...zPageInput,
  }),
  output: z.object({ items: z.array(zStaffRequest), nextCursor: z.string().nullable(), counts: z.object({ open: z.number().int(), overdue: z.number().int(), mine: z.number().int() }) }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const orgId = orgOf(ctx);
    const now = ctx.services.now();
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    // Unit holders see their unit's requests; organization holders see all.
    const unitFilter = wide(ctx, PERM.REQUEST_READ, null) ? undefined : eq(lgpdRequests.clinicId, ctx.tenant.clinicId ?? '00000000-0000-0000-0000-000000000000');
    const open = inArray(lgpdRequests.status, ['open', 'in_review']);
    const base = and(eq(lgpdRequests.organizationId, orgId), isNull(lgpdRequests.deletedAt), unitFilter, input.patientId ? eq(lgpdRequests.patientId, input.patientId) : undefined);
    const rows = await ctx.tx
      .select()
      .from(lgpdRequests)
      .where(
        and(
          base,
          input.status === 'open' ? open : input.status === 'closed' ? inArray(lgpdRequests.status, ['completed', 'rejected', 'cancelled']) : undefined,
          input.kind ? eq(lgpdRequests.kind, input.kind) : undefined,
          input.assigned === 'me' ? eq(lgpdRequests.assignedTo, actor.userId) : input.assigned === 'nobody' ? isNull(lgpdRequests.assignedTo) : undefined,
          input.overdue ? and(open, lt(lgpdRequests.dueAt, now)) : undefined,
          // Open work is ordered by deadline; history by date.
          cursor ? sql`(${input.status === 'open' ? lgpdRequests.dueAt : lgpdRequests.createdAt}, ${lgpdRequests.id}) ${input.status === 'open' ? sql`>` : sql`<`} (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
        ),
      )
      .orderBy(...(input.status === 'open' ? [lgpdRequests.dueAt, lgpdRequests.id] : [desc(lgpdRequests.createdAt), desc(lgpdRequests.id)]))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const [c] = await ctx.tx
      .select({
        open: sql<number>`count(*) filter (where ${open})::int`,
        overdue: sql<number>`count(*) filter (where ${open} and ${lgpdRequests.dueAt} < ${now})::int`,
        mine: sql<number>`count(*) filter (where ${open} and ${lgpdRequests.assignedTo} = ${actor.userId})::int`,
      })
      .from(lgpdRequests)
      .where(base);
    return {
      items: await staffRequestsOut(ctx, page, patientNameOf(ctx)),
      nextCursor: rows.length > limit && last ? encodeCursor([iso(input.status === 'open' ? last.dueAt : last.createdAt), last.id]) : null,
      counts: c ?? { open: 0, overdue: 0, mine: 0 },
    };
  },
});

const zCurrent = z.object({
  fullName: z.string(),
  socialName: z.string().nullable(),
  birthDate: z.string().nullable(),
  address: z.record(z.string(), z.unknown()).nullable(),
  contacts: z.array(z.object({ id: zId(), kind: z.enum(['phone', 'email']), value: z.string().nullable(), isPrimary: z.boolean() })),
});

export const getRequest = defineAction({
  ...staff,
  id: 'lgpd.requests.get',
  method: 'GET',
  path: '/lgpd/requests/{requestId}',
  summary: S('Pedido de privacidade', 'Privacy request', 'Solicitud de privacidad'),
  permission: PERM.REQUEST_READ,
  audit: 'read',
  ai: 'read',
  input: z.object({ requestId: zId() }),
  output: z.object({
    request: zStaffRequest,
    attachmentUrl: z.string().nullable(),
    /** The record's current values, to compare with the requested correction. */
    current: zCurrent.nullable(),
    /** What a decided correction changed (encrypted with the request). */
    applied: z.object({ before: z.record(z.string(), z.unknown()), after: z.record(z.string(), z.unknown()) }).nullable(),
    canDecide: z.boolean(),
  }),
  handler: async (ctx, input) => {
    const r = await loadRequest(ctx, input.requestId);
    requireOnRequest(ctx, PERM.REQUEST_READ, r);
    const p = await loadPatient(ctx, r.patientId, { includeArchived: true });
    const [request] = await staffRequestsOut(ctx, [r], patientNameOf(ctx));
    const now = ctx.services.now();
    // The attachment is part of the request: whoever reads the request reads what the patient sent with it.
    const attachmentUrl = r.attachmentObjectId ? signFileUrl(ctx.services.config.secretKey, r.attachmentObjectId, 'original', now).url : null;
    let current: z.input<typeof zCurrent> | null = null;
    if (r.kind === 'correction' && ['identity', 'contact', 'address'].includes(r.section ?? '') && canOn(ctx, 'patients.contact.read', p.primaryClinicId ?? r.clinicId, p.responsibleProfessionalId)) {
      const d = await patientDetail(ctx, p);
      current = { fullName: d.fullName, socialName: d.socialName, birthDate: d.birthDate, address: d.address as Record<string, unknown> | null, contacts: d.contacts.map((c) => ({ id: c.id, kind: c.kind, value: c.value, isPrimary: c.isPrimary })) };
    }
    const applied = await openJson<{ before: Record<string, unknown>; after: Record<string, unknown> }>(ctx.services.crypto, 'lgpd_requests', 'applied', r.id, r.appliedCiphertext);
    await ctx.audit({ action: 'lgpd.requests.get', targetType: 'lgpd_request', targetId: r.id, metadata: { patientId: r.patientId } });
    return { request: request!, attachmentUrl, current, applied, canDecide: canOnRequest(ctx, PERM.REQUEST_DECIDE, r) && isOpenStatus(r.status) && r.kind !== 'export' };
  },
});

export const createRequestByStaff = defineAction({
  ...staff,
  id: 'lgpd.requests.create',
  method: 'POST',
  path: '/patients/{patientId}/lgpd/requests',
  summary: S('Registrar pedido de privacidade do paciente', 'Register a patient’s privacy request', 'Registrar una solicitud de privacidad del paciente'),
  permission: PERM.REQUEST_CREATE,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 201,
  input: z.object({ patientId: zId(), kind: z.enum(LGPD_KINDS), section: z.enum(LGPD_SECTIONS).nullish(), details: zDetails.nullish(), reason: zReason() }),
  output: zStaffRequest,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const p = await loadPatient(ctx, input.patientId);
    const clinicId = p.primaryClinicId ?? ctx.tenant.clinicId;
    if (!canOnRequest(ctx, PERM.REQUEST_CREATE, { clinicId })) throw new AppError('permission_denied', { details: { permission: PERM.REQUEST_CREATE } });
    const row = await createRequest(ctx, p, { ...input, source: 'staff', accountId: null, userId: actor.userId, staffReason: input.reason, clinicId });
    return (await staffRequestsOut(ctx, [row], patientNameOf(ctx)))[0]!;
  },
});

/** The people a request can be assigned to: whoever may decide it in its unit. */
export const requestAssignees = defineAction({
  ...staff,
  id: 'lgpd.requests.assignees',
  method: 'GET',
  path: '/lgpd/requests/{requestId}/assignees',
  summary: S('Quem pode decidir o pedido de privacidade', 'Who can decide the privacy request', 'Quién puede decidir la solicitud de privacidad'),
  permission: PERM.REQUEST_DECIDE,
  audit: 'none',
  ai: 'read',
  input: z.object({ requestId: zId() }),
  output: z.object({ items: z.array(z.object({ id: zId(), name: z.string() })) }),
  handler: async (ctx, input) => {
    const r = await loadRequest(ctx, input.requestId);
    requireOnRequest(ctx, PERM.REQUEST_DECIDE, r);
    const ids = await deciders(ctx.services, r.organizationId, r.clinicId);
    if (!ids.length) return { items: [] };
    const rows = await ctx.tx.select({ id: users.id, name: users.displayName }).from(users).where(and(inArray(users.id, ids), eq(users.status, 'active')));
    return { items: rows.sort((a, b) => a.name.localeCompare(b.name)) };
  },
});

export const assignRequest = defineAction({
  ...staff,
  id: 'lgpd.requests.assign',
  method: 'POST',
  path: '/lgpd/requests/{requestId}/assign',
  summary: S('Atribuir pedido de privacidade', 'Assign a privacy request', 'Asignar una solicitud de privacidad'),
  permission: PERM.REQUEST_DECIDE,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ requestId: zId(), userId: zId().nullable() }),
  output: zStaffRequest,
  handler: async (ctx, input) => {
    const r = await loadRequest(ctx, input.requestId, true);
    requireOnRequest(ctx, PERM.REQUEST_DECIDE, r);
    assertMove(r);
    if (input.userId && !(await deciders(ctx.services, r.organizationId, r.clinicId)).includes(input.userId)) throw new AppError('validation_failed', { details: { fields: { userId: 'cannot_decide' } } });
    const now = ctx.services.now();
    const [row] = await ctx.tx
      .update(lgpdRequests)
      .set({ assignedTo: input.userId, assignedAt: input.userId ? now : null, status: 'in_review' })
      .where(eq(lgpdRequests.id, r.id))
      .returning();
    if (input.userId && input.userId !== ctx.actor?.userId)
      await notifyStaff(ctx, row!, [input.userId], { title: L('Pedido de {kind} atribuído a você', '{kind} request assigned to you', 'Solicitud de {kind} asignada a ti'), params: { kind: KIND_TEXT[r.kind]['pt-BR'] }, source: `lgpd_request_assigned:${now.getTime()}` });
    if (r.status === 'open') await notifyPatient(ctx, row!, 'in_review');
    await ctx.audit({ action: 'lgpd.requests.assign', targetType: 'lgpd_request', targetId: r.id, before: { assignedTo: r.assignedTo, status: r.status }, after: { assignedTo: input.userId, status: 'in_review' } });
    return (await staffRequestsOut(ctx, [row!], patientNameOf(ctx)))[0]!;
  },
});

const zPatientPatch = updatePatient.input.omit({ patientId: true, primaryClinicId: true, responsibleProfessionalId: true, status: true, preferredLocale: true, country: true }).strict();
const zChanges = z.object({
  patient: zPatientPatch.optional(),
  addContacts: z.array(addContact.input.omit({ patientId: true })).max(5).optional(),
  removeContactIds: z.array(zId()).max(10).optional(),
});

/** Applies a correction through the normal patient actions; returns the changed fields with before/after. */
async function applyCorrection(ctx: ActionContext, p: PatientRow, changes: z.output<typeof zChanges>, reason: string) {
  const clinicId = p.primaryClinicId ?? ctx.tenant.clinicId;
  if (!wide(ctx, 'patients.patient.update', clinicId)) throw new AppError('permission_denied', { details: { permission: 'patients.patient.update' } });
  const before = await patientDetail(ctx, p);
  const fields: string[] = [];
  const b: Record<string, unknown> = {};
  const a: Record<string, unknown> = {};
  const patch = changes.patient ?? {};
  const keys = Object.keys(patch);
  if (keys.length) {
    const after = await updatePatient.handler(ctx, { patientId: p.id, ...patch } as z.output<typeof updatePatient.input>);
    for (const k of keys) {
      fields.push(k);
      b[k] = (before as Record<string, unknown>)[k] ?? null;
      a[k] = (after as Record<string, unknown>)[k] ?? null;
    }
  }
  const removed = changes.removeContactIds ?? [];
  for (const contactId of removed) await removeContact.handler(ctx, { patientId: p.id, contactId, reason });
  if (removed.length) {
    fields.push('contacts.remove');
    b['contacts.remove'] = removed.map((id) => before.contacts.find((c) => c.id === id) ?? { id });
    a['contacts.remove'] = [];
  }
  const added = changes.addContacts ?? [];
  for (const c of added) await addContact.handler(ctx, { patientId: p.id, ...c });
  if (added.length) {
    fields.push('contacts.add');
    b['contacts.add'] = [];
    a['contacts.add'] = added.map((c) => ({ kind: c.kind, value: c.value }));
  }
  return { fields, before: b, after: a };
}

export const acceptRequest = defineAction({
  ...staff,
  id: 'lgpd.requests.accept',
  method: 'POST',
  path: '/lgpd/requests/{requestId}/accept',
  summary: S('Atender pedido de privacidade', 'Fulfil a privacy request', 'Atender una solicitud de privacidad'),
  permission: PERM.REQUEST_DECIDE,
  audit: 'mutation',
  // Changes personal data: a person confirms it.
  ai: 'never',
  successStatus: 200,
  input: z.object({
    requestId: zId(),
    /** What the patient reads: what was done. */
    response: z.string().trim().min(3).max(2000),
    /** Corrections: the changes, applied through the patient actions. */
    changes: zChanges.optional(),
    /** Deletion: what is kept and on what ground (clinical records are kept by law). */
    legalBasis: z.enum(LGPD_LEGAL_BASES).optional(),
    deletion: z.object({ revokeConsents: z.boolean(), archivePatient: z.boolean() }).optional(),
  }),
  output: zStaffRequest,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const r = await loadRequest(ctx, input.requestId, true);
    requireOnRequest(ctx, PERM.REQUEST_DECIDE, r);
    assertMove(r);
    const p = await loadPatient(ctx, r.patientId, { includeArchived: true, lock: true });
    const now = ctx.services.now();
    let applied: { fields: string[]; before: Record<string, unknown>; after: Record<string, unknown> } = { fields: [], before: {}, after: {} };
    if (r.kind === 'correction') {
      if (input.deletion) throw new AppError('validation_failed', { details: { fields: { deletion: 'only_for_deletions' } } });
      if (p.deletedAt) throw new AppError('invalid_state', { details: { reason: 'patient_archived' } });
      if (input.changes) applied = await applyCorrection(ctx, p, input.changes, `LGPD: ${input.response}`.slice(0, 500));
    } else {
      if (input.changes) throw new AppError('validation_failed', { details: { fields: { changes: 'only_for_corrections' } } });
      if (!input.legalBasis || !input.deletion) throw new AppError('validation_failed', { details: { fields: { [input.legalBasis ? 'deletion' : 'legalBasis']: 'required' } } });
      applied = await applyDeletion(ctx, p, input.deletion, input.response);
    }
    const [row] = await ctx.tx
      .update(lgpdRequests)
      .set({
        status: 'completed',
        decidedAt: now,
        decidedBy: actor.userId,
        decisionCiphertext: sealText(ctx.services.crypto, 'lgpd_requests', 'decision', r.id, input.response),
        legalBasis: input.legalBasis ?? null,
        appliedFields: applied.fields,
        appliedCiphertext: applied.fields.length ? sealJson(ctx.services.crypto, 'lgpd_requests', 'applied', r.id, { before: applied.before, after: applied.after }) : null,
        assignedTo: r.assignedTo ?? actor.userId,
        assignedAt: r.assignedAt ?? now,
      })
      .where(eq(lgpdRequests.id, r.id))
      .returning();
    await notifyPatient(ctx, row!, 'completed');
    // Values stay encrypted with the request; the log keeps which fields changed.
    await ctx.audit({ action: 'lgpd.requests.accept', targetType: 'lgpd_request', targetId: r.id, before: { status: r.status }, after: { status: 'completed', legalBasis: input.legalBasis ?? null, fields: applied.fields }, metadata: { patientId: r.patientId, kind: r.kind } });
    return (await staffRequestsOut(ctx, [row!], patientNameOf(ctx)))[0]!;
  },
});

/** Deletion: every revocable consent ends, Passport links stop, and the record may be archived (restorable). */
async function applyDeletion(ctx: ActionContext, p: PatientRow, d: { revokeConsents: boolean; archivePatient: boolean }, response: string) {
  const fields: string[] = [];
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  const reason = `LGPD: ${response}`.slice(0, 500);
  if (d.revokeConsents) {
    const active = await ctx.tx.select().from(patientConsents).where(and(eq(patientConsents.patientId, p.id), isNull(patientConsents.revokedAt), isNull(patientConsents.deletedAt)));
    const revocable = active.filter((c) => consentRevocableInPortal(c.purpose));
    if (revocable.length && !canOn(ctx, 'patients.consent.revoke', p.primaryClinicId ?? ctx.tenant.clinicId, p.responsibleProfessionalId)) throw new AppError('permission_denied', { details: { permission: 'patients.consent.revoke' } });
    for (const c of revocable) await revokeConsentRow(ctx, p.id, c.id, { reason, revokedBy: ctx.actor?.userId ?? null });
    const links = await revokeLinksForConsent(ctx, p.id, reason);
    fields.push('consents');
    before.consents = revocable.map((c) => c.purpose);
    after.consents = [];
    after.passportLinksRevoked = links;
  }
  if (d.archivePatient && !p.deletedAt) {
    if (!wide(ctx, 'patients.patient.archive', p.primaryClinicId ?? ctx.tenant.clinicId)) throw new AppError('permission_denied', { details: { permission: 'patients.patient.archive' } });
    await ctx.tx.update(patients).set({ deletedAt: ctx.services.now(), deletedBy: ctx.actor?.userId ?? null, deletionReason: reason }).where(eq(patients.id, p.id));
    await ctx.audit({ action: 'patients.archive', targetType: 'patient', targetId: p.id, reason });
    fields.push('archived');
    before.archived = false;
    after.archived = true;
  }
  return { fields, before, after };
}

export const rejectRequest = defineAction({
  ...staff,
  id: 'lgpd.requests.reject',
  method: 'POST',
  path: '/lgpd/requests/{requestId}/reject',
  summary: S('Recusar pedido de privacidade com base legal', 'Reject a privacy request with its legal basis', 'Rechazar una solicitud de privacidad con base legal'),
  permission: PERM.REQUEST_DECIDE,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ requestId: zId(), response: z.string().trim().min(10).max(2000), legalBasis: z.enum(LGPD_LEGAL_BASES) }),
  output: zStaffRequest,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const r = await loadRequest(ctx, input.requestId, true);
    requireOnRequest(ctx, PERM.REQUEST_DECIDE, r);
    assertMove(r);
    const problem = rejectionProblem(r.kind, input.legalBasis);
    if (problem) throw new AppError('validation_failed', { details: { fields: { legalBasis: problem } } });
    const now = ctx.services.now();
    const [row] = await ctx.tx
      .update(lgpdRequests)
      .set({ status: 'rejected', decidedAt: now, decidedBy: actor.userId, decisionCiphertext: sealText(ctx.services.crypto, 'lgpd_requests', 'decision', r.id, input.response), legalBasis: input.legalBasis, assignedTo: r.assignedTo ?? actor.userId, assignedAt: r.assignedAt ?? now })
      .where(eq(lgpdRequests.id, r.id))
      .returning();
    await notifyPatient(ctx, row!, 'rejected');
    await ctx.audit({ action: 'lgpd.requests.reject', targetType: 'lgpd_request', targetId: r.id, before: { status: r.status }, after: { status: 'rejected', legalBasis: input.legalBasis }, metadata: { patientId: r.patientId, kind: r.kind } });
    return (await staffRequestsOut(ctx, [row!], patientNameOf(ctx)))[0]!;
  },
});

// ── Settings (the data protection officer shown to patients) ─────────────────────────
export const getLgpdSettings = defineAction({
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  scope: unitScope,
  id: 'lgpd.settings.get',
  method: 'GET',
  path: '/lgpd/settings',
  summary: S('Encarregado de dados e regras de privacidade', 'Data protection officer and privacy rules', 'Encargado de datos y reglas de privacidad'),
  permission: PERM.REQUEST_READ,
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: zSettings,
  handler: async (ctx) => settingsOf(ctx.tx, orgOf(ctx)),
});

const optional = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);
export const updateLgpdSettings = defineAction({
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  id: 'lgpd.settings.update',
  method: 'PUT',
  path: '/lgpd/settings',
  summary: S('Alterar encarregado de dados e regras de privacidade', 'Change the data protection officer and privacy rules', 'Cambiar el encargado de datos y las reglas de privacidad'),
  permission: PERM.SETTINGS,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    dpoName: optional(160).refine((v) => v === null || v.length >= 2, 'too_short'),
    dpoEmail: z.email().max(254).nullish().transform((v) => v || null),
    dpoPhone: optional(40),
    dpoNotes: optional(1000),
    privacyPolicyUrl: z.url({ protocol: /^https$/ }).max(500).nullish().transform((v) => v || null),
    responseDays: z.number().int().min(1).max(LGPD_POLICY.maxResponseDays),
    exportTtlDays: z.number().int().min(1).max(LGPD_POLICY.maxExportTtlDays),
  }),
  output: zSettings,
  handler: async (ctx, input) => {
    const orgId = orgOf(ctx);
    const before = await settingsOf(ctx.tx, orgId);
    const [existing] = await ctx.tx.select({ id: lgpdSettings.id }).from(lgpdSettings).where(and(eq(lgpdSettings.organizationId, orgId), isNull(lgpdSettings.deletedAt))).for('update');
    if (existing) await ctx.tx.update(lgpdSettings).set(input).where(eq(lgpdSettings.id, existing.id));
    else await ctx.tx.insert(lgpdSettings).values({ id: newId(), organizationId: orgId, ...input });
    await ctx.audit({ action: 'lgpd.settings.update', targetType: 'lgpd_settings', targetId: orgId, before, after: input });
    return input;
  },
});

// ── Patient side (portal) ────────────────────────────────────────────────────────────
const portal = { tags: ['portal', 'lgpd'], auth: 'patient' as const, tenant: 'none' as const, permission: PERM.PORTAL, ai: 'never' as const };

export async function portalPatient(ctx: ActionContext, patientId: string): Promise<{ p: PatientRow; clinicId: string | null; accountId: string }> {
  const principal = requirePatient(ctx);
  const link = await enterPatientTenant(ctx, patientId);
  const [p] = await ctx.tx.select().from(patients).where(and(eq(patients.id, link.patientId), eq(patients.organizationId, link.orgId), isNull(patients.deletedAt)));
  if (!p) throw new AppError('not_found', { details: { resource: 'patient' } });
  const [pl] = await ctx.tx.select({ clinicId: portalLinks.clinicId }).from(portalLinks).where(and(eq(portalLinks.patientId, p.id), eq(portalLinks.accountId, principal.accountId), isNull(portalLinks.deletedAt)));
  return { p, clinicId: pl?.clinicId ?? p.primaryClinicId, accountId: principal.accountId };
}

export async function ownRequest(ctx: ActionContext, patientId: string, requestId: string, lock = false) {
  const r = await loadRequest(ctx, requestId, lock);
  if (r.patientId !== patientId) throw new AppError('not_found', { details: { resource: 'lgpd_request' } });
  return r;
}

const zPortalConsent = z.object({
  id: zId(),
  purpose: z.string(),
  label: z.string(),
  textVersion: z.string(),
  method: z.enum(['attested', 'signed', 'portal']),
  grantedAt: zIso(),
  revokedAt: zIso().nullable(),
  revocable: z.boolean(),
});

export const portalPrivacy = defineAction({
  ...portal,
  id: 'lgpd.portal.get',
  method: 'GET',
  path: '/portal/patients/{patientId}/privacy',
  summary: S('Privacidade e meus dados', 'Privacy and my data', 'Privacidad y mis datos'),
  audit: 'read',
  input: z.object({ patientId: zId() }),
  output: z.object({
    controller: z.string(),
    dpo: z.object({ name: z.string().nullable(), email: z.string().nullable(), phone: z.string().nullable(), notes: z.string().nullable() }),
    privacyPolicyUrl: z.string().nullable(),
    responseDays: z.number().int(),
    exportTtlDays: z.number().int(),
    consents: z.array(zPortalConsent),
    requests: z.array(zRequest),
  }),
  handler: async (ctx, input) => {
    const { p } = await portalPatient(ctx, input.patientId);
    const locale = requirePatient(ctx).locale;
    const [settings, consents, requests, org] = await Promise.all([
      settingsOf(ctx.tx, p.organizationId),
      ctx.tx.select().from(patientConsents).where(and(eq(patientConsents.patientId, p.id), isNull(patientConsents.deletedAt))).orderBy(desc(patientConsents.grantedAt)).limit(200),
      ctx.tx.select().from(lgpdRequests).where(and(eq(lgpdRequests.patientId, p.id), isNull(lgpdRequests.deletedAt))).orderBy(desc(lgpdRequests.createdAt)).limit(100),
      ctx.tx.execute<{ name: string; legal_name: string | null }>(sql`select name, legal_name from organizations where id = ${p.organizationId}`),
    ]);
    const labels = new Map(consentPurposes().map((c) => [c.key, c.label[locale]]));
    return {
      controller: org.rows[0]?.legal_name || org.rows[0]?.name || '',
      dpo: { name: settings.dpoName, email: settings.dpoEmail, phone: settings.dpoPhone, notes: settings.dpoNotes },
      privacyPolicyUrl: settings.privacyPolicyUrl,
      responseDays: settings.responseDays,
      exportTtlDays: settings.exportTtlDays,
      consents: consents.map((c) => ({ id: c.id, purpose: c.purpose, label: labels.get(c.purpose) ?? c.purpose, textVersion: c.textVersion, method: c.method, grantedAt: iso(c.grantedAt), revokedAt: c.revokedAt ? iso(c.revokedAt) : null, revocable: !c.revokedAt && consentRevocableInPortal(c.purpose) })),
      requests: await requestsOut(ctx, requests),
    };
  },
});

export const portalRevokeConsent = defineAction({
  ...portal,
  id: 'lgpd.portal.consents.revoke',
  method: 'POST',
  path: '/portal/patients/{patientId}/privacy/consents/{consentId}/revoke',
  summary: S('Revogar um consentimento', 'Withdraw a consent', 'Revocar un consentimiento'),
  audit: 'mutation',
  successStatus: 200,
  input: z.object({ patientId: zId(), consentId: zId(), reason: z.string().trim().max(500).nullish() }),
  output: z.object({ consent: zPortalConsent, passportLinksRevoked: z.number().int() }),
  handler: async (ctx, input) => {
    const principal = requirePatient(ctx);
    const { p } = await portalPatient(ctx, input.patientId);
    const [c] = await ctx.tx.select().from(patientConsents).where(and(eq(patientConsents.id, input.consentId), eq(patientConsents.patientId, p.id), isNull(patientConsents.deletedAt)));
    if (!c) throw new AppError('not_found', { details: { resource: 'consent' } });
    if (c.revokedAt) throw new AppError('invalid_state', { details: { reason: 'already_revoked' } });
    if (!consentRevocableInPortal(c.purpose)) throw new AppError('invalid_state', { details: { reason: 'not_revocable_in_portal', purpose: c.purpose } });
    const reason = input.reason || 'Revogado pelo paciente no portal';
    const row = await revokeConsentRow(ctx, p.id, c.id, { reason, revokedBy: null, evidence: { portalAccountId: principal.accountId, portalSessionId: principal.sessionId } });
    const links = c.purpose === 'passport_sharing' ? await revokeLinksForConsent(ctx, p.id, reason) : 0;
    const label = consentPurposes().find((x) => x.key === c.purpose)?.label[principal.locale] ?? c.purpose;
    return { consent: { id: row.id, purpose: row.purpose, label, textVersion: row.textVersion, method: row.method, grantedAt: iso(row.grantedAt), revokedAt: iso(row.revokedAt!), revocable: false }, passportLinksRevoked: links };
  },
});

export const portalUploadAttachment = defineAction({
  ...portal,
  id: 'lgpd.portal.attachments.upload',
  method: 'POST',
  path: '/portal/patients/{patientId}/privacy/attachments',
  summary: S('Anexar documento ao pedido', 'Attach a document to the request', 'Adjuntar un documento a la solicitud'),
  audit: 'mutation',
  successStatus: 201,
  rateLimit: { max: 10, windowSeconds: 3600, by: 'ip' },
  rawBody: { maxBytes: 15 * 1024 * 1024, headers: { contentType: 'content-type' } },
  input: z.object({ patientId: zId(), contentType: z.string().max(120).default('application/octet-stream') }),
  output: z.object({ attachmentId: zId() }),
  handler: async (ctx, input) => {
    const { p, clinicId } = await portalPatient(ctx, input.patientId);
    const deps = mediaPipeline();
    if (!deps) throw new AppError('service_unavailable', { details: { reason: 'media_pipeline' } });
    const bytes = ctx.rawBody;
    if (!bytes || bytes.length === 0) throw new AppError('validation_failed', { details: { fields: { body: 'required' } } });
    const stored = await ingestBytes(ctx.services, deps, { orgId: p.organizationId, clinicId, patientId: p.id, kind: 'clinical_document', bytes, declaredContentType: input.contentType, ownerType: 'patient', ownerId: p.id, metadata: { purpose: 'lgpd_request' } });
    if (stored.status !== 'available') throw new AppError('file_rejected', { details: { status: stored.status, reason: stored.reason } });
    await ctx.audit({ action: 'lgpd.portal.attachments.upload', organizationId: p.organizationId, targetType: 'stored_object', targetId: stored.objectId, metadata: { patientId: p.id } });
    return { attachmentId: stored.objectId };
  },
});

export const portalCreateRequest = defineAction({
  ...portal,
  id: 'lgpd.portal.requests.create',
  method: 'POST',
  path: '/portal/patients/{patientId}/privacy/requests',
  summary: S('Fazer um pedido sobre meus dados', 'Make a request about my data', 'Hacer una solicitud sobre mis datos'),
  audit: 'mutation',
  successStatus: 201,
  rateLimit: { max: 10, windowSeconds: 3600, by: 'ip' },
  input: z.object({ patientId: zId(), kind: z.enum(LGPD_KINDS), section: z.enum(LGPD_SECTIONS).nullish(), details: zDetails.nullish(), attachmentId: zId().nullish() }),
  output: zRequest,
  handler: async (ctx, input) => {
    const { p, clinicId, accountId } = await portalPatient(ctx, input.patientId);
    const row = await createRequest(ctx, p, { kind: input.kind, section: input.section, details: input.details, attachmentObjectId: input.attachmentId, source: 'portal', accountId, userId: null, staffReason: null, clinicId });
    return (await requestsOut(ctx, [row]))[0]!;
  },
});

export const portalCancelRequest = defineAction({
  ...portal,
  id: 'lgpd.portal.requests.cancel',
  method: 'POST',
  path: '/portal/patients/{patientId}/privacy/requests/{requestId}/cancel',
  summary: S('Cancelar meu pedido', 'Cancel my request', 'Cancelar mi solicitud'),
  audit: 'mutation',
  successStatus: 200,
  input: z.object({ patientId: zId(), requestId: zId() }),
  output: zRequest,
  handler: async (ctx, input) => {
    const { p } = await portalPatient(ctx, input.patientId);
    const r = await ownRequest(ctx, p.id, input.requestId, true);
    assertMove(r);
    const [row] = await ctx.tx.update(lgpdRequests).set({ status: 'cancelled' }).where(eq(lgpdRequests.id, r.id)).returning();
    await ctx.audit({ action: 'lgpd.portal.requests.cancel', organizationId: r.organizationId, targetType: 'lgpd_request', targetId: r.id, before: { status: r.status }, after: { status: 'cancelled' } });
    return (await requestsOut(ctx, [row!]))[0]!;
  },
});

export const requestActions = [
  listRequests,
  getRequest,
  createRequestByStaff,
  requestAssignees,
  assignRequest,
  acceptRequest,
  rejectRequest,
  getLgpdSettings,
  updateLgpdSettings,
  portalPrivacy,
  portalRevokeConsent,
  portalUploadAttachment,
  portalCreateRequest,
  portalCancelRequest,
];
