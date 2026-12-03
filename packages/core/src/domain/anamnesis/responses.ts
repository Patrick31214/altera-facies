import { and, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { anamnesisForms, anamnesisFormVersions, anamnesisResponses, encodeCursor, newId, patientAlerts, treatmentSessions, type AnamnesisSection } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { openJson, sealJson, sealText } from '../clinical/crypto';
import { assertPatientAccess, loadPatient, orgOf, ownScope } from '../clinical/shared';
import { iso, isoOrNull, pageLimit, readCursor, requireActor, S, zId, zIso, zPageInput, zReason } from '../shared';
import { answeredCount, derivedAlerts, derivedFlags, missingRequired, normalizeAnswers, shapeErrors, type Answers } from './answers';
import { defaultForm, loadForm, TAGS, versionOut, zSection } from './forms';
import { ANAMNESIS_PERMISSIONS as PERM } from './permissions';

/**
 * A patient's anamnesis. A draft is saved as the person fills it in; completing it validates the
 * required questions, freezes the answers (database trigger) and turns the matching answers into the
 * patient's alerts (source "anamnesis"). A correction never edits: it records a new completed set
 * that supersedes the old one, with the reason, and replaces the alerts it had raised.
 */
type ResponseRow = typeof anamnesisResponses.$inferSelect;

const zAnswerValue = z.union([z.boolean(), z.number(), z.string().max(4000), z.array(z.string().max(40)).max(30), z.null()]);
const zAnswers = z.record(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), z.object({ value: zAnswerValue, details: z.string().max(1000).nullish() })).refine((r) => Object.keys(r).length <= 500);

const zSummary = z.object({
  id: zId(),
  formId: zId(),
  formName: z.string(),
  versionNumber: z.number().int(),
  status: z.enum(['draft', 'completed', 'superseded']),
  source: z.enum(['staff', 'portal']),
  sessionId: zId().nullable(),
  answeredCount: z.number().int(),
  requiredMissing: z.number().int(),
  flags: z.record(z.string(), z.boolean()),
  completedAt: zIso().nullable(),
  completedBy: zId().nullable(),
  supersedesId: zId().nullable(),
  supersededById: zId().nullable(),
  correctionReason: z.string().nullable(),
  updatedAt: zIso(),
});
const zDetail = zSummary.extend({
  patientId: zId(),
  version: z.object({ id: zId(), number: z.number().int(), locale: z.string(), sections: z.array(zSection) }),
  answers: zAnswers,
});

async function summaries(ctx: ActionContext, rows: ResponseRow[]) {
  if (!rows.length) return [];
  const forms = await ctx.tx.select({ id: anamnesisForms.id, name: anamnesisForms.name }).from(anamnesisForms).where(inArray(anamnesisForms.id, [...new Set(rows.map((r) => r.formId))]));
  const versions = await ctx.tx.select({ id: anamnesisFormVersions.id, number: anamnesisFormVersions.number }).from(anamnesisFormVersions).where(inArray(anamnesisFormVersions.id, [...new Set(rows.map((r) => r.formVersionId))]));
  const successors = await ctx.tx.select({ id: anamnesisResponses.id, supersedesId: anamnesisResponses.supersedesId }).from(anamnesisResponses).where(inArray(anamnesisResponses.supersedesId, rows.map((r) => r.id)));
  return rows.map((r) => ({
    id: r.id,
    formId: r.formId,
    formName: forms.find((f) => f.id === r.formId)?.name ?? '',
    versionNumber: versions.find((v) => v.id === r.formVersionId)?.number ?? 0,
    status: r.status,
    source: r.source,
    sessionId: r.sessionId,
    answeredCount: r.answeredCount,
    requiredMissing: r.requiredMissing,
    flags: r.flags,
    completedAt: isoOrNull(r.completedAt),
    completedBy: r.completedBy,
    supersedesId: r.supersedesId,
    supersededById: successors.find((s) => s.supersedesId === r.id)?.id ?? null,
    correctionReason: r.correctionReason,
    updatedAt: iso(r.updatedAt),
  }));
}

