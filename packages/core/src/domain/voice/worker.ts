import { createHash, createHmac } from 'node:crypto';
import type { Readable } from 'node:stream';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { storedObjects, voiceDictationSegments, voiceDictations, withContext } from '@af/db';
import type { Services } from '../../actions/types';
import { auditDetached } from '../../actions/executor';
import { onFileReady } from '../../platform/file-kinds';
import { openObjectKey, openStream } from '../../platform/envelope';
import { userChannel } from '../../platform/realtime';
import { openJson, openText, sealJson, sealText } from '../clinical/crypto';
import { VOICE_TRANSCRIBE_JOB, type SegmentTranscript } from './dictations';

/**
 * The worker side of Voice Clinic: the speech service client (HMAC, contracts §4 with the service's own
 * key) and the transcription of one segment: decrypt the audio, transcribe it, store the transcript
 * encrypted, meter `speech.transcription` per audio second, then delete the audio for good and keep the
 * deletion evidence.
 */
export const SPEECH_METER = 'speech.transcription';
export { VOICE_TRANSCRIBE_JOB };

export interface SpeechResult {
  readonly text: string;
  readonly language: string;
  readonly languageProbability: number | null;
  readonly durationSeconds: number;
  readonly speechSeconds: number | null;
  readonly segments: readonly { id: number; start: number; end: number; text: string }[];
  readonly model: string;
  readonly processingMs: number;
}

export interface SpeechClient {
  transcribe(audio: Buffer, opts: { readonly language: 'pt-BR' | 'en' | 'es' | 'auto'; readonly contentType: string }): Promise<SpeechResult>;
}

/** A failure of the speech service. `retryable`: busy, not ready, network (the job retries with backoff). */
export class SpeechServiceError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    readonly retryable: boolean,
  ) {
    super(`speech service: ${code} (${status})`);
    this.name = 'SpeechServiceError';
  }
}

/** Reference implementation of the service signature (contracts §4). */
export function speechSignature(key: string, timestamp: string, method: string, path: string, body: Buffer): string {
  const digest = createHash('sha256').update(body).digest('hex');
  return createHmac('sha256', key).update(`${timestamp}\n${method.toUpperCase()}\n${path}\n${digest}`).digest('hex');
}

export interface SpeechConfig {
  readonly url: string;
  readonly key: string;
  readonly timeoutMs: number;
}

/** SPEECH_URL and SPEECH_HMAC_KEY (≥ 32 characters) from the worker's environment; null when not set. */
export function speechConfigFromEnv(env: Record<string, string | undefined>): SpeechConfig | null {
  const url = env.SPEECH_URL?.trim();
  const key = env.SPEECH_HMAC_KEY ?? '';
  if (!url) return null;
  if (!/^https?:\/\/[^\s]+$/.test(url)) throw new Error('SPEECH_URL must be an http(s) URL');
  if (key.length < 32) throw new Error('SPEECH_HMAC_KEY must be at least 32 characters');
  const timeout = Number(env.SPEECH_TIMEOUT_MS ?? 600_000);
  return { url: url.replace(/\/+$/, ''), key, timeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : 600_000 };
}

export class HttpSpeechClient implements SpeechClient {
  constructor(
    private readonly config: SpeechConfig,
    private readonly doFetch: typeof fetch = fetch,
    private readonly clock: () => number = () => Date.now(),
  ) {}

  async transcribe(audio: Buffer, opts: { language: 'pt-BR' | 'en' | 'es' | 'auto'; contentType: string }): Promise<SpeechResult> {
    const path = `/v1/transcriptions/${opts.language}`;
    const ts = String(Math.floor(this.clock() / 1000));
    let res: Response;
    try {
      res = await this.doFetch(`${this.config.url}${path}`, {
        method: 'POST',
        headers: { 'content-type': opts.contentType, 'x-af-timestamp': ts, 'x-af-signature': speechSignature(this.config.key, ts, 'POST', path, audio) },
        body: new Uint8Array(audio),
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch (error) {
      throw Object.assign(new SpeechServiceError('unreachable', 0, true), { cause: error });
    }
    if (res.ok) return (await res.json()) as SpeechResult;
    let code = `http_${res.status}`;
    try {
      code = ((await res.json()) as { error?: { code?: string } }).error?.code ?? code;
    } catch {
      // keep the status
    }
    // 5xx/429 and an auth/clock problem on our side are transient; bad audio is not.
    const retryable = res.status >= 500 || res.status === 429 || res.status === 401;
    throw new SpeechServiceError(code, res.status, retryable);
  }
}

async function streamToBuffer(s: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of s) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c as Uint8Array));
  return Buffer.concat(chunks);
}

type ObjectRow = typeof storedObjects.$inferSelect;

