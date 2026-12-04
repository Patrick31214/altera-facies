import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { clinicalRecords, encodeCursor, newId, storedObjects, treatmentSessions, voiceDictationSegments, voiceDictations } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { iso, isoOrNull, pageLimit, readCursor, requireActor, S, zId, zIso, zLocale, zPageInput, zReason } from '../shared';
import { openJson, openText, sealJson, sealText } from '../clinical/crypto';
import { zStructuredDraft, type StructuredDraft } from './draft';
import { canOn, loadPatient, orgOf, ownScope } from '../clinical/shared';

/**
 * Voice Clinic dictations. A professional dictates in the browser (or the app); each recording is a
 * segment uploaded as a transient `voice_audio` file and submitted here explicitly (nothing is
 * transcribed by itself: law 15). The worker transcribes it with our own speech service, stores the
 * transcript encrypted, meters `speech.transcription` and deletes the audio for good (with evidence).
 * Dictations are private to their author.
 */
const TAGS = ['voice'];
export const VOICE_TRANSCRIBE_JOB = 'voice.transcribe';
export const MAX_SEGMENTS = 50;

export interface SegmentTranscript {
  readonly text: string;
  readonly language: string;
  readonly languageProbability: number | null;
  readonly segments: readonly { start: number; end: number; text: string }[];
  readonly model: string;
}

const zSegment = z.object({
  id: zId(),
  position: z.number().int(),
  status: z.enum(['queued', 'transcribing', 'transcribed', 'failed']),
  failureCode: z.string().nullable(),
  text: z.string().nullable(),
  language: z.string().nullable(),
  durationSeconds: z.number().nullable(),
  timings: z.array(z.object({ start: z.number(), end: z.number(), text: z.string() })),
  transcribedAt: zIso().nullable(),
  audio: z.object({ sha256: z.string().nullable(), byteSize: z.number().nullable(), contentType: z.string().nullable(), deletedAt: zIso().nullable() }),
  createdAt: zIso(),
});

export const zDictation = z.object({
  id: zId(),
  clinicId: zId(),
  patientId: zId().nullable(),
  sessionId: zId().nullable(),
  locale: zLocale(),
  /** empty: nothing submitted · transcribing: a segment is still being processed · ready · failed: every segment failed. */
  status: z.enum(['empty', 'transcribing', 'ready', 'failed']),
  transcript: z.string(),
  transcriptEdited: z.boolean(),
  audioSeconds: z.number(),
  segments: z.array(zSegment),
  draft: zStructuredDraft.nullable(),
  structuredAt: zIso().nullable(),
  recordId: zId().nullable(),
  archived: z.boolean(),
  createdAt: zIso(),
  updatedAt: zIso(),
});
export type DictationView = z.infer<typeof zDictation>;

type DictationRow = typeof voiceDictations.$inferSelect;
type SegmentRow = typeof voiceDictationSegments.$inferSelect;

export async function dictationView(ctx: Pick<ActionContext, 'tx' | 'services'>, d: DictationRow): Promise<DictationView> {
  const segs = await ctx.tx
    .select({ s: voiceDictationSegments, objectStatus: storedObjects.status })
    .from(voiceDictationSegments)
    .innerJoin(storedObjects, eq(storedObjects.id, voiceDictationSegments.objectId))
    .where(and(eq(voiceDictationSegments.dictationId, d.id), isNull(voiceDictationSegments.deletedAt)))
    .orderBy(asc(voiceDictationSegments.position));
  const segments = [];
  for (const { s, objectStatus } of segs) {
    const t = await openJson<SegmentTranscript>(ctx.services.crypto, 'voice_dictation_segments', 'transcript', s.id, s.transcriptCiphertext);
    // A file the scanner refused never reaches the speech service.
    const rejected = s.status === 'queued' && (objectStatus === 'quarantined' || objectStatus === 'rejected');
    segments.push({
      id: s.id,
      position: s.position,
      status: rejected ? ('failed' as const) : s.status,
      failureCode: rejected ? 'audio_rejected' : s.failureCode,
      text: t?.text ?? null,
      language: s.language,
      durationSeconds: s.durationSeconds === null ? null : Number(s.durationSeconds),
      timings: t ? t.segments.map((x) => ({ start: x.start, end: x.end, text: x.text })) : [],
      transcribedAt: isoOrNull(s.transcribedAt),
      audio: { sha256: s.audioSha256, byteSize: s.audioByteSize, contentType: s.audioContentType, deletedAt: isoOrNull(s.audioDeletedAt) },
      createdAt: iso(s.createdAt),
    });
  }
  const pending = segments.some((s) => s.status === 'queued' || s.status === 'transcribing');
  const status = segments.length === 0 ? 'empty' : pending ? 'transcribing' : segments.every((s) => s.status === 'failed') ? 'failed' : 'ready';
  const transcript = d.transcriptCiphertext ? await openText(ctx.services.crypto, 'voice_dictations', 'transcript', d.id, d.transcriptCiphertext) : '';
  const draft = await openJson<StructuredDraft>(ctx.services.crypto, 'voice_dictations', 'draft', d.id, d.draftCiphertext);
  return {
    id: d.id,
    clinicId: d.clinicId,
    patientId: d.patientId,
    sessionId: d.sessionId,
    locale: d.locale,
    status,
    transcript,
    transcriptEdited: d.transcriptEdited,
    audioSeconds: Number(d.audioSeconds),
    segments,
    draft,
    structuredAt: isoOrNull(d.structuredAt),
    recordId: d.recordId,
    archived: d.deletedAt !== null,
    createdAt: iso(d.createdAt),
    updatedAt: iso(d.updatedAt),
  };
}