async function detailOf(ctx: ActionContext, r: ResponseRow) {
  const [summary] = await summaries(ctx, [r]);
  const [v] = await ctx.tx.select().from(anamnesisFormVersions).where(eq(anamnesisFormVersions.id, r.formVersionId));
  const answers = (await openJson<Answers>(ctx.services.crypto, 'anamnesis_responses', 'answers', r.id, r.answersCiphertext)) ?? {};
  const out = versionOut(v!);
  return { ...summary!, patientId: r.patientId, version: { id: out.id, number: out.number, locale: out.locale, sections: out.sections }, answers };
}

async function loadResponse(ctx: ActionContext, responseId: string, lock = false): Promise<ResponseRow> {
  const q = ctx.tx.select().from(anamnesisResponses).where(and(eq(anamnesisResponses.id, responseId), eq(anamnesisResponses.organizationId, orgOf(ctx)), isNull(anamnesisResponses.deletedAt)));
  const [r] = lock ? await q.for('update') : await q;
  if (!r) throw new AppError('not_found', { details: { resource: 'anamnesis' } });
  return r;
}

async function sectionsOf(ctx: ActionContext, versionId: string): Promise<AnamnesisSection[]> {
  const [v] = await ctx.tx.select({ sections: anamnesisFormVersions.sections }).from(anamnesisFormVersions).where(eq(anamnesisFormVersions.id, versionId));
  if (!v) throw new AppError('not_found', { details: { resource: 'anamnesis_version' } });
  return v.sections;
}

function assertShape(sections: AnamnesisSection[], answers: Answers) {
  const errors = shapeErrors(sections, answers);
  if (Object.keys(errors).length) throw new AppError('validation_failed', { details: { fields: Object.fromEntries(Object.entries(errors).map(([k, v]) => [`answers.${k}`, v])) } });
}

/** Raises the answer set's alerts on the patient (and retires those of the set it replaces). */
async function applyAlerts(ctx: ActionContext, r: { id: string; patientId: string; organizationId: string }, sections: AnamnesisSection[], answers: Answers, replaces: string | null) {
  const actor = requireActor(ctx);
  if (replaces) {
    await ctx.tx
      .update(patientAlerts)
      .set({ active: false })
      .where(and(eq(patientAlerts.patientId, r.patientId), eq(patientAlerts.source, 'anamnesis'), eq(patientAlerts.sourceId, replaces), isNull(patientAlerts.deletedAt)));
  }
  const alerts = derivedAlerts(sections, answers);
  for (const a of alerts) {
    const id = newId();
    await ctx.tx.insert(patientAlerts).values({
      id,
      patientId: r.patientId,
      organizationId: r.organizationId,
      kind: a.rule.kind,
      severity: a.rule.severity,
      blocks: [...(a.rule.blocks ?? [])],
      descriptionCiphertext: sealText(ctx.services.crypto, 'patient_alerts', 'description', id, a.description),
      source: 'anamnesis',
      sourceId: r.id,
      recordedBy: actor.userId,
    });
  }
  return alerts.length;
}

async function assertSession(ctx: ActionContext, sessionId: string | null | undefined, patientId: string) {
  if (!sessionId) return;
  const [s] = await ctx.tx.select({ id: treatmentSessions.id }).from(treatmentSessions).where(and(eq(treatmentSessions.id, sessionId), eq(treatmentSessions.patientId, patientId), eq(treatmentSessions.organizationId, orgOf(ctx)), isNull(treatmentSessions.deletedAt)));
  if (!s) throw new AppError('not_found', { details: { resource: 'session' } });
}

const base = { tags: TAGS, auth: 'session' as const, tenant: 'organization' as const, scope: ownScope };

