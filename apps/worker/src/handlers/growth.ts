import { analyticsRollup, dispatchNetworkOutbox, purgeWaitlist, remindDemos, scanQueues, sendConfirmationReminders } from '@af/core';
import { growthAnalyticsRollup, growthDemoReminders, growthQueuesScan, growthWaitlistPurge, growthWaitlistReminders, networkNotificationsDispatch } from '@af/jobs';
import type { JobRuntime } from '../framework';

/** Build 4 — growth: SLA scans and escalation, demo and waitlist reminders, waitlist purge, analytics rollups. */
export function registerGrowthJobs(jobs: JobRuntime): void {
  jobs
    .register(growthQueuesScan, async ({ services }) => scanQueues(services))
    .register(growthDemoReminders, async ({ services }) => ({ reminded: await remindDemos(services) }))
    .register(growthWaitlistReminders, async ({ services }) => sendConfirmationReminders(services))
    .register(growthWaitlistPurge, async ({ services }) => purgeWaitlist(services))
    .register(growthAnalyticsRollup, async ({ services }) => analyticsRollup(services))
    .register(networkNotificationsDispatch, async ({ services }) => dispatchNetworkOutbox(services));
}
