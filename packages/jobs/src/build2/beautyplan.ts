import { z } from 'zod';
import { defineJob, type JobDefinition } from '../define';

/**
 * Beauty Plan sending, the patient view, acceptance, signature and payment: background jobs.
 *
 * `beauty_plans.expire` marks plans sent but not accepted past their validity date (in the
 * clinic's time zone) as expired and closes their pending signing links. Nothing is sent and
 * nothing costs money.
 */
export const beautyPlansExpire = defineJob({
  name: 'beauty_plans.expire',
  queue: 'clinical',
  schema: z.object({ runAt: z.string() }),
  idempotencyKey: (d) => d.runAt,
  repeat: { pattern: '7 * * * *' },
  attempts: 3,
  backoffMs: 30_000,
  timeoutMs: 2 * 60_000,
});

export const jobs: JobDefinition[] = [beautyPlansExpire];
