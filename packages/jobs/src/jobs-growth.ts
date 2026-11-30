import { z } from 'zod';
import { defineJob } from './define';

/** Build 4 — growth: work-queue SLAs, demo reminders, waitlist reminders and purge, analytics rollups. */
export const growthQueuesScan = defineJob({
  name: 'growth.queues_scan',
  queue: 'network',
  schema: z.object({ runAt: z.string() }),
  idempotencyKey: (d) => d.runAt,
  repeat: { pattern: '*/5 * * * *' },
});

export const growthDemoReminders = defineJob({
  name: 'growth.demo_reminders',
  queue: 'network',
  schema: z.object({ runAt: z.string() }),
  idempotencyKey: (d) => d.runAt,
  repeat: { pattern: '7 11 * * *' },
});

export const growthWaitlistReminders = defineJob({
  name: 'growth.waitlist_reminders',
  queue: 'network',
  schema: z.object({ runAt: z.string() }),
  idempotencyKey: (d) => d.runAt,
  repeat: { pattern: '37 * * * *' },
});

export const growthWaitlistPurge = defineJob({
  name: 'growth.waitlist_purge',
  queue: 'network',
  schema: z.object({ runAt: z.string() }),
  idempotencyKey: (d) => d.runAt,
  repeat: { pattern: '41 4 * * *' },
  audit: 'all',
});

export const growthAnalyticsRollup = defineJob({
  name: 'growth.analytics_rollup',
  queue: 'network',
  schema: z.object({ runAt: z.string() }),
  idempotencyKey: (d) => d.runAt,
  repeat: { pattern: '13 * * * *' },
});

export const GROWTH_JOBS = [growthQueuesScan, growthDemoReminders, growthWaitlistReminders, growthWaitlistPurge, growthAnalyticsRollup];
