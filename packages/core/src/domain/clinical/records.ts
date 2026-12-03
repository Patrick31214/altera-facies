import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { clinicalRecords, encodeCursor, newId, patientAlerts, recordAmendments, recordApplications, treatmentSessions, users } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext, Services } from '../../actions/types';
import { defineProposalEffects } from '../../ai/effects';
import { AppError } from '../../errors';
import type { Locale } from '../../i18n/index';
import { S, iso, isoOrNull, pageLimit, readCursor, requireActor, zId, zIso, zPageInput, zReason } from '../shared';
import { zProductKind, zStockUnit } from './catalog';
import { openJson, sealJson, sha256Hex } from './crypto';
import { alertsOut } from './patients';
import { assertPatientAccess, loadPatient, orgOf, ownScope, requireOn } from './shared';
import { clinicTimeZone, consumeLot, findLotByCode, localDate, reverseMovement } from './stock';

/**
 * The clinical record (prontuário) of a session. `records.create` takes exactly the iPhone app's
 * ClinicalRecordDraft (what Voice Clinic structures and the AI proposes), so a confirmed proposal
 * becomes a record. On creation (the human's confirmation) the applied quantities are deducted from
 * their lots; products that need traceability (toxins, fillers, biostimulators, skinboosters and
 * hyaluronidase — always) must name a lot. A signed record never changes; corrections are
 * amendments (enforced by a database trigger too).
 */
const TAGS = ['records', 'clinical'];
const TRACKED = new Set(['toxin', 'filler', 'biostimulator', 'skinbooster', 'hyaluronidase']);

// ── The iPhone app's ClinicalRecordDraft ─────────────────────────────────────────────
const zRegion = z.object({ id: z.string().regex(/^[a-z][a-z0-9_]*$/), side: z.enum(['left', 'right', 'bilateral', 'midline']) });
const zLotRef = z.object({ code: z.string().trim().min(1).max(80), productId: zId().nullish(), productName: z.string().max(160).nullish(), productKind: zProductKind().nullish() });
export const zApplication = z.object({
  id: z.uuid(),
  productKind: zProductKind(),
  productName: z.string().max(160).nullish(),
  region: zRegion,
  quantity: z.object({ value: z.number().positive().max(100_000), unit: zStockUnit() }),
  lot: zLotRef.nullish(),
  depth: z.string().max(80).nullish(),
  technique: z.string().max(120).nullish(),
});
export const zDraftWarning = z.object({
  code: z.enum(['lot_missing', 'lot_not_in_stock', 'lot_expired', 'quantity_missing', 'region_unknown', 'product_unknown', 'return_date_missing']),
  applicationId: z.uuid().nullish(),
  detail: z.string().max(300).nullish(),
});
export const zRecordDraft = z.object({
  patientId: zId().nullish(),
  sessionId: zId().nullish(),
  transcript: z.string().max(20_000).default(''),
  applications: z.array(zApplication).max(60).default([]),
  intercurrences: z.array(z.string().max(500)).max(20).nullish(),
  returnDate: zIso().nullish(),
  returnInDays: z.number().int().min(0).max(730).nullish(),
  notes: z.string().max(10_000).nullish(),
  unparsedFragments: z.array(z.string().max(500)).max(50).default([]),
  warnings: z.array(zDraftWarning).max(100).default([]),
});
export type RecordDraft = z.infer<typeof zRecordDraft>;

interface RecordContent {
  transcript: string;
  notes: string | null;
  intercurrences: string[] | null;
  returnDate: string | null;
  returnInDays: number | null;
  unparsedFragments: string[];
}

const zRecordApplication = z.object({
  id: zId(),
  position: z.number().int(),
  productId: zId().nullable(),
  productKind: zProductKind(),
  productName: z.string().nullable(),
  lotId: zId().nullable(),
  lotCode: z.string().nullable(),
  regionId: z.string(),
  side: z.enum(['left', 'right', 'bilateral', 'midline']),
  quantity: z.number(),
  unit: zStockUnit(),
  depth: z.string().nullable(),
  technique: z.string().nullable(),
  plannedPointId: zId().nullable(),
});