export const patientAnamneses = defineAction({
  ...base,
  id: 'anamnesis.responses.by_patient',
  method: 'GET',
  path: '/patients/{patientId}/anamnesis',
  summary: S('Anamneses do paciente', 'The patient’s anamneses', 'Anamnesis del paciente'),
  permission: PERM.RESPONSE_READ,
  audit: 'none',
  ai: 'read',
  input: z.object({ patientId: zId(), ...zPageInput }),
  output: z.object({
    /** The latest completed answer set's flags (screen 4 header chips); null when none was completed. */
    current: zSummary.nullable(),
    draft: zSummary.nullable(),
    items: z.array(zSummary),
    nextCursor: z.string().nullable(),
  }),
  handler: async (ctx, input) => {
    const p = await loadPatient(ctx, input.patientId, { includeArchived: true });
    await assertPatientAccess(ctx, PERM.RESPONSE_READ, p);
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const conds = [eq(anamnesisResponses.patientId, p.id), eq(anamnesisResponses.organizationId, p.organizationId), isNull(anamnesisResponses.deletedAt)];
    if (cursor) conds.push(or(lt(anamnesisResponses.createdAt, new Date(String(cursor[0]))), and(eq(anamnesisResponses.createdAt, new Date(String(cursor[0]))), lt(anamnesisResponses.id, String(cursor[1]))))!);
    const rows = await ctx.tx.select().from(anamnesisResponses).where(and(...conds)).orderBy(desc(anamnesisResponses.createdAt), desc(anamnesisResponses.id)).limit(limit + 1);
    const page = rows.slice(0, limit);
    const [current] = await ctx.tx
      .select()
      .from(anamnesisResponses)
      .where(and(eq(anamnesisResponses.patientId, p.id), eq(anamnesisResponses.status, 'completed'), isNull(anamnesisResponses.deletedAt)))
      .orderBy(desc(anamnesisResponses.completedAt), desc(anamnesisResponses.id))
      .limit(1);
    const [draft] = await ctx.tx
      .select()
      .from(anamnesisResponses)
      .where(and(eq(anamnesisResponses.patientId, p.id), eq(anamnesisResponses.status, 'draft'), isNull(anamnesisResponses.deletedAt)))
      .orderBy(desc(anamnesisResponses.updatedAt))
      .limit(1);
    const [items, cur, dr] = await Promise.all([summaries(ctx, page), current ? summaries(ctx, [current]) : [], draft ? summaries(ctx, [draft]) : []]);
    const last = page[page.length - 1];
    return { current: cur[0] ?? null, draft: dr[0] ?? null, items, nextCursor: rows.length > limit && last ? encodeCursor([iso(last.createdAt), last.id]) : null };
  },
});

export const getAnamnesis = defineAction({
  ...base,
  id: 'anamnesis.responses.get',
  method: 'GET',
  path: '/anamnesis/responses/{responseId}',
  summary: S('Anamnese', 'Anamnesis', 'Anamnesis'),
  permission: PERM.RESPONSE_READ,
  audit: 'read',
  ai: 'read',
  input: z.object({ responseId: zId() }),
  output: zDetail,
  handler: async (ctx, input) => {
    const r = await loadResponse(ctx, input.responseId);
    await assertPatientAccess(ctx, PERM.RESPONSE_READ, await loadPatient(ctx, r.patientId, { includeArchived: true }));
    await ctx.audit({ action: 'anamnesis.responses.get', targetType: 'anamnesis', targetId: r.id, after: { patientId: r.patientId } });
    return detailOf(ctx, r);
  },
});

