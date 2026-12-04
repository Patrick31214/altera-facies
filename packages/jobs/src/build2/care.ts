import { z } from 'zod';
import { defineJob, type JobDefinition } from '../define';

/**
 * Every minute: starts the plans of newly signed records, sends the check-ins that are due (the
 * rule a person configured in the care protocol), escalates alerts nobody took and completes
 * finished plans.
 */
export const careDispatch = defineJob({
  name: 'care.dispatch',
  queue: 'clinical',
  schema: z.object({ runAt: z.string() }),
  idempotencyKey: (d) => d.runAt,
  repeat: { pattern: '* * * * *' },
  attempts: 2,
  timeoutMs: 5 * 60_000,
});

/** Classifies one patient reply with the AI (metered; a person reviews whatever is not "ok"). */
export const careAssess = defineJob({
  name: 'care.assess',
  queue: 'clinical',
  schema: z.object({ messageId: z.uuid(), planId: z.uuid() }),
  idempotencyKey: (d) => d.messageId,
  attempts: 4,
  backoffMs: 10_000,
  timeoutMs: 2 * 60_000,
});

/** Care AI follow-up from day 0 to day 5: background jobs. */
export const jobs: JobDefinition[] = [careDispatch, careAssess];
