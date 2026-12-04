import { z } from 'zod';
import { defineJob, type JobDefinition } from '../define';

/**
 * Consent templates, e-signature (patients: OTP; professionals: ICP-Brasil) and PDF/A documents:
 * background jobs.
 *
 * `documents.signing_expire` marks the patients' signing links past their expiry as expired and
 * erases what they still held (code and access-key hashes); it also expires abandoned PSC sessions
 * (erasing their PKCE verifier). Nothing is sent and nothing costs money.
 */
export const documentsSigningExpire = defineJob({
  name: 'documents.signing_expire',
  queue: 'clinical',
  schema: z.object({ runAt: z.string() }),
  idempotencyKey: (d) => d.runAt,
  repeat: { pattern: '*/10 * * * *' },
  attempts: 3,
  backoffMs: 30_000,
  timeoutMs: 2 * 60_000,
});

export const jobs: JobDefinition[] = [documentsSigningExpire];