export const startAnamnesis = defineAction({
  ...base,
  id: 'anamnesis.responses.start',
  method: 'POST',
  path: '/patients/{patientId}/anamnesis',
  summary: S('Iniciar anamnese', 'Start an anamnesis', 'Iniciar anamnesis'),
  permission: PERM.RESPONSE_WRITE,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 201,
  input: z.object({ patientId: zId(), formId: zId().optional(), sessionId: zId().nullish() }),
  output: zDetail,
  handler: async (ctx, input) => {
    const p = await loadPatient(ctx, input.patientId, { lock: true });
    await assertPatientAccess(ctx, PERM.RESPONSE_WRITE, p);
    await assertSession(ctx, input.sessionId, p.id);
    const { form, version } = input.formId ? await publishedOf(ctx, input.formId) : await defaultForm(ctx);
    const [existing] = await ctx.tx.select().from(anamnesisResponses).where(and(eq(anamnesisResponses.patientId, p.id), eq(anamnesisResponses.formId, form.id), eq(anamnesisResponses.status, 'draft'), isNull(anamnesisResponses.deletedAt)));
    if (existing) return detailOf(ctx, existing);
    // A new set starts from the patient's latest completed answers to the same form (only changes are typed).
    const [previous] = await ctx.tx
      .select()
      .from(anamnesisResponses)
      .where(and(eq(anamnesisResponses.patientId, p.id), eq(anamnesisResponses.formId, form.id), eq(anamnesisResponses.status, 'completed'), isNull(anamnesisResponses.deletedAt)))
      .orderBy(desc(anamnesisResponses.completedAt))
      .limit(1);
    const prior = previous ? ((await openJson<Answers>(ctx.services.crypto, 'anamnesis_responses', 'answers', previous.id, previous.answersCiphertext)) ?? {}) : {};
    const answers = normalizeAnswers(version.sections, Object.fromEntries(Object.entries(prior).filter(([k]) => !shapeErrors(version.sections, { [k]: prior[k]! })[k])));
    const id = newId();
    const [row] = await ctx.tx
      .insert(anamnesisResponses)
      .values({
        id,
        organizationId: p.organizationId,
        clinicId: ctx.tenant.clinicId ?? p.primaryClinicId,
        patientId: p.id,
        formId: form.id,
        formVersionId: version.id,
        sessionId: input.sessionId ?? null,
        answersCiphertext: sealJson(ctx.services.crypto, 'anamnesis_responses', 'answers', id, answers),
        answeredCount: answeredCount(version.sections, answers),
        requiredMissing: Object.keys(missingRequired(version.sections, answers)).length,
      })
      .returning();
    await ctx.audit({ action: 'anamnesis.responses.start', targetType: 'anamnesis', targetId: id, after: { patientId: p.id, formId: form.id, versionId: version.id, prefilledFrom: previous?.id ?? null } });
    return detailOf(ctx, row!);
  },
});

async function publishedOf(ctx: ActionContext, formId: string) {
  const form = await loadForm(ctx, formId);
  if (!form.publishedVersionId) throw new AppError('conflict', { details: { reason: 'never_published' } });
  const [version] = await ctx.tx.select().from(anamnesisFormVersions).where(eq(anamnesisFormVersions.id, form.publishedVersionId));
  return { form, version: version! };
}

export const saveAnamnesis = defineAction({
  ...base,
  id: 'anamnesis.responses.save',
  method: 'PUT',
  path: '/anamnesis/responses/{responseId}',
  summary: S('Salvar respostas da anamnese', 'Save anamnesis answers', 'Guardar respuestas de la anamnesis'),
  permission: PERM.RESPONSE_WRITE,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ responseId: zId(), answers: zAnswers, expectedUpdatedAt: zIso().optional() }),
  output: zDetail,
  handler: async (ctx, input) => {
    const r = await loadResponse(ctx, input.responseId, true);
    await assertPatientAccess(ctx, PERM.RESPONSE_WRITE, await loadPatient(ctx, r.patientId));
    if (r.status !== 'draft') throw new AppError('conflict', { details: { reason: 'completed' } });
    if (input.expectedUpdatedAt && iso(r.updatedAt) !== new Date(input.expectedUpdatedAt).toISOString()) throw new AppError('conflict', { details: { reason: 'changed' } });
    const sections = await sectionsOf(ctx, r.formVersionId);
    assertShape(sections, input.answers);
    const answers = normalizeAnswers(sections, input.answers);
    const [row] = await ctx.tx
      .update(anamnesisResponses)
      .set({
        answersCiphertext: sealJson(ctx.services.crypto, 'anamnesis_responses', 'answers', r.id, answers),
        answeredCount: answeredCount(sections, answers),
        requiredMissing: Object.keys(missingRequired(sections, answers)).length,
        updatedAt: sql`now()`,
      })
      .where(eq(anamnesisResponses.id, r.id))
      .returning();
    await ctx.audit({ action: 'anamnesis.responses.save', targetType: 'anamnesis', targetId: r.id, after: { answered: row!.answeredCount, missing: row!.requiredMissing } });
    return detailOf(ctx, row!);
  },
});