export const zRecord = z.object({
  id: zId(),
  /** Same as `id` (the iPhone app reads `recordId` from a confirmed proposal's result). */
  recordId: zId(),
  patientId: zId(),
  sessionId: zId().nullable(),
  clinicId: zId(),
  professionalId: zId(),
  professionalName: z.string().nullable(),
  status: z.enum(['draft', 'signed']),
  transcript: z.string(),
  notes: z.string().nullable(),
  intercurrences: z.array(z.string()).nullable(),
  intercurrence: z.boolean(),
  returnOn: z.string().nullable(),
  applications: z.array(zRecordApplication),
  amendments: z.array(z.object({ id: zId(), authorId: zId(), reason: z.string(), text: z.string(), createdAt: zIso() })),
  source: z.enum(['manual', 'dictation', 'ai_proposal', 'import']),
  signedAt: zIso().nullable(),
  signedBy: zId().nullable(),
  contentHash: z.string().nullable(),
  createdAt: zIso(),
});

type RecordRow = typeof clinicalRecords.$inferSelect;

export async function recordView(ctx: Pick<ActionContext, 'tx' | 'services'>, r: RecordRow) {
  const [apps, amends, pro] = await Promise.all([
    ctx.tx.select().from(recordApplications).where(and(eq(recordApplications.recordId, r.id), isNull(recordApplications.deletedAt))).orderBy(asc(recordApplications.position)),
    ctx.tx.select().from(recordAmendments).where(and(eq(recordAmendments.recordId, r.id), isNull(recordAmendments.deletedAt))).orderBy(asc(recordAmendments.createdAt)),
    ctx.tx.select({ name: users.displayName }).from(users).where(eq(users.id, r.professionalId)),
  ]);
  const content = (await openJson<RecordContent>(ctx.services.crypto, 'clinical_records', 'content', r.id, r.contentCiphertext))!;
  return {
    id: r.id,
    recordId: r.id,
    patientId: r.patientId,
    sessionId: r.sessionId,
    clinicId: r.clinicId,
    professionalId: r.professionalId,
    professionalName: pro[0]?.name ?? null,
    status: r.status,
    transcript: content.transcript,
    notes: content.notes,
    intercurrences: content.intercurrences,
    intercurrence: r.intercurrence,
    returnOn: r.returnOn,
    applications: apps.map((a) => ({
      id: a.id,
      position: a.position,
      productId: a.productId,
      productKind: a.productKind,
      productName: a.productName,
      lotId: a.lotId,
      lotCode: a.lotCode,
      regionId: a.regionId,
      side: a.side,
      quantity: Number(a.quantity),
      unit: a.unit,
      depth: a.depth,
      technique: a.technique,
      plannedPointId: a.plannedPointId,
    })),
    amendments: await Promise.all(
      amends.map(async (m) => ({ id: m.id, authorId: m.authorId, reason: m.reason, text: (await openJson<{ text: string }>(ctx.services.crypto, 'record_amendments', 'content', m.id, m.contentCiphertext))!.text, createdAt: iso(m.createdAt) })),
    ),
    source: r.source,
    signedAt: isoOrNull(r.signedAt),
    signedBy: r.signedBy,
    contentHash: r.contentHash,
    createdAt: iso(r.createdAt),
  };
}

/** Hooks other modules attach to new records (Care AI follow-up, Beauty Passport). */
export type RecordCreatedHook = (ctx: ActionContext, record: RecordRow) => Promise<void>;
const CREATED_HOOKS: RecordCreatedHook[] = [];
export function onRecordCreated(hook: RecordCreatedHook): void {
  CREATED_HOOKS.push(hook);
}

/** Alerts whose blocked products/substances match what is applied: they must be acknowledged. */
async function blockingAlerts(ctx: ActionContext, patientId: string, kinds: Set<string>, substances: Set<string>) {
  const rows = await ctx.tx.select().from(patientAlerts).where(and(eq(patientAlerts.patientId, patientId), eq(patientAlerts.active, true), isNull(patientAlerts.deletedAt)));
  return rows.filter((a) => a.blocks.some((b) => kinds.has(b) || substances.has(b)));
}

interface ResolvedApplication {
  draft: z.infer<typeof zApplication>;
  productId: string | null;
  productKind: string;
  productName: string | null;
  substances: string[];
  lotId: string | null;
  lotCode: string | null;
}

