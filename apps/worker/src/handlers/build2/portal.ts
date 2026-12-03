import { deliverPortalPush, purgeExpiredCodes } from '@af/core';
import { portalJobs } from '@af/jobs';
import type { PlatformAdapters } from '@af/platform';
import type { JobRuntime } from '../../framework';

const { portalMaintenance, portalPushDeliver } = portalJobs;

/** The patient portal: Web Push to the patient's devices and the purge of expired codes. */
export function register(jobs: JobRuntime, platform: PlatformAdapters): void {
  jobs
    .register(portalPushDeliver, ({ data, services }) => deliverPortalPush(services, platform.push, data.notificationId))
    .register(portalMaintenance, async ({ services }) => ({ codesPurged: await purgeExpiredCodes(services) }));
}
