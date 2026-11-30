import { createHash } from 'node:crypto';
import type Anthropic from '@anthropic-ai/sdk';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext } from '@af/db';
import { fileReadyHooks, newObjectKey, sealBuffer, SpeechServiceError, transcribeSegment, type SpeechClient, type SpeechResult } from '../src/index';
import { clinicFixture, type ClinicFixture } from './clinic-fixture';
import { call, createHarness, expectCode, makeFounder, type Harness, type Session } from './harness';

let h: Harness;
let c: ClinicFixture;
let other: ClinicFixture;
let pro: Session;
let pro2: Session;
let rec: Session;
let patientId: string;
let sessionId: string;

type Dictation = {
  id: string;
  status: string;
  transcript: string;
  transcriptEdited: boolean;
  audioSeconds: number;
  sessionId: string | null;
  patientId: string | null;
  segments: { id: string; status: string; failureCode: string | null; text: string | null; timings: unknown[]; audio: { sha256: string | null; byteSize: number | null; deletedAt: string | null } }[];
  draft: Draft | null;
  recordId: string | null;
  archived: boolean;
};
type Draft = {
  patientId: string | null;
  sessionId: string | null;
  transcript: string;
  applications: { id: string; productKind: string; region: { id: string; side: string }; quantity: { value: number; unit: string }; lot: { code: string; productId?: string | null } | null }[];
  intercurrences: string[] | null;
  returnInDays: number | null;
  returnDate: string | null;
  notes: string | null;
  warnings: { code: string; applicationId: string | null; detail: string | null }[];
};

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const toolUse = (input: unknown) => ({ type: 'tool_use', id: `tu_${Math.random().toString(36).slice(2)}`, name: 'record_draft', input, caller: { type: 'direct' } }) as unknown as Anthropic.ToolUseBlock;

/** A WebM header so the bytes look like real browser audio. */
const webm = (n: number) => Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from(`opus-audio-${n}-`.repeat(50))]);

class FakeSpeech implements SpeechClient {
  calls: { bytes: number; language: string; sha: string }[] = [];
  next: (SpeechResult | Error)[] = [];
  transcribe(audio: Buffer, opts: { language: 'pt-BR' | 'en' | 'es' | 'auto'; contentType: string }): Promise<SpeechResult> {
    this.calls.push({ bytes: audio.length, language: opts.language, sha: sha(audio) });
    const r = this.next.shift();
    if (!r) return Promise.reject(new Error('no scripted answer'));
    return r instanceof Error ? Promise.reject(r) : Promise.resolve(r);
  }
}
const said = (text: string, seconds: number): SpeechResult => ({
  text,
  language: 'pt',
  languageProbability: 0.99,
  durationSeconds: seconds,
  speechSeconds: seconds - 0.5,
  segments: [{ id: 0, start: 0, end: seconds, text }],
  model: 'whisper-test',
  processingMs: 120,
});

/** Uploads dictation audio as the browser does, then runs what the file pipeline does (encrypt, available, ready hooks). */
async function uploadAudio(s: Session, bytes: Buffer, opts: { process?: boolean } = {}): Promise<string> {
  const u = await call<{ uploadId: string }>(h, 'uploads.create', { kind: 'voice_audio', contentType: 'audio/webm', byteSize: bytes.length, sha256: sha(bytes) }, { session: s, tenant: c.tenant });
  const part = await call<{ partNumber: number; etag: string; sha256: string }>(h, 'uploads.parts.put', { uploadId: u.uploadId, partNumber: 1, sha256: sha(bytes) }, { session: s, tenant: c.tenant, rawBody: bytes });
  const done = await call<{ objectId: string }>(h, 'uploads.complete', { uploadId: u.uploadId, parts: [part] }, { session: s, tenant: c.tenant });
  if (opts.process !== false) await makeAvailable(done.objectId, bytes);
  return done.objectId;
}

