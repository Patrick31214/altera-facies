import { escalateIncident } from '@af/core';
import { emergencyJobs } from '@af/jobs';
import type { PlatformAdapters } from '@af/platform';
import type { JobHandler, JobRuntime } from '../../framework';

/** Emergency Assist: calls the next responder while nobody has taken over (law 10). */
export const emergencyEscalateHandler: JobHandler<typeof emergencyJobs.emergencyEscalate.schema> = async ({ data, services }) =>
  escalateIncident(services, data.incidentId, data.level);

/** Emergency Assist: protocols, referral contacts, incidents: registers this module's job handlers. */
export function register(jobs: JobRuntime, _platform: PlatformAdapters): void {
  jobs.register(emergencyJobs.emergencyEscalate, emergencyEscalateHandler);
}
