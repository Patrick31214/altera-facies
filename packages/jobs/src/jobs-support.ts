import { z } from 'zod';
import { defineJob } from './define';

/**
 * Build 4 — support center. Nobody is left unanswered (law 10): every few minutes, unassigned
 * tickets get a named owner, breached SLAs are marked and escalated, resolved tickets close after
 * the reopen window, and (only when the Founder turned the rule on) AI reply suggestions are
 * requested for new tickets — metered and stopped by the kill switch.
 */
export const supportScan = defineJob({
  name: 'support.scan',
  queue: 'network',
  schema: z.object({ runAt: z.string() }),
  idempotencyKey: (d) => d.runAt,
  repeat: { pattern: '*/2 * * * *' },
  timeoutMs: 5 * 60_000,
});

export const SUPPORT_JOBS = [supportScan];
