import { z } from 'zod';
import { defineJob, type JobDefinition } from '../define';

/**
 * Smart Stock & Purchase: the stock watch.
 *
 * - `purchasing.stock_check` re-checks one unit (expiry thresholds, expired lots, minimums, the
 *   hyaluronidase safety rule): after every stock change, after rule and settings changes, and once
 *   per local day from the sweep. Idempotent: alerts are unique per lot and threshold or per episode.
 * - `purchasing.expiry_sweep` (hourly) enqueues the daily check of every unit with stock or open
 *   alerts, keyed by the unit's local date.
 * - `purchasing.stock_watch` (every 5 minutes) escalates urgent alerts nobody acknowledged (law 10).
 */
export const purchasingStockCheck = defineJob({
  name: 'purchasing.stock_check',
  queue: 'clinical',
  schema: z.object({ organizationId: z.uuid(), clinicId: z.uuid(), window: z.string().min(1).max(80) }),
  idempotencyKey: (d) => `${d.clinicId}.${d.window}`,
  attempts: 5,
  backoffMs: 10_000,
  timeoutMs: 2 * 60_000,
  keepCompletedSeconds: 2 * 86_400,
});

export const purchasingExpirySweep = defineJob({
  name: 'purchasing.expiry_sweep',
  queue: 'maintenance',
  schema: z.object({ runAt: z.string() }),
  idempotencyKey: (d) => d.runAt,
  repeat: { pattern: '17 * * * *' },
  attempts: 3,
  backoffMs: 60_000,
  timeoutMs: 10 * 60_000,
});

export const purchasingStockWatch = defineJob({
  name: 'purchasing.stock_watch',
  queue: 'clinical',
  schema: z.object({ runAt: z.string() }),
  idempotencyKey: (d) => d.runAt,
  repeat: { pattern: '*/5 * * * *' },
  attempts: 3,
  backoffMs: 30_000,
  timeoutMs: 4 * 60_000,
});

export const jobs: JobDefinition[] = [purchasingStockCheck, purchasingExpirySweep, purchasingStockWatch];