async function resolveApplications(ctx: ActionContext, clinicId: string, apps: z.infer<typeof zApplication>[]): Promise<ResolvedApplication[]> {
  const out: ResolvedApplication[] = [];
  for (const a of apps) {
    if (a.lot?.code) {
      const matches = await findLotByCode(ctx, clinicId, a.lot.code, a.lot.productId ?? null);
      const match = matches.find((m) => m.product.kind === a.productKind) ?? matches[0];
      if (!match) throw new AppError('validation_failed', { details: { fields: { [`applications.${a.id}.lot`]: 'lot_not_in_stock' }, lot: a.lot.code } });
      out.push({ draft: a, productId: match.product.id, productKind: match.product.kind, productName: match.product.name, substances: match.product.substances, lotId: match.lot.id, lotCode: match.lot.code });
    } else {
      if (TRACKED.has(a.productKind)) throw new AppError('validation_failed', { details: { fields: { [`applications.${a.id}.lot`]: 'lot_missing' } } });
      out.push({ draft: a, productId: null, productKind: a.productKind, productName: a.productName ?? null, substances: [], lotId: null, lotCode: null });
    }
  }
  return out;
}

function returnOn(draft: RecordDraft, base: Date, tz: string): string | null {
  if (draft.returnDate) return localDate(new Date(draft.returnDate), tz);
  if (draft.returnInDays !== null && draft.returnInDays !== undefined) return localDate(new Date(base.getTime() + draft.returnInDays * 86_400_000), tz);
  return null;
}

async function writeApplications(ctx: ActionContext, record: RecordRow, resolved: ResolvedApplication[]) {
  let position = 0;
  for (const a of resolved) {
    const id = newId();
    let movementId: string | null = null;
    if (a.lotId && a.productId) {
      movementId = (await consumeLot(ctx, { lotId: a.lotId, productId: a.productId, quantity: a.draft.quantity.value, unit: a.draft.quantity.unit, sourceType: 'record_application', sourceId: id })).movementId;
    }
    await ctx.tx.insert(recordApplications).values({
      id,
      recordId: record.id,
      organizationId: record.organizationId,
      position: position++,
      productId: a.productId,
      productKind: a.productKind as 'toxin',
      productName: a.productName,
      lotId: a.lotId,
      lotCode: a.lotCode,
      regionId: a.draft.region.id,
      side: a.draft.region.side,
      quantity: String(a.draft.quantity.value),
      unit: a.draft.quantity.unit,
      depth: a.draft.depth ?? null,
      technique: a.draft.technique ?? null,
      stockMovementId: movementId,
    });
  }
}

