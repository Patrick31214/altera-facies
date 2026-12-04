import { expireIcpSessions, expireSigningRequests } from '@af/core';
import { documentsJobs } from '@af/jobs';
import type { PlatformAdapters } from '@af/platform';
import type { JobHandler, JobRuntime } from '../../framework';

/** Expires patients' signing links and abandoned PSC sessions past their time (secrets erased). */
export const documentsSigningExpireHandler: JobHandler<typeof documentsJobs.documentsSigningExpire.schema> = async ({ services, log }) => {
  const requests = await expireSigningRequests(services);
  const icpSessions = await expireIcpSessions(services);
  if (requests || icpSessions) log.info({ requests, icpSessions }, 'expired document signing requests and PSC sessions');
  return { requests, icpSessions };
};

/** Consent templates, e-signature (patients: OTP; professionals: ICP-Brasil) and PDF/A documents: registers this module's job handlers. */
export function register(jobs: JobRuntime, _platform: PlatformAdapters): void {
  jobs.register(documentsJobs.documentsSigningExpire, documentsSigningExpireHandler);
}
