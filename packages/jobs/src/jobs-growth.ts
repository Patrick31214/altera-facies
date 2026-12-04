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

/**
 * Network notifications created outside an action (jobs, provider notifications): publishes the
 * committed outbox rows in realtime and queues their delivery. Every minute, and nudged right
 * after a write (runAt "nudge:<5-second bucket>").
 */
export const networkNotificationsDispatch = defineJob({
  name: 'network.notifications_dispatch',
  queue: 'network',
  schema: z.object({ runAt: z.string().max(80) }),
  idempotencyKey: (d) => d.runAt,
  repeat: { pattern: '* * * * *' },
  attempts: 5,
  backoffMs: 5_000,
  keepCompletedSeconds: 3_600,
});

export const GROWTH_JOBS = [growthQueuesScan, growthDemoReminders, growthWaitlistReminders, growthWaitlistPurge, growthAnalyticsRollup, networkNotificationsDispatch];