export const createRecord = defineAction({
  auth: 'session',
  tenant: 'clinic',
  id: 'records.create',
  method: 'POST',
  path: '/records',
  summary: S('Salvar prontuário da sessão', 'Save the session record', 'Guardar la historia clínica de la sesión'),
  tags: TAGS,
  permission: 'clinical.record.write',
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  input: zRecordDraft.extend({ acknowledgedAlertIds: z.array(zId()).max(50).default([]) }),
  output: zRecord,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const clinicId = ctx.tenant.clinicId!;
    let session: typeof treatmentSessions.$inferSelect | null = null;
    if (input.sessionId) {
      const [s] = await ctx.tx.select().from(treatmentSessions).where(and(eq(treatmentSessions.id, input.sessionId), eq(treatmentSessions.organizationId, orgOf(ctx)), isNull(treatmentSessions.deletedAt)));
      if (!s) throw new AppError('not_found', { details: { resource: 'session' } });
      if (s.status === 'cancelled' || s.status === 'no_show') throw new AppError('invalid_state', { details: { session: s.status } });
      session = s;
    }
    const patientId = session?.patientId ?? input.patientId;
    if (!patientId) throw new AppError('validation_failed', { details: { fields: { patientId: 'required' } } });
    if (session && input.patientId && input.patientId !== session.patientId) throw new AppError('validation_failed', { details: { fields: { patientId: 'session_mismatch' } } });
    const patient = await loadPatient(ctx, patientId);
    const professionalId = session?.professionalId ?? actor.userId;
    requireOn(ctx, 'clinical.record.write', session?.clinicId ?? clinicId, professionalId);
    if (input.applications.length === 0 && (input.intercurrences === null || input.intercurrences === undefined) && !input.notes?.trim() && !input.transcript.trim()) {
      throw new AppError('validation_failed', { details: { fields: { applications: 'empty_record' } } });
    }
    const recordClinic = session?.clinicId ?? clinicId;
    const resolved = await resolveApplications(ctx, recordClinic, input.applications);
    // Contraindications: alerts that block what is being applied must have been acknowledged.
    const blocking = await blockingAlerts(ctx, patient.id, new Set(resolved.map((r) => r.productKind)), new Set(resolved.flatMap((r) => r.substances)));
    const missing = blocking.filter((a) => !input.acknowledgedAlertIds.includes(a.id));
    if (missing.length) throw new AppError('acknowledgement_required', { details: { alerts: await alertsOut(ctx, missing) } });
    const tz = await clinicTimeZone(ctx.tx, recordClinic);
    const id = newId();
    const content: RecordContent = {
      transcript: input.transcript,
      notes: input.notes ?? null,
      intercurrences: input.intercurrences ?? null,
      returnDate: input.returnDate ?? null,
      returnInDays: input.returnInDays ?? null,
      unparsedFragments: input.unparsedFragments,
    };
    const [row] = await ctx.tx
      .insert(clinicalRecords)
      .values({
        id,
        organizationId: patient.organizationId,
        clinicId: recordClinic,
        patientId: patient.id,
        sessionId: session?.id ?? null,
        professionalId,
        contentCiphertext: sealJson(ctx.services.crypto, 'clinical_records', 'content', id, content),
        intercurrence: (input.intercurrences?.length ?? 0) > 0,
        returnOn: returnOn(input, session?.startsAt ?? ctx.services.now(), tz),
        source: ctx.aiProposalId ? 'ai_proposal' : input.transcript.trim() ? 'dictation' : 'manual',
        aiProposalId: ctx.aiProposalId,
      })
      .returning();
    await writeApplications(ctx, row!, resolved);
    await ctx.audit({
      action: 'records.create',
      targetType: 'clinical_record',
      targetId: id,
      after: { patientId: patient.id, sessionId: session?.id ?? null, applications: resolved.map((r) => ({ productId: r.productId, lot: r.lotCode, region: r.draft.region.id, quantity: r.draft.quantity })), acknowledgedAlerts: input.acknowledgedAlertIds },
    });
    for (const hook of CREATED_HOOKS) await hook(ctx, row!);
    return recordView(ctx, row!);
  },
});

/** "Estoque −8 U", "Estoque −0,4 ml"… (shown before a person confirms the proposal). */
defineProposalEffects('records.create', (input, locale: Locale) => {
  const parsed = zRecordDraft.safeParse(input);
  if (!parsed.success) return [];
  const totals = new Map<string, number>();
  for (const a of parsed.data.applications) totals.set(a.quantity.unit, (totals.get(a.quantity.unit) ?? 0) + a.quantity.value);
  const fmt = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const stock = { 'pt-BR': 'Estoque', en: 'Stock', es: 'Stock' }[locale];
  const passport = { 'pt-BR': 'Passaporte atualizado', en: 'Passport updated', es: 'Pasaporte actualizado' }[locale];
  return [...[...totals].map(([unit, n]) => `${stock} −${fmt.format(n)} ${unit}`), passport];
});

async function loadRecord(ctx: ActionContext, recordId: string, lock = false) {
  const q = ctx.tx.select().from(clinicalRecords).where(and(eq(clinicalRecords.id, recordId), eq(clinicalRecords.organizationId, orgOf(ctx)), isNull(clinicalRecords.deletedAt)));
  const [r] = lock ? await q.for('update') : await q;
  if (!r) throw new AppError('not_found', { details: { resource: 'record' } });
  return r;
}

export const getRecord = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'records.get',
  method: 'GET',
  path: '/records/{recordId}',
  summary: S('Prontuário', 'Clinical record', 'Historia clínica'),
  tags: TAGS,
  permission: 'clinical.record.read',
  scope: ownScope,
  audit: 'read',
  ai: 'read',
  input: z.object({ recordId: zId() }),
  output: zRecord,
  handler: async (ctx, input) => {
    const r = await loadRecord(ctx, input.recordId);
    requireOn(ctx, 'clinical.record.read', r.clinicId, r.professionalId);
    return recordView(ctx, r);
  },
});