/** Loads one of the person's own dictations (others' dictations do not exist for them). */
export async function loadOwnDictation(ctx: ActionContext, id: string, opts: { lock?: boolean; includeArchived?: boolean } = {}): Promise<DictationRow> {
  const actor = requireActor(ctx);
  const q = ctx.tx
    .select()
    .from(voiceDictations)
    .where(and(eq(voiceDictations.id, id), eq(voiceDictations.organizationId, orgOf(ctx)), eq(voiceDictations.userId, actor.userId), opts.includeArchived ? undefined : isNull(voiceDictations.deletedAt)));
  const [d] = opts.lock ? await q.for('update') : await q;
  if (!d) throw new AppError('not_found', { details: { resource: 'dictation' } });
  return d;
}

/** Resolves the patient/session a dictation is about and checks the person may write that record. */
async function resolveSubject(ctx: ActionContext, input: { patientId?: string | null; sessionId?: string | null }) {
  const actor = requireActor(ctx);
  let session: typeof treatmentSessions.$inferSelect | null = null;
  if (input.sessionId) {
    const [s] = await ctx.tx.select().from(treatmentSessions).where(and(eq(treatmentSessions.id, input.sessionId), eq(treatmentSessions.organizationId, orgOf(ctx)), isNull(treatmentSessions.deletedAt)));
    if (!s) throw new AppError('not_found', { details: { resource: 'session' } });
    if (input.patientId && input.patientId !== s.patientId) throw new AppError('validation_failed', { details: { fields: { patientId: 'session_mismatch' } } });
    session = s;
  }
  const patientId = session?.patientId ?? input.patientId ?? null;
  if (patientId) {
    const p = await loadPatient(ctx, patientId);
    const clinicId = session?.clinicId ?? ctx.tenant.clinicId;
    if (!canOn(ctx, 'clinical.record.write', clinicId, session?.professionalId ?? p.responsibleProfessionalId ?? actor.userId)) {
      throw new AppError('permission_denied', { details: { permission: 'clinical.record.write' } });
    }
  }
  return { patientId, sessionId: session?.id ?? null };
}

export const createDictation = defineAction({
  id: 'voice.dictations.create',
  method: 'POST',
  path: '/voice/dictations',
  summary: S('Começar um ditado (Voice Clinic)', 'Start a dictation (Voice Clinic)', 'Empezar un dictado (Voice Clinic)'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'voice.dictation.use',
  scope: ownScope,
  audit: 'mutation',
  ai: 'never',
  input: z.object({ patientId: zId().nullish(), sessionId: zId().nullish(), locale: zLocale().optional() }),
  output: zDictation,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const subject = await resolveSubject(ctx, input);
    const id = newId();
    const [row] = await ctx.tx
      .insert(voiceDictations)
      .values({ id, organizationId: orgOf(ctx), clinicId: ctx.tenant.clinicId!, userId: actor.userId, patientId: subject.patientId, sessionId: subject.sessionId, locale: input.locale ?? ctx.locale })
      .returning();
    await ctx.audit({ action: 'voice.dictations.create', targetType: 'voice_dictation', targetId: id, after: subject });
    return dictationView(ctx, row!);
  },
});