export const completeAnamnesis = defineAction({
  ...base,
  id: 'anamnesis.responses.complete',
  method: 'POST',
  path: '/anamnesis/responses/{responseId}/complete',
  summary: S('Concluir anamnese', 'Complete the anamnesis', 'Concluir anamnesis'),
  permission: PERM.RESPONSE_WRITE,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ responseId: zId(), answers: zAnswers.optional() }),
  output: zDetail.extend({ alertsRaised: z.number().int() }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const r = await loadResponse(ctx, input.responseId, true);
    await assertPatientAccess(ctx, PERM.RESPONSE_WRITE, await loadPatient(ctx, r.patientId));
    if (r.status !== 'draft') throw new AppError('conflict', { details: { reason: 'completed' } });
    const sections = await sectionsOf(ctx, r.formVersionId);
    let answers: Answers = (await openJson<Answers>(ctx.services.crypto, 'anamnesis_responses', 'answers', r.id, r.answersCiphertext)) ?? {};
    if (input.answers) {
      assertShape(sections, input.answers);
      answers = input.answers;
    }
    answers = normalizeAnswers(sections, answers);
    const missing = missingRequired(sections, answers);
    if (Object.keys(missing).length) throw new AppError('validation_failed', { details: { fields: Object.fromEntries(Object.entries(missing).map(([k, v]) => [`answers.${k}`, v])) } });
    // Same patient and form: the previous completed set is superseded by this one.
    const [previous] = await ctx.tx
      .select()
      .from(anamnesisResponses)
      .where(and(eq(anamnesisResponses.patientId, r.patientId), eq(anamnesisResponses.formId, r.formId), eq(anamnesisResponses.status, 'completed'), isNull(anamnesisResponses.deletedAt)))
      .for('update');
    if (previous) await ctx.tx.update(anamnesisResponses).set({ status: 'superseded' }).where(eq(anamnesisResponses.id, previous.id));
    const now = ctx.services.now();
    const [row] = await ctx.tx
      .update(anamnesisResponses)
      .set({
        status: 'completed',
        answersCiphertext: sealJson(ctx.services.crypto, 'anamnesis_responses', 'answers', r.id, answers),
        flags: derivedFlags(sections, answers),
        answeredCount: answeredCount(sections, answers),
        requiredMissing: 0,
        completedAt: now,
        completedBy: actor.userId,
      })
      .where(eq(anamnesisResponses.id, r.id))
      .returning();
    const alertsRaised = await applyAlerts(ctx, row!, sections, answers, previous?.id ?? null);
    await ctx.audit({ action: 'anamnesis.responses.complete', targetType: 'anamnesis', targetId: r.id, after: { patientId: r.patientId, flags: row!.flags, alertsRaised, supersedes: previous?.id ?? null } });
    return { ...(await detailOf(ctx, row!)), alertsRaised };
  },
});