async function makeAvailable(objectId: string, bytes: Buffer) {
  const key = newObjectKey(h.services.crypto, objectId);
  const sealed = sealBuffer(key.dek, objectId, 'original', bytes);
  const [o] = await withContext(h.services.db, { scope: 'system' }, (tx) =>
    tx.execute<{ object_key: string; organization_id: string; clinic_id: string; kind: string; created_by: string; metadata: Record<string, string> }>(
      sql`update stored_objects set status = 'available', content_type = 'audio/webm', dek_ciphertext = ${key.dekCiphertext}, iv = ${sealed.iv}, auth_tag = ${sealed.authTag}, stored_byte_size = ${sealed.ciphertext.length}
          where id = ${objectId} returning object_key, organization_id, clinic_id, kind, created_by, metadata`,
    ),
  ).then((r) => r.rows);
  await h.storage.put(o!.object_key, sealed.ciphertext, { contentType: 'application/octet-stream' });
  for (const hook of fileReadyHooks('voice_audio')) {
    await hook(h.services, { id: objectId, organizationId: o!.organization_id, clinicId: o!.clinic_id, kind: o!.kind, patientId: null, ownerType: null, ownerId: null, createdBy: o!.created_by, metadata: o!.metadata });
  }
}

const ledger = async (key: string) =>
  (await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ quantity: number; meter_key: string; actor_user_id: string; source_type: string }>(sql`select quantity, meter_key, actor_user_id, source_type from spend_ledger where idempotency_key = ${key}`))).rows;

beforeAll(async () => {
  h = await createHarness('voice');
  const founder = await makeFounder(h);
  c = await clinicFixture(h, { founder });
  other = await clinicFixture(h, { founder });
  pro = await c.member('professional', 'pro@voice.test', 'Dra. Paula');
  pro2 = await c.member('professional', 'pro2@voice.test', 'Dr. Rui');
  rec = await c.member('reception', 'rec@voice.test', 'Rita');
  patientId = (await call<{ id: string }>(h, 'patients.create', { fullName: 'Helena Duarte Ribeiro', socialName: 'Helena Duarte' }, { session: c.owner, tenant: c.tenant })).id;
  sessionId = (await call<{ id: string }>(h, 'sessions.create', { patientId, startsAt: new Date().toISOString(), procedureSummary: 'Toxina · terço superior' }, { session: pro, tenant: c.tenant })).id;
  const toxin = await call<{ id: string }>(h, 'stock.products.create', { kind: 'toxin', name: 'Toxina A 100U', stockUnit: 'U', quantityPerPackage: 100 }, { session: c.owner, tenant: c.tenant });
  const filler = await call<{ id: string }>(h, 'stock.products.create', { kind: 'filler', name: 'AH Lábios 1 ml', stockUnit: 'ml', quantityPerPackage: 1 }, { session: c.owner, tenant: c.tenant });
  await call(h, 'stock.lots.receive', { productId: toxin.id, code: 'TX-88A1', expiresOn: day(300), packages: 1 }, { session: c.owner, tenant: c.tenant });
  await call(h, 'stock.lots.receive', { productId: filler.id, code: 'AH-23F9', expiresOn: day(300), packages: 2 }, { session: c.owner, tenant: c.tenant });
});
afterAll(() => h.close());

describe('dictations (permissions, privacy)', () => {
  it('a professional dictates for a session; reception and other organizations cannot', async () => {
    const d = await call<Dictation>(h, 'voice.dictations.create', { sessionId }, { session: pro, tenant: c.tenant });
    expect(d).toMatchObject({ status: 'empty', transcript: '', sessionId, patientId, segments: [] });
    await expectCode(call(h, 'voice.dictations.create', {}, { session: rec, tenant: c.tenant }), 'permission_denied');
    await expectCode(call(h, 'voice.dictations.create', { sessionId }, { session: other.owner, tenant: other.tenant }), 'not_found');
    // A dictation is private to its author.
    await expectCode(call(h, 'voice.dictations.get', { dictationId: d.id }, { session: pro2, tenant: c.tenant }), 'not_found');
    await expectCode(call(h, 'voice.dictations.get', { dictationId: d.id }, { session: c.owner, tenant: c.tenant }), 'not_found');
    const mine = await call<{ items: { id: string }[] }>(h, 'voice.dictations.list', {}, { session: pro, tenant: c.tenant });
    expect(mine.items.map((i) => i.id)).toContain(d.id);
    expect((await call<{ items: unknown[] }>(h, 'voice.dictations.list', {}, { session: pro2, tenant: c.tenant })).items).toEqual([]);
  });

  it('only voice_audio the person uploaded can be submitted', async () => {
    const d = await call<Dictation>(h, 'voice.dictations.create', {}, { session: pro, tenant: c.tenant });
    const objectId = await uploadAudio(pro2, webm(1), { process: false });
    await expectCode(call(h, 'voice.dictations.segments.add', { dictationId: d.id, objectId }, { session: pro, tenant: c.tenant }), 'not_found');
  });
});