export const addSegment = defineAction({
  id: 'voice.dictations.segments.add',
  method: 'POST',
  path: '/voice/dictations/{dictationId}/segments',
  summary: S('Enviar uma gravação do ditado para transcrição', 'Send a dictation recording for transcription', 'Enviar una grabación del dictado a transcripción'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'voice.dictation.use',
  scope: ownScope,
  audit: 'mutation',
  ai: 'never',
  // Law 15: transcription costs money; the Founder's kill switch and limits are checked first.
  spend: { meter: 'speech.transcription' },
  input: z.object({ dictationId: zId(), objectId: zId() }),
  output: zDictation,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const d = await loadOwnDictation(ctx, input.dictationId, { lock: true });
    if (d.segmentCount >= MAX_SEGMENTS) throw new AppError('validation_failed', { details: { fields: { segments: 'too_many' }, max: MAX_SEGMENTS } });
    const [o] = await ctx.tx.select().from(storedObjects).where(and(eq(storedObjects.id, input.objectId), isNull(storedObjects.deletedAt)));
    // Only the person's own, just-uploaded dictation audio of this organization.
    if (!o || o.kind !== 'voice_audio' || o.organizationId !== d.organizationId || o.createdBy !== actor.userId) throw new AppError('not_found', { details: { resource: 'file' } });
    if (o.status === 'quarantined' || o.status === 'rejected') throw new AppError('file_rejected', { details: { status: o.status } });
    const [linked] = await ctx.tx.select({ id: voiceDictationSegments.id }).from(voiceDictationSegments).where(eq(voiceDictationSegments.objectId, o.id));
    if (linked) throw new AppError('already_exists', { details: { resource: 'segment' } });
    const segmentId = newId();
    await ctx.tx.insert(voiceDictationSegments).values({ id: segmentId, dictationId: d.id, organizationId: d.organizationId, position: d.segmentCount, objectId: o.id });
    const [row] = await ctx.tx.update(voiceDictations).set({ segmentCount: d.segmentCount + 1 }).where(eq(voiceDictations.id, d.id)).returning();
    await ctx.audit({ action: 'voice.dictations.segments.add', targetType: 'voice_dictation', targetId: d.id, metadata: { segmentId, objectId: o.id, byteSize: o.byteSize } });
    // A file already scanned goes to transcription now; otherwise the file pipeline's ready hook does it.
    if (o.status === 'available') {
      ctx.afterCommit(async () => {
        await ctx.services.jobs.enqueue(VOICE_TRANSCRIBE_JOB, { segmentId, organizationId: d.organizationId });
      });
    }
    return dictationView(ctx, row!);
  },
});