export const correctAnamnesis = defineAction({
  ...base,
  id: 'anamnesis.responses.correct',
  method: 'POST',
  path: '/anamnesis/responses/{responseId}/correct',
  summary: S('Corrigir anamnese concluída', 'Correct a completed anamnesis', 'Corregir anamnesis concluida'),
  permission: PERM.RESPONSE_CORRECT,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 201,
  input: z.object({ responseId: zId(), answers: zAnswers, reason: zReason() }),
  output: zDetail.extend({ alertsRaised: z.number().int() }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const old = await loadResponse(ctx, input.responseId, true);
    await assertPatientAccess(ctx, PERM.RESPONSE_CORRECT, await loadPatient(ctx, old.patientId));
    if (old.status !== 'completed') throw new AppError('conflict', { details: { reason: old.status === 'draft' ? 'not_completed' : 'superseded' } });
    const sections = await sectionsOf(ctx, old.formVersionId);
    assertShape(sections, input.answers);
    const answers = normalizeAnswers(sections, input.answers);
    const missing = missingRequired(sections, answers);
    if (Object.keys(missing).length) throw new AppError('validation_failed', { details: { fields: Object.fromEntries(Object.entries(missing).map(([k, v]) => [`answers.${k}`, v])) } });
    const before = (await openJson<Answers>(ctx.services.crypto, 'anamnesis_responses', 'answers', old.id, old.answersCiphertext)) ?? {};
    const changed = [...new Set([...Object.keys(before), ...Object.keys(answers)])].filter((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(answers[k] ?? null));
    if (!changed.length) throw new AppError('conflict', { details: { reason: 'no_changes' } });
    await ctx.tx.update(anamnesisResponses).set({ status: 'superseded' }).where(eq(anamnesisResponses.id, old.id));
    const id = newId();
    const now = ctx.services.now();
    const [row] = await ctx.tx
      .insert(anamnesisResponses)
      .values({
        id,
        organizationId: old.organizationId,
        clinicId: old.clinicId,
        patientId: old.patientId,
        formId: old.formId,
        formVersionId: old.formVersionId,
        sessionId: old.sessionId,
        status: 'completed',
        source: old.source,
        answersCiphertext: sealJson(ctx.services.crypto, 'anamnesis_responses', 'answers', id, answers),
        flags: derivedFlags(sections, answers),
        answeredCount: answeredCount(sections, answers),
        completedAt: now,
        completedBy: actor.userId,
        supersedesId: old.id,
        correctionReason: input.reason,
      })
      .returning();
    const alertsRaised = await applyAlerts(ctx, row!, sections, answers, old.id);
    // The audit records which questions changed (never the clinical answers themselves).
    await ctx.audit({ action: 'anamnesis.responses.correct', targetType: 'anamnesis', targetId: id, reason: input.reason, before: { responseId: old.id, flags: old.flags }, after: { changedQuestions: changed, flags: row!.flags, alertsRaised } });
    return { ...(await detailOf(ctx, row!)), alertsRaised };
  },
});

export const discardAnamnesis = defineAction({
  ...base,
  id: 'anamnesis.responses.discard',
  method: 'POST',
  path: '/anamnesis/responses/{responseId}/discard',
  summary: S('Descartar rascunho de anamnese', 'Discard an anamnesis draft', 'Descartar borrador de anamnesis'),
  permission: PERM.RESPONSE_WRITE,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ responseId: zId(), reason: zReason() }),
  output: z.object({ ok: z.literal(true) }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const r = await loadResponse(ctx, input.responseId, true);
    await assertPatientAccess(ctx, PERM.RESPONSE_WRITE, await loadPatient(ctx, r.patientId));
    if (r.status !== 'draft') throw new AppError('conflict', { details: { reason: 'completed' } });
    await ctx.tx.update(anamnesisResponses).set({ deletedAt: ctx.services.now(), deletedBy: actor.userId, deletionReason: input.reason }).where(eq(anamnesisResponses.id, r.id));
    await ctx.audit({ action: 'anamnesis.responses.discard', targetType: 'anamnesis', targetId: r.id, reason: input.reason });
    return { ok: true as const };
  },
});

export const responseActions = [patientAnamneses, getAnamnesis, startAnamnesis, saveAnamnesis, completeAnamnesis, correctAnamnesis, discardAnamnesis];