/** The audio's plaintext bytes (clinical files are envelope-encrypted at rest). */
async function readAudio(services: Services, o: ObjectRow): Promise<Buffer> {
  let stream: Readable = await services.storage.get(o.objectKey);
  if (o.clinical) {
    if (!o.dekCiphertext || !o.iv || !o.authTag) throw new Error(`stored object ${o.id} has no envelope`);
    const dek = await openObjectKey(services.crypto, o.id, o.dekCiphertext);
    stream = openStream(stream, dek, o.id, 'original', o.iv, o.authTag);
  }
  return streamToBuffer(stream);
}

/** Deletes the audio bytes for good and keeps the evidence (hash, size, type, time) on the segment. */
async function deleteAudio(services: Services, segmentId: string, o: ObjectRow, reason: string): Promise<void> {
  await services.storage.deleteTransient(o.objectKey);
  for (const d of o.derivatives) await services.storage.deleteTransient(d.objectKey);
  const now = services.now();
  await withContext(services.db, { scope: 'system' }, async (tx) => {
    await tx.update(storedObjects).set({ deletedAt: now, deletionReason: reason }).where(and(eq(storedObjects.id, o.id), isNull(storedObjects.deletedAt)));
    await tx
      .update(voiceDictationSegments)
      .set({ audioSha256: o.sha256, audioByteSize: o.byteSize, audioContentType: o.contentType ?? o.declaredContentType, audioDeletedAt: now })
      .where(and(eq(voiceDictationSegments.id, segmentId), isNull(voiceDictationSegments.audioDeletedAt)));
  });
  await auditDetached(services, {
    action: 'voice.audio.deleted',
    outcome: 'success',
    actorType: 'system',
    organizationId: o.organizationId,
    clinicId: o.clinicId,
    targetType: 'stored_object',
    targetId: o.id,
    reason,
    metadata: { segmentId, sha256: o.sha256, byteSize: o.byteSize, contentType: o.contentType, deletedAt: now.toISOString() },
  });
}

export type TranscribeOutcome = { readonly status: 'transcribed' | 'failed' | 'skipped' | 'retry'; readonly reason?: string; readonly seconds?: number };

/**
 * Transcribes one queued segment. Idempotent: a segment already transcribed only finishes the audio
 * deletion. Throws on transient failures so the job retries; on the last attempt the segment is marked
 * failed and the audio is KEPT so the person can retry from the dictation.
 */
