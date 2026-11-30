import { createHash } from 'node:crypto';
import type { z } from 'zod';

/**
 * Job conventions (every build uses them):
 * - Each job is defined once: name, queue, Zod payload schema, idempotency key.
 * - The BullMQ job id is derived from the idempotency key, so enqueuing the same logical
 *   work twice is a no-op while it is pending or kept.
 * - Retries with exponential backoff; after the last attempt the job goes to the
 *   dead-letter queue with its payload and error, and is audited.
 * - Jobs that cost money declare a `spend` meter: the worker checks the kill switch and
 *   limits before running and records usage through the spend ledger (law 15).
 * - Payloads never contain secrets or clear health data: only ids and non-sensitive values.
 */
export const QUEUES = [
  'email',
  'maintenance',
  'spend',
  // Build 2
  'notifications',
  'media',
  'clinical',
  'messaging',
  /* Build 4 */ 'payments',
  'network',
  // Build 3B
  'face3d',
] as const;
export type QueueName = (typeof QUEUES)[number];
export const DEAD_LETTER_QUEUE = 'dead-letter';

export interface JobDefinition<S extends z.ZodType = z.ZodType> {
  readonly name: string;
  readonly queue: QueueName;
  readonly schema: S;
  /** Stable key for the logical unit of work (dedupe across retries and duplicate enqueues). */
  readonly idempotencyKey: (data: z.output<S>) => string;
  readonly attempts: number;
  readonly backoffMs: number;
  readonly timeoutMs: number;
  /** Jobs that spend money: checked against the kill switch and limits before running. */
  readonly spend?: { readonly meter: string };
  /** 'all' audits every run; 'failures' only dead-lettered runs. */
  readonly audit: 'all' | 'failures';
  /** Repeating schedule (cron, UTC) for maintenance jobs. */
  readonly repeat?: { readonly pattern: string };
  /** How long completed jobs are kept (dedupe window), in seconds. */
  readonly keepCompletedSeconds: number;
}

export function defineJob<S extends z.ZodType>(
  def: Omit<JobDefinition<S>, 'attempts' | 'backoffMs' | 'timeoutMs' | 'audit' | 'keepCompletedSeconds'> &
    Partial<Pick<JobDefinition<S>, 'attempts' | 'backoffMs' | 'timeoutMs' | 'audit' | 'keepCompletedSeconds'>>,
): JobDefinition<S> {
  if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(def.name)) throw new Error(`invalid job name ${def.name}`);
  return { attempts: 8, backoffMs: 5_000, timeoutMs: 60_000, audit: 'failures', keepCompletedSeconds: 7 * 86_400, ...def };
}

/** BullMQ job ids cannot contain ':' — hash long/odd keys into a safe id. */
export function jobIdFor(job: JobDefinition, key: string): string {
  const safe = /^[\w.-]{1,120}$/.test(key) ? key : createHash('sha256').update(key).digest('hex');
  return `${job.name}__${safe}`;
}