export const listPatientRecords = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'records.by_patient',
  method: 'GET',
  path: '/patients/{patientId}/records',
  summary: S('Prontuários do paciente', 'Patient records', 'Historias clínicas del paciente'),
  tags: TAGS,
  permission: 'clinical.record.read',
  scope: ownScope,
  audit: 'read',
  ai: 'read',
  input: z.object({ patientId: zId(), ...zPageInput, /** Only the records of one session (the session screen). */ sessionId: zId().optional() }),
  output: z.object({ items: z.array(zRecord), nextCursor: z.string().nullable() }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const p = await loadPatient(ctx, input.patientId);
    await assertPatientAccess(ctx, 'clinical.record.read', p);
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const orgWide = ctx.perms!.can('clinical.record.read', { kind: 'organization', orgId: orgOf(ctx) });
    const clinicWide = ctx.tenant.clinicId ? ctx.perms!.can('clinical.record.read', { kind: 'clinic', orgId: orgOf(ctx), clinicId: ctx.tenant.clinicId }) : false;
    const rows = await ctx.tx
      .select()
      .from(clinicalRecords)
      .where(
        and(
          eq(clinicalRecords.patientId, p.id),
          isNull(clinicalRecords.deletedAt),
          input.sessionId ? eq(clinicalRecords.sessionId, input.sessionId) : undefined,
          // Records travel with the patient across units of the organization; own-only readers see their own.
          orgWide || clinicWide ? undefined : eq(clinicalRecords.professionalId, actor.userId),
          cursor ? sql`(${clinicalRecords.createdAt}, ${clinicalRecords.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(clinicalRecords.createdAt), desc(clinicalRecords.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const items = [];
    for (const r of page) items.push(await recordView(ctx, r));
    return { items, nextCursor: rows.length > limit && last ? encodeCursor([iso(last.createdAt), last.id]) : null };
  },
});

export const updateRecord = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'records.update',
  method: 'PATCH',
  path: '/records/{recordId}',
  summary: S('Editar rascunho de prontuário', 'Edit a draft record', 'Editar borrador de historia clínica'),
  tags: TAGS,
  permission: 'clinical.record.write',
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    recordId: zId(),
    notes: z.string().max(10_000).nullish(),
    intercurrences: z.array(z.string().max(500)).max(20).nullish(),
    returnDate: zIso().nullish(),
    returnInDays: z.number().int().min(0).max(730).nullish(),
    /** Replaces every application (stock is returned to the old lots and taken from the new ones). */
    applications: z.array(zApplication).max(60).optional(),
    acknowledgedAlertIds: z.array(zId()).max(50).default([]),
  }),
  output: zRecord,
  handler: async (ctx, input) => {
    const r = await loadRecord(ctx, input.recordId, true);
    requireOn(ctx, 'clinical.record.write', r.clinicId, r.professionalId);
    if (r.status === 'signed') throw new AppError('record_signed');
    const content = (await openJson<RecordContent>(ctx.services.crypto, 'clinical_records', 'content', r.id, r.contentCiphertext))!;
    if (input.notes !== undefined) content.notes = input.notes ?? null;
    if (input.intercurrences !== undefined) content.intercurrences = input.intercurrences ?? null;
    if (input.returnDate !== undefined) content.returnDate = input.returnDate ?? null;
    if (input.returnInDays !== undefined) content.returnInDays = input.returnInDays ?? null;
    if (input.applications) {
      const resolved = await resolveApplications(ctx, r.clinicId, input.applications);
      const blocking = await blockingAlerts(ctx, r.patientId, new Set(resolved.map((x) => x.productKind)), new Set(resolved.flatMap((x) => x.substances)));
      const missing = blocking.filter((a) => !input.acknowledgedAlertIds.includes(a.id));
      if (missing.length) throw new AppError('acknowledgement_required', { details: { alerts: await alertsOut(ctx, missing) } });
      const old = await ctx.tx.select().from(recordApplications).where(and(eq(recordApplications.recordId, r.id), isNull(recordApplications.deletedAt)));
      for (const a of old) {
        if (a.stockMovementId) await reverseMovement(ctx, a.stockMovementId, 'record_edited');
        await ctx.tx.update(recordApplications).set({ deletedAt: ctx.services.now(), deletedBy: ctx.actor?.userId ?? null, deletionReason: 'replaced_in_draft' }).where(eq(recordApplications.id, a.id));
      }
      await writeApplications(ctx, r, resolved);
    }
    const tz = await clinicTimeZone(ctx.tx, r.clinicId);
    const [row] = await ctx.tx
      .update(clinicalRecords)
      .set({
        contentCiphertext: sealJson(ctx.services.crypto, 'clinical_records', 'content', r.id, content),
        intercurrence: (content.intercurrences?.length ?? 0) > 0,
        returnOn: returnOn({ ...content, applications: [], unparsedFragments: [], warnings: [] }, r.createdAt, tz),
      })
      .where(eq(clinicalRecords.id, r.id))
      .returning();
    return recordView(ctx, row!);
  },
});

/**
 * Verifies a digital signature id given to records.sign (registered by the documents module:
 * an ICP-Brasil signature of exactly this record's content by the signing professional).
 * Without a verifier, a signature id is refused (default deny).
 */
export type RecordSignatureVerifier = (ctx: ActionContext, record: RecordRow, signatureId: string, contentHash: string) => Promise<void>;
let signatureVerifier: RecordSignatureVerifier | null = null;
export function registerRecordSignatureVerifier(verifier: RecordSignatureVerifier): void {
  signatureVerifier = verifier;
}

/** The canonical content a signature covers (stable JSON of the record and its applications). */
export async function recordCanonical(services: Pick<Services, 'crypto'>, tx: ActionContext['tx'], r: RecordRow): Promise<string> {
  const view = await recordView({ tx, services: services as Services }, r);
  const { transcript, notes, intercurrences, returnOn: ret, applications, patientId, sessionId, professionalId } = view;
  return JSON.stringify({ recordId: r.id, patientId, sessionId, professionalId, transcript, notes, intercurrences, returnOn: ret, applications: applications.map(({ id: _id, ...a }) => a) });
}

export const signRecord = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'records.sign',
  method: 'POST',
  path: '/records/{recordId}/sign',
  summary: S('Assinar prontuário', 'Sign the record', 'Firmar la historia clínica'),
  tags: TAGS,
  permission: 'clinical.record.sign',
  scope: ownScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ recordId: zId(), signatureId: zId().nullish() }),
  output: zRecord,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const r = await loadRecord(ctx, input.recordId, true);
    // Only the professional who treated signs their record.
    if (r.professionalId !== actor.userId) throw new AppError('permission_denied', { details: { reason: 'not_the_professional' } });
    requireOn(ctx, 'clinical.record.sign', r.clinicId, r.professionalId);
    if (r.status === 'signed') throw new AppError('record_signed');
    const hash = sha256Hex(await recordCanonical(ctx.services, ctx.tx, r));
    if (input.signatureId) {
      if (!signatureVerifier) throw new AppError('validation_failed', { details: { fields: { signatureId: 'unsupported' } } });
      await signatureVerifier(ctx, r, input.signatureId, hash);
    }
    const [row] = await ctx.tx
      .update(clinicalRecords)
      .set({ status: 'signed', signedAt: ctx.services.now(), signedBy: actor.userId, contentHash: hash, signatureId: input.signatureId ?? null })
      .where(eq(clinicalRecords.id, r.id))
      .returning();
    await ctx.audit({ action: 'records.sign', targetType: 'clinical_record', targetId: r.id, after: { contentHash: hash, signatureId: input.signatureId ?? null } });
    return recordView(ctx, row!);
  },
});

export const amendRecord = defineAction({
  auth: 'session',
  tenant: 'organization',
  id: 'records.amend',
  method: 'POST',
  path: '/records/{recordId}/amendments',
  summary: S('Adicionar adendo ao prontuário', 'Add an amendment to the record', 'Agregar enmienda a la historia clínica'),
  tags: TAGS,
  permission: 'clinical.record.amend',
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ recordId: zId(), reason: zReason(), text: z.string().trim().min(2).max(10_000) }),
  output: zRecord,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const r = await loadRecord(ctx, input.recordId);
    requireOn(ctx, 'clinical.record.amend', r.clinicId, r.professionalId);
    if (r.status !== 'signed') throw new AppError('invalid_state', { details: { reason: 'draft_can_be_edited' } });
    const id = newId();
    await ctx.tx.insert(recordAmendments).values({
      id,
      recordId: r.id,
      organizationId: r.organizationId,
      authorId: actor.userId,
      reason: input.reason,
      contentCiphertext: sealJson(ctx.services.crypto, 'record_amendments', 'content', id, { text: input.text }),
      contentHash: sha256Hex(`${r.id}\n${input.reason}\n${input.text}`),
      signedAt: ctx.services.now(),
    });
    return recordView(ctx, r);
  },
});

export const recordActions = [createRecord, getRecord, listPatientRecords, updateRecord, signRecord, amendRecord];

