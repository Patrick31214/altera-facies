import { z } from 'zod';
import { defineJob, type JobDefinition } from '../define';

/**
 * Pushes one portal notification to the patient's devices (preferences, quiet hours; a deferred
 * notification is enqueued again with `after`, a fresh idempotency key).
 */
export const portalPushDeliver = defineJob({
  name: 'portal.push_deliver',
  queue: 'notifications',
  schema: z.object({ notificationId: z.uuid(), after: z.string().optional() }),
  idempotencyKey: (d) => `${d.notificationId}:${d.after ?? 'now'}`,
  attempts: 8,
  backoffMs: 10_000,
});

/** Every quarter of an hour: deletes expired sign-in and invitation codes (secrets never linger). */
export const portalMaintenance = defineJob({
  name: 'portal.maintenance',
  queue: 'maintenance',
  schema: z.object({ runAt: z.string() }),
  idempotencyKey: (d) => d.runAt,
  repeat: { pattern: '7,22,37,52 * * * *' },
  attempts: 3,
});

/** The patient portal: patient sign-in and self-service: background jobs. */
export const jobs: JobDefinition[] = [portalPushDeliver, portalMaintenance];
