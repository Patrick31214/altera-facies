import { z } from 'zod';
import { defineJob, type JobDefinition } from '../define';

/**
 * Voice Clinic: transcribes one dictation segment with our speech service, stores the transcript
 * encrypted, meters `speech.transcription` and deletes the audio for good. Costs money: the worker
 * checks the kill switch and limits first (the person started the dictation explicitly).
 */
export const voiceTranscribe = defineJob({
  name: 'voice.transcribe',
  queue: 'clinical',
  schema: z.object({ segmentId: z.uuid(), organizationId: z.uuid(), retry: z.uuid().optional() }),
  idempotencyKey: (d) => `${d.segmentId}.${d.retry ?? 'first'}`,
  attempts: 6,
  backoffMs: 20_000,
  timeoutMs: 15 * 60_000,
  spend: { meter: 'speech.transcription' },
  audit: 'failures',
});

/** Voice Clinic: speech-to-text and record structuring: background jobs. */
export const jobs: JobDefinition[] = [voiceTranscribe];