export const retrySegment = defineAction({
  id: 'voice.dictations.segments.retry',
  method: 'POST',
  path: '/voice/dictations/{dictationId}/segments/{segmentId}/retry',
  summary: S('Tentar transcrever de novo', 'Try the transcription again', 'Reintentar la transcripción'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'voice.dictation.use',
  scope: ownScope,
  audit: 'mutation',
  ai: 'never',
  spend: { meter: 'speech.transcription' },
  successStatus: 200,
  input: z.object({ dictationId: zId(), segmentId: zId() }),
  output: zDictation,
  handler: async (ctx, input) => {
    const d = await loadOwnDictation(ctx, input.dictationId, { lock: true });
    const [s] = await ctx.tx.select().from(voiceDictationSegments).where(and(eq(voiceDictationSegments.id, input.segmentId), eq(voiceDictationSegments.dictationId, d.id), isNull(voiceDictationSegments.deletedAt)));
    if (!s) throw new AppError('not_found', { details: { resource: 'segment' } });
    // Only a failure that kept the audio (the service was unavailable) can be retried.
    if (s.status !== 'failed' || s.audioDeletedAt) throw new AppError('invalid_state', { details: { status: s.status, audioDeleted: s.audioDeletedAt !== null } });
    await ctx.tx.update(voiceDictationSegments).set({ status: 'queued', failureCode: null }).where(eq(voiceDictationSegments.id, s.id));
    ctx.afterCommit(async () => {
      await ctx.services.jobs.enqueue(VOICE_TRANSCRIBE_JOB, { segmentId: s.id, organizationId: d.organizationId, retry: newId() });
    });
    return dictationView(ctx, d);
  },
});

export const getDictation = defineAction({
  id: 'voice.dictations.get',
  method: 'GET',
  path: '/voice/dictations/{dictationId}',
  summary: S('Ditado', 'Dictation', 'Dictado'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'voice.dictation.use',
  scope: ownScope,
  audit: 'read',
  ai: 'never',
  input: z.object({ dictationId: zId() }),
  output: zDictation,
  handler: async (ctx, input) => dictationView(ctx, await loadOwnDictation(ctx, input.dictationId, { includeArchived: true })),
});

const zListItem = z.object({
  id: zId(),
  patientId: zId().nullable(),
  sessionId: zId().nullable(),
  status: zDictation.shape.status,
  preview: z.string(),
  audioSeconds: z.number(),
  segmentCount: z.number().int(),
  recordId: zId().nullable(),
  createdAt: zIso(),
});

export const listDictations = defineAction({
  id: 'voice.dictations.list',
  method: 'GET',
  path: '/voice/dictations',
  summary: S('Meus ditados', 'My dictations', 'Mis dictados'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'voice.dictation.use',
  scope: ownScope,
  audit: 'read',
  ai: 'never',
  input: z.object({ sessionId: zId().optional(), patientId: zId().optional(), archived: z.enum(['true', 'false']).optional(), ...zPageInput }),
  output: z.object({ items: z.array(zListItem), nextCursor: z.string().nullable() }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const rows = await ctx.tx
      .select()
      .from(voiceDictations)
      .where(
        and(
          eq(voiceDictations.userId, actor.userId),
          eq(voiceDictations.organizationId, orgOf(ctx)),
          input.archived === 'true' ? sql`${voiceDictations.deletedAt} is not null` : isNull(voiceDictations.deletedAt),
          input.sessionId ? eq(voiceDictations.sessionId, input.sessionId) : undefined,
          input.patientId ? eq(voiceDictations.patientId, input.patientId) : undefined,
          cursor ? sql`(${voiceDictations.createdAt}, ${voiceDictations.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(voiceDictations.createdAt), desc(voiceDictations.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const ids = page.map((d) => d.id);
    const pending = ids.length
      ? await ctx.tx
          .select({ dictationId: voiceDictationSegments.dictationId, status: voiceDictationSegments.status })
          .from(voiceDictationSegments)
          .where(and(inArray(voiceDictationSegments.dictationId, ids), isNull(voiceDictationSegments.deletedAt)))
      : [];
    const items = [];
    for (const d of page) {
      const segs = pending.filter((p) => p.dictationId === d.id);
      const transcript = d.transcriptCiphertext ? await openText(ctx.services.crypto, 'voice_dictations', 'transcript', d.id, d.transcriptCiphertext) : '';
      const status = segs.length === 0 ? 'empty' : segs.some((s) => s.status === 'queued' || s.status === 'transcribing') ? 'transcribing' : segs.every((s) => s.status === 'failed') ? 'failed' : 'ready';
      items.push({
        id: d.id,
        patientId: d.patientId,
        sessionId: d.sessionId,
        status: status as 'empty',
        preview: transcript.slice(0, 160),
        audioSeconds: Number(d.audioSeconds),
        segmentCount: d.segmentCount,
        recordId: d.recordId,
        createdAt: iso(d.createdAt),
      });
    }
    const last = page[page.length - 1];
    return { items, nextCursor: rows.length > limit && last ? encodeCursor([iso(last.createdAt), last.id]) : null };
  },
});

export const updateDictation = defineAction({
  id: 'voice.dictations.update',
  method: 'PATCH',
  path: '/voice/dictations/{dictationId}',
  summary: S('Corrigir o ditado', 'Correct the dictation', 'Corregir el dictado'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'voice.dictation.use',
  scope: ownScope,
  audit: 'mutation',
  ai: 'never',
  input: z.object({
    dictationId: zId(),
    transcript: z.string().max(20_000).optional(),
    patientId: zId().nullish(),
    sessionId: zId().nullish(),
    /** The record confirmed from this dictation (set by the review screen after the confirmation). */
    recordId: zId().optional(),
  }),
  output: zDictation,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const d = await loadOwnDictation(ctx, input.dictationId, { lock: true });
    const set: Partial<typeof voiceDictations.$inferInsert> = {};
    const changed: string[] = [];
    if (input.transcript !== undefined) {
      set.transcriptCiphertext = sealText(ctx.services.crypto, 'voice_dictations', 'transcript', d.id, input.transcript);
      set.transcriptEdited = true;
      changed.push('transcript');
    }
    if (input.patientId !== undefined || input.sessionId !== undefined) {
      const subject = await resolveSubject(ctx, { patientId: input.patientId === undefined ? d.patientId : input.patientId, sessionId: input.sessionId === undefined ? d.sessionId : input.sessionId });
      set.patientId = subject.patientId;
      set.sessionId = subject.sessionId;
      changed.push('subject');
    }
    if (input.recordId) {
      const [r] = await ctx.tx.select().from(clinicalRecords).where(and(eq(clinicalRecords.id, input.recordId), eq(clinicalRecords.organizationId, d.organizationId), isNull(clinicalRecords.deletedAt)));
      if (!r || (r.professionalId !== actor.userId && r.createdBy !== actor.userId)) throw new AppError('not_found', { details: { resource: 'record' } });
      set.recordId = r.id;
      changed.push('record');
    }
    const [row] = changed.length ? await ctx.tx.update(voiceDictations).set(set).where(eq(voiceDictations.id, d.id)).returning() : [d];
    // The transcript is clinical content: the audit keeps what changed, never the text.
    await ctx.audit({ action: 'voice.dictations.update', targetType: 'voice_dictation', targetId: d.id, metadata: { changed, transcriptLength: input.transcript?.length ?? null, recordId: input.recordId ?? null } });
    return dictationView(ctx, row!);
  },
});

/** Stores the last structured draft on the dictation (encrypted). */
export async function saveDraftOnDictation(ctx: ActionContext, dictationId: string, draft: StructuredDraft): Promise<void> {
  const d = await loadOwnDictation(ctx, dictationId, { lock: true });
  await ctx.tx
    .update(voiceDictations)
    .set({ draftCiphertext: sealJson(ctx.services.crypto, 'voice_dictations', 'draft', d.id, draft), structuredAt: ctx.services.now() })
    .where(eq(voiceDictations.id, d.id));
}

export const archiveDictation = defineAction({
  id: 'voice.dictations.archive',
  method: 'POST',
  path: '/voice/dictations/{dictationId}/archive',
  summary: S('Arquivar ditado', 'Archive dictation', 'Archivar dictado'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'voice.dictation.use',
  scope: ownScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ dictationId: zId(), reason: zReason() }),
  output: zDictation,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const d = await loadOwnDictation(ctx, input.dictationId, { lock: true });
    const [row] = await ctx.tx.update(voiceDictations).set({ deletedAt: ctx.services.now(), deletedBy: actor.userId, deletionReason: input.reason }).where(eq(voiceDictations.id, d.id)).returning();
    // Audio that was kept for a retry is not needed any more: it is removed for good (with evidence).
    const kept = await ctx.tx
      .select({ s: voiceDictationSegments, o: storedObjects })
      .from(voiceDictationSegments)
      .innerJoin(storedObjects, eq(storedObjects.id, voiceDictationSegments.objectId))
      .where(and(eq(voiceDictationSegments.dictationId, d.id), isNull(voiceDictationSegments.audioDeletedAt)));
    for (const { s, o } of kept) {
      if (s.status === 'queued' || s.status === 'transcribing') continue;
      await ctx.tx.update(storedObjects).set({ deletedAt: ctx.services.now(), deletedBy: ctx.actor?.userId ?? null, deletionReason: 'transient_audio_discarded' }).where(eq(storedObjects.id, o.id));
      await ctx.tx.update(voiceDictationSegments).set({ audioSha256: o.sha256, audioByteSize: o.byteSize, audioContentType: o.contentType ?? o.declaredContentType, audioDeletedAt: ctx.services.now() }).where(eq(voiceDictationSegments.id, s.id));
      ctx.afterCommit(() => ctx.services.storage.deleteTransient(o.objectKey));
    }
    await ctx.audit({ action: 'voice.dictations.archive', targetType: 'voice_dictation', targetId: d.id, reason: input.reason, metadata: { audioRemoved: kept.length } });
    return dictationView(ctx, row!);
  },
});

export const restoreDictation = defineAction({
  id: 'voice.dictations.restore',
  method: 'POST',
  path: '/voice/dictations/{dictationId}/restore',
  summary: S('Restaurar ditado', 'Restore dictation', 'Restaurar dictado'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'voice.dictation.use',
  scope: ownScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ dictationId: zId() }),
  output: zDictation,
  handler: async (ctx, input) => {
    const d = await loadOwnDictation(ctx, input.dictationId, { lock: true, includeArchived: true });
    if (!d.deletedAt) return dictationView(ctx, d);
    const [row] = await ctx.tx.update(voiceDictations).set({ deletedAt: null, deletedBy: null, deletionReason: null }).where(eq(voiceDictations.id, d.id)).returning();
    return dictationView(ctx, row!);
  },
});

export const dictationActions = [createDictation, addSegment, retrySegment, getDictation, listDictations, updateDictation, archiveDictation, restoreDictation];
export type { SegmentRow };