export async function transcribeSegment(services: Services, client: SpeechClient, segmentId: string, opts: { finalAttempt: boolean }): Promise<TranscribeOutcome> {
  const loaded = await withContext(services.db, { scope: 'system' }, async (tx) => {
    const [s] = await tx.select().from(voiceDictationSegments).where(eq(voiceDictationSegments.id, segmentId)).for('update');
    if (!s || s.deletedAt) return null;
    const [d] = await tx.select().from(voiceDictations).where(eq(voiceDictations.id, s.dictationId));
    const [o] = await tx.select().from(storedObjects).where(eq(storedObjects.id, s.objectId));
    if (!d || !o) return null;
    if (s.status === 'queued' || s.status === 'transcribing') {
      await tx.update(voiceDictationSegments).set({ status: 'transcribing', attempts: s.attempts + 1 }).where(eq(voiceDictationSegments.id, s.id));
    }
    return { s, d, o };
  });
  if (!loaded) return { status: 'skipped', reason: 'not_found' };
  const { s, d, o } = loaded;
  const publish = (status: string) => services.realtime.publish(userChannel(d.userId), { type: 'voice.dictation.updated', data: { dictationId: d.id, segmentId: s.id, status } }).catch(() => undefined);

  if (s.status === 'transcribed') {
    if (!s.audioDeletedAt && !o.deletedAt) await deleteAudio(services, s.id, o, 'transient_audio_processed');
    return { status: 'skipped', reason: 'already_transcribed' };
  }
  if (s.status === 'failed') return { status: 'skipped', reason: 'failed' };
  if (o.status === 'quarantined' || o.status === 'rejected') {
    await markFailed(services, s.id, 'audio_rejected');
    await publish('failed');
    return { status: 'failed', reason: 'audio_rejected' };
  }
  if (o.status !== 'available' || o.deletedAt) {
    if (opts.finalAttempt) {
      await markFailed(services, s.id, 'audio_not_available');
      await publish('failed');
      return { status: 'failed', reason: 'audio_not_available' };
    }
    throw new Error(`audio ${o.id} is not available yet (${o.status})`);
  }

  const audio = await readAudio(services, o);
  if (createHash('sha256').update(audio).digest('hex') !== o.sha256) throw new Error(`audio ${o.id} does not match its SHA-256`);
  let result: SpeechResult;
  try {
    result = await client.transcribe(audio, { language: d.locale, contentType: o.contentType ?? o.declaredContentType });
  } catch (error) {
    if (error instanceof SpeechServiceError && !error.retryable) {
      // The audio itself cannot be transcribed (empty, unreadable, too long): processing is over.
      await markFailed(services, s.id, error.code);
      await deleteAudio(services, s.id, o, 'transient_audio_processed');
      await publish('failed');
      return { status: 'failed', reason: error.code };
    }
    if (opts.finalAttempt) {
      await markFailed(services, s.id, 'speech_unavailable');
      await publish('failed');
      return { status: 'failed', reason: 'speech_unavailable' };
    }
    throw error;
  } finally {
    audio.fill(0);
  }

  const seconds = Math.max(1, Math.ceil(result.durationSeconds));
  const transcript: SegmentTranscript = {
    text: result.text.trim(),
    language: result.language,
    languageProbability: result.languageProbability,
    segments: result.segments.map((x) => ({ start: x.start, end: x.end, text: x.text })),
    model: result.model,
  };
  const meteredKey = `speech:${s.id}`;
  await withContext(services.db, { scope: 'system' }, async (tx) => {
    await tx
      .update(voiceDictationSegments)
      .set({
        status: 'transcribed',
        failureCode: null,
        transcriptCiphertext: sealJson(services.crypto, 'voice_dictation_segments', 'transcript', s.id, transcript),
        language: result.language,
        durationSeconds: result.durationSeconds.toFixed(2),
        speechSeconds: result.speechSeconds === null ? null : result.speechSeconds.toFixed(2),
        model: result.model,
        processingMs: Math.round(result.processingMs),
        transcribedAt: services.now(),
        meteredKey,
      })
      .where(eq(voiceDictationSegments.id, s.id));
    // The working transcript: rebuilt from the segments, or appended to what the person edited.
    const [current] = await tx.select().from(voiceDictations).where(eq(voiceDictations.id, d.id)).for('update');
    let text: string;
    if (current!.transcriptEdited && current!.transcriptCiphertext) {
      const edited = await openText(services.crypto, 'voice_dictations', 'transcript', d.id, current!.transcriptCiphertext);
      text = [edited.trim(), transcript.text].filter(Boolean).join(' ');
    } else {
      const done = await tx
        .select({ id: voiceDictationSegments.id, c: voiceDictationSegments.transcriptCiphertext })
        .from(voiceDictationSegments)
        .where(and(eq(voiceDictationSegments.dictationId, d.id), eq(voiceDictationSegments.status, 'transcribed'), isNull(voiceDictationSegments.deletedAt)))
        .orderBy(asc(voiceDictationSegments.position));
      const parts: string[] = [];
      for (const p of done) {
        if (p.id === s.id) parts.push(transcript.text);
        else parts.push((await openJson<SegmentTranscript>(services.crypto, 'voice_dictation_segments', 'transcript', p.id, p.c))?.text ?? '');
      }
      text = parts.filter(Boolean).join(' ');
    }
    await tx
      .update(voiceDictations)
      .set({ transcriptCiphertext: sealText(services.crypto, 'voice_dictations', 'transcript', d.id, text), audioSeconds: sql`${voiceDictations.audioSeconds} + ${result.durationSeconds.toFixed(2)}::numeric` })
      .where(eq(voiceDictations.id, d.id));
    // Metered after the work (law 15), idempotent per segment.
    await services.spend.record(tx, { orgId: d.organizationId, clinicId: d.clinicId, meter: SPEECH_METER, quantity: seconds, idempotencyKey: meteredKey, sourceType: 'job', sourceId: s.id, actorUserId: d.userId, note: 'voice.transcribe' });
  });
  await deleteAudio(services, s.id, o, 'transient_audio_processed');
  await publish('transcribed');
  return { status: 'transcribed', seconds };
}

async function markFailed(services: Services, segmentId: string, code: string): Promise<void> {
  await withContext(services.db, { scope: 'system' }, (tx) => tx.update(voiceDictationSegments).set({ status: 'failed', failureCode: code.slice(0, 60) }).where(eq(voiceDictationSegments.id, segmentId)));
}

/** The file pipeline calls this once the uploaded audio passed the malware scan. */
onFileReady('voice_audio', async (services, object) => {
  const segs = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx
      .select({ id: voiceDictationSegments.id, org: voiceDictationSegments.organizationId })
      .from(voiceDictationSegments)
      .where(and(eq(voiceDictationSegments.objectId, object.id), inArray(voiceDictationSegments.status, ['queued']), isNull(voiceDictationSegments.deletedAt))),
  );
  for (const s of segs) await services.jobs.enqueue(VOICE_TRANSCRIBE_JOB, { segmentId: s.id, organizationId: s.org });
});