describe('transcription (speech service, metering, audio deleted for good)', () => {
  const speech = new FakeSpeech();
  let dictation: Dictation;

  it('a submitted segment is queued; the file-ready hook enqueues it; the worker transcribes, meters and deletes the audio', async () => {
    dictation = await call<Dictation>(h, 'voice.dictations.create', { sessionId }, { session: pro, tenant: c.tenant });
    const bytes = webm(2);
    const objectId = await uploadAudio(pro, bytes, { process: false });
    h.jobs.take('voice.transcribe');
    const queued = await call<Dictation>(h, 'voice.dictations.segments.add', { dictationId: dictation.id, objectId }, { session: pro, tenant: c.tenant });
    expect(queued.status).toBe('transcribing');
    expect(h.jobs.take('voice.transcribe')).toEqual([]); // not scanned yet: the ready hook will do it
    await makeAvailable(objectId, bytes);
    const jobs = h.jobs.take('voice.transcribe');
    expect(jobs).toHaveLength(1);
    const { segmentId } = jobs[0]!.data as { segmentId: string };
    expect(segmentId).toBe(queued.segments[0]!.id);

    speech.next.push(said('Aplicado toxina A, quatro unidades na glabela, lote TX-88A1.', 41.2));
    const out = await transcribeSegment(h.services, speech, segmentId, { finalAttempt: false });
    expect(out).toEqual({ status: 'transcribed', seconds: 42 });
    expect(speech.calls[0]).toEqual({ bytes: bytes.length, language: 'pt-BR', sha: sha(bytes) });

    const after = await call<Dictation>(h, 'voice.dictations.get', { dictationId: dictation.id }, { session: pro, tenant: c.tenant });
    expect(after.status).toBe('ready');
    expect(after.transcript).toBe('Aplicado toxina A, quatro unidades na glabela, lote TX-88A1.');
    expect(after.audioSeconds).toBe(41.2);
    expect(after.segments[0]).toMatchObject({ status: 'transcribed', text: 'Aplicado toxina A, quatro unidades na glabela, lote TX-88A1.', audio: { sha256: sha(bytes), byteSize: bytes.length } });
    expect(after.segments[0]!.audio.deletedAt).not.toBeNull();
    expect(after.segments[0]!.timings).toHaveLength(1);

    // Encrypted at rest; the audio bytes are gone; the object row is soft-deleted with the reason.
    const raw = await withContext(h.services.db, { scope: 'system' }, (tx) =>
      tx.execute<{ t: string; s: string; deleted: string | null; reason: string | null; key: string }>(
        sql`select d.transcript_ciphertext t, s.transcript_ciphertext s, o.deleted_at deleted, o.deletion_reason reason, o.object_key key
            from voice_dictations d join voice_dictation_segments s on s.dictation_id = d.id join stored_objects o on o.id = s.object_id where d.id = ${dictation.id}`,
      ),
    );
    expect(raw.rows[0]!.t).toMatch(/^v1\./);
    expect(raw.rows[0]!.t).not.toContain('toxina');
    expect(raw.rows[0]!.s).not.toContain('toxina');
    expect(raw.rows[0]!.reason).toBe('transient_audio_processed');
    expect(raw.rows[0]!.deleted).not.toBeNull();
    expect(await h.storage.head(raw.rows[0]!.key)).toBeNull();

    // Metered after the work, per audio second, once.
    expect(await ledger(`speech:${segmentId}`)).toEqual([{ quantity: 42, meter_key: 'speech.transcription', actor_user_id: pro.userId, source_type: 'job' }]);
    expect(await transcribeSegment(h.services, speech, segmentId, { finalAttempt: false })).toEqual({ status: 'skipped', reason: 'already_transcribed' });
    expect(await ledger(`speech:${segmentId}`)).toHaveLength(1);
    expect(h.realtime.published.some((p) => p.channel === `user:${pro.userId}` && p.event.type === 'voice.dictation.updated')).toBe(true);
  });

  it('a second segment continues the transcript; an edited transcript keeps the edits', async () => {
    const bytes = webm(3);
    const objectId = await uploadAudio(pro, bytes);
    h.jobs.take('voice.transcribe');
    const d = await call<Dictation>(h, 'voice.dictations.segments.add', { dictationId: dictation.id, objectId }, { session: pro, tenant: c.tenant });
    const seg = d.segments[1]!;
    expect(h.jobs.take('voice.transcribe').map((j) => (j.data as { segmentId: string }).segmentId)).toEqual([seg.id]);
    await call(h, 'voice.dictations.update', { dictationId: dictation.id, transcript: 'Aplicado toxina A, 4 U na glabela, lote TX-88A1.' }, { session: pro, tenant: c.tenant });
    speech.next.push(said('Lábio superior 0,4 ml, lote AH-23F9. Sem intercorrências. Retorno em 14 dias.', 9.6));
    await transcribeSegment(h.services, speech, seg.id, { finalAttempt: false });
    const after = await call<Dictation>(h, 'voice.dictations.get', { dictationId: dictation.id }, { session: pro, tenant: c.tenant });
    expect(after.transcript).toBe('Aplicado toxina A, 4 U na glabela, lote TX-88A1. Lábio superior 0,4 ml, lote AH-23F9. Sem intercorrências. Retorno em 14 dias.');
    expect(after.transcriptEdited).toBe(true);
    // The audit keeps the change, never the clinical text.
    const audit = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ m: unknown }>(sql`select metadata m from audit_events where action = 'voice.dictations.update' and target_id = ${dictation.id}`));
    expect(JSON.stringify(audit.rows)).not.toContain('glabela');
  });

  it('bad audio fails for good (audio deleted); an unavailable service keeps the audio for a retry', async () => {
    const d = await call<Dictation>(h, 'voice.dictations.create', {}, { session: pro, tenant: c.tenant });
    const b1 = webm(4);
    const o1 = await uploadAudio(pro, b1);
    const s1 = (await call<Dictation>(h, 'voice.dictations.segments.add', { dictationId: d.id, objectId: o1 }, { session: pro, tenant: c.tenant })).segments[0]!.id;
    speech.next.push(new SpeechServiceError('audio_unreadable', 422, false));
    expect(await transcribeSegment(h.services, speech, s1, { finalAttempt: false })).toEqual({ status: 'failed', reason: 'audio_unreadable' });

    const b2 = webm(5);
    const o2 = await uploadAudio(pro, b2);
    const s2 = (await call<Dictation>(h, 'voice.dictations.segments.add', { dictationId: d.id, objectId: o2 }, { session: pro, tenant: c.tenant })).segments[1]!.id;
    speech.next.push(new SpeechServiceError('busy', 503, true));
    await expect(transcribeSegment(h.services, speech, s2, { finalAttempt: false })).rejects.toThrow(/busy/);
    speech.next.push(new SpeechServiceError('busy', 503, true));
    expect(await transcribeSegment(h.services, speech, s2, { finalAttempt: true })).toEqual({ status: 'failed', reason: 'speech_unavailable' });
    let view = await call<Dictation>(h, 'voice.dictations.get', { dictationId: d.id }, { session: pro, tenant: c.tenant });
    expect(view.status).toBe('failed');
    expect(view.segments[0]).toMatchObject({ status: 'failed', failureCode: 'audio_unreadable' });
    expect(view.segments[0]!.audio.deletedAt).not.toBeNull();
    expect(view.segments[1]).toMatchObject({ status: 'failed', failureCode: 'speech_unavailable' });
    expect(view.segments[1]!.audio.deletedAt).toBeNull();
    // Nothing was metered for work that did not happen.
    expect(await ledger(`speech:${s1}`)).toEqual([]);

    // The person retries explicitly (guarded by the spend limits); a deleted audio cannot be retried.
    await expectCode(call(h, 'voice.dictations.segments.retry', { dictationId: d.id, segmentId: s1 }, { session: pro, tenant: c.tenant }), 'invalid_state');
    h.jobs.take('voice.transcribe');
    view = await call<Dictation>(h, 'voice.dictations.segments.retry', { dictationId: d.id, segmentId: s2 }, { session: pro, tenant: c.tenant });
    expect(view.segments[1]!.status).toBe('queued');
    expect(h.jobs.take('voice.transcribe')).toHaveLength(1);
    speech.next.push(said('Retorno em sete dias.', 3));
    expect((await transcribeSegment(h.services, speech, s2, { finalAttempt: false })).status).toBe('transcribed');
  });

  it('the kill switch stops transcription from starting', async () => {
    const d = await call<Dictation>(h, 'voice.dictations.create', {}, { session: pro, tenant: c.tenant });
    const o = await uploadAudio(pro, webm(6));
    await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute(sql`insert into spend_kill_switches (id, scope_type, organization_id, reason) values (af_uuidv7(), 'organization', ${c.orgId}, 'test')`));
    try {
      await expectCode(call(h, 'voice.dictations.segments.add', { dictationId: d.id, objectId: o }, { session: pro, tenant: c.tenant }), 'spend_paused');
    } finally {
      await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute(sql`update spend_kill_switches set released_at = now() where organization_id = ${c.orgId}`));
    }
  });

  it('archiving removes audio kept for a retry (with evidence) and can be restored', async () => {
    const d = await call<Dictation>(h, 'voice.dictations.create', {}, { session: pro, tenant: c.tenant });
    const o = await uploadAudio(pro, webm(7));
    const s = (await call<Dictation>(h, 'voice.dictations.segments.add', { dictationId: d.id, objectId: o }, { session: pro, tenant: c.tenant })).segments[0]!.id;
    speech.next.push(new SpeechServiceError('busy', 503, true));
    await transcribeSegment(h.services, speech, s, { finalAttempt: true });
    const archived = await call<Dictation>(h, 'voice.dictations.archive', { dictationId: d.id, reason: 'ditado repetido' }, { session: pro, tenant: c.tenant });
    expect(archived.archived).toBe(true);
    expect(archived.segments[0]!.audio.deletedAt).not.toBeNull();
    expect((await call<{ items: { id: string }[] }>(h, 'voice.dictations.list', {}, { session: pro, tenant: c.tenant })).items.map((i) => i.id)).not.toContain(d.id);
    expect((await call<Dictation>(h, 'voice.dictations.restore', { dictationId: d.id }, { session: pro, tenant: c.tenant })).archived).toBe(false);
  });
});

