import { HttpSpeechClient, SpeechServiceError, speechConfigFromEnv, transcribeSegment, type SpeechClient } from '@af/core';
import { voiceJobs } from '@af/jobs';
import type { PlatformAdapters } from '@af/platform';
import type { JobHandler, JobRuntime } from '../../framework';

/** Answers every call as unavailable when SPEECH_URL is not configured (development only). */
class UnconfiguredSpeechClient implements SpeechClient {
  transcribe(): Promise<never> {
    return Promise.reject(new SpeechServiceError('not_configured', 503, true));
  }
}

/** Voice Clinic: transcription of dictation segments through the speech service (HMAC, contracts §4). */
export function voiceTranscribeHandler(client: SpeechClient): JobHandler<typeof voiceJobs.voiceTranscribe.schema> {
  return async ({ data, job, services, log }) => {
    const attempts = job.opts.attempts ?? voiceJobs.voiceTranscribe.attempts;
    const outcome = await transcribeSegment(services, client, data.segmentId, { finalAttempt: job.attemptsMade + 1 >= attempts });
    if (outcome.status === 'failed') log.warn({ segmentId: data.segmentId, reason: outcome.reason }, 'dictation segment not transcribed');
    return outcome;
  };
}

/** The speech client from the worker's environment (SPEECH_URL, SPEECH_HMAC_KEY, SPEECH_TIMEOUT_MS). */
export function speechClientFromEnv(env: NodeJS.ProcessEnv = process.env): SpeechClient {
  const config = speechConfigFromEnv(env);
  if (config) return new HttpSpeechClient(config);
  if (env.NODE_ENV === 'production') throw new Error('SPEECH_URL and SPEECH_HMAC_KEY are required in production (Voice Clinic)');
  return new UnconfiguredSpeechClient();
}

/** Voice Clinic: speech-to-text and record structuring: registers this module's job handlers. */
export function register(jobs: JobRuntime, _platform: PlatformAdapters): void {
  jobs.register(voiceJobs.voiceTranscribe, voiceTranscribeHandler(speechClientFromEnv()));
}