describe('records.drafts.structure (AI proposal for a human to review)', () => {
  it('structures a transcript: minimised for the model, lots checked against stock, metered, nothing saved as a record', async () => {
    const d = await call<Dictation>(h, 'voice.dictations.create', { sessionId }, { session: pro, tenant: c.tenant });
    h.ai.push((req) => {
      const prompt = JSON.stringify(req.messages);
      // The patient's name never reaches the model.
      expect(prompt).not.toContain('Helena');
      expect(prompt).toContain('Paciente·');
      expect(prompt).toContain('TX-88A1');
      return {
        content: [
          toolUse({
            applications: [
              { productKind: 'toxin', region: { id: 'glabella', side: 'midline' }, quantity: { value: 4, unit: 'U' }, lotCode: 'tx88a1' },
              { productKind: 'toxin', region: { id: 'corrugator', side: 'left' }, quantity: { value: 4, unit: 'U' }, lotCode: 'TX-88A1' },
              { productKind: 'filler', region: { id: 'upper_lip', side: 'midline' }, quantity: { value: 0.4, unit: 'ml' }, lotCode: 'AH-23F9' },
              { productKind: 'filler', region: { id: 'cheekz', side: 'left' }, quantity: { value: null, unit: 'ml' }, lotCode: 'ZZ-0000' },
            ],
            intercurrences: [],
            returnInDays: 14,
            notes: 'Paciente·0000 tolerou bem.',
            unparsedFragments: [],
          }),
        ],
        usage: { inputTokens: 1800, outputTokens: 300, cacheReadTokens: 0, cacheWriteTokens: 900 },
      };
    });
    const transcript = 'Helena Duarte: aplicado toxina A, quatro unidades na glabela e quatro no corrugador esquerdo, lote TX-88A1. Lábio superior 0,4 ml, lote AH-23F9. Sem intercorrências. Retorno em 14 dias. CPF 529.982.247-25.';
    const draft = await call<Draft>(h, 'records.drafts.structure', { sessionId, transcript, locale: 'pt-BR', dictationId: d.id }, { session: pro, tenant: c.tenant });
    expect(JSON.stringify(h.ai.requests.at(-1)!.messages)).not.toContain('529.982.247-25');
    expect(draft).toMatchObject({ sessionId, patientId, transcript, intercurrences: [], returnInDays: 14 });
    expect(draft.applications).toHaveLength(4);
    expect(draft.applications[0]).toMatchObject({ productKind: 'toxin', region: { id: 'glabella', side: 'midline' }, quantity: { value: 4, unit: 'U' }, lot: { code: 'TX-88A1' } });
    expect(draft.applications[2]!.lot).toMatchObject({ code: 'AH-23F9' });
    const codes = draft.warnings.map((w) => w.code).sort();
    expect(codes).toEqual(['lot_not_in_stock', 'quantity_missing', 'region_unknown']);
    expect(draft.warnings.every((w) => w.applicationId === draft.applications[3]!.id)).toBe(true);

    // Nothing became a record; the draft is kept (encrypted) on the dictation; the model call was metered.
    const records = await call<{ items: unknown[] }>(h, 'records.by_patient', { patientId }, { session: pro, tenant: c.tenant });
    expect(records.items).toEqual([]);
    expect((await call<Dictation>(h, 'voice.dictations.get', { dictationId: d.id }, { session: pro, tenant: c.tenant })).draft?.applications).toHaveLength(4);
    const metered = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ meter_key: string; quantity: number }>(sql`select meter_key, quantity from spend_ledger where idempotency_key like 'voice-structure:%' order by meter_key`));
    expect(metered.rows).toEqual([
      { meter_key: 'ai.tokens.cache_write', quantity: 900 },
      { meter_key: 'ai.tokens.input', quantity: 1800 },
      { meter_key: 'ai.tokens.output', quantity: 300 },
    ]);
    const audit = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute(sql`select metadata from audit_events where action = 'records.drafts.structure'`));
    expect(JSON.stringify(audit.rows)).not.toContain('glabela');

    // A person reviews (fixes the last application away) and confirms through an AI proposal: now it is a record.
    const reviewed = { ...draft, applications: draft.applications.slice(0, 3), warnings: [] };
    const proposal = await call<{ id: string; status: string }>(h, 'ai.proposal.create', { actionId: 'records.create', input: reviewed, rationale: 'voice_clinic.dictation' }, { session: pro, tenant: c.tenant });
    expect(proposal.status).toBe('pending');
    const confirmed = await call<{ status: string; result: { recordId: string; status: string; applications: unknown[] } }>(h, 'ai.proposal.confirm', { proposalId: proposal.id }, { session: pro, tenant: c.tenant });
    expect(confirmed.status).toBe('executed');
    expect(confirmed.result).toMatchObject({ status: 'draft' });
    expect(confirmed.result.applications).toHaveLength(3);
    const linked = await call<Dictation>(h, 'voice.dictations.update', { dictationId: d.id, recordId: confirmed.result.recordId }, { session: pro, tenant: c.tenant });
    expect(linked.recordId).toBe(confirmed.result.recordId);
  });

  it('the AI is never faked: unconfigured, refused or unstructured answers are errors', async () => {
    h.ai.push(() => ({ content: [{ type: 'text', text: 'Não sei.', citations: null } as unknown as Anthropic.TextBlock] }));
    await expectCode(call(h, 'records.drafts.structure', { transcript: 'Toxina na testa.' }, { session: pro, tenant: c.tenant }), 'ai_unavailable');
    h.ai.push(() => ({ content: [], stopReason: 'refusal' }));
    await expectCode(call(h, 'records.drafts.structure', { transcript: 'Toxina na testa.' }, { session: pro, tenant: c.tenant }), 'ai_refused');
    await expectCode(call(h, 'records.drafts.structure', { transcript: 'Toxina na testa.' }, { session: rec, tenant: c.tenant }), 'permission_denied');
    await expectCode(call(h, 'records.drafts.structure', { transcript: '' }, { session: pro, tenant: c.tenant }), 'validation_failed');
  });
});
