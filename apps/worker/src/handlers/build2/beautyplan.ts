import { expireBeautyPlans } from '@af/core';
import { beautyplanJobs } from '@af/jobs';
import type { PlatformAdapters } from '@af/platform';
import type { JobHandler, JobRuntime } from '../../framework';

/** Expires Beauty Plans sent but not accepted past their validity (their signing links close). */
export const beautyPlansExpireHandler: JobHandler<typeof beautyplanJobs.beautyPlansExpire.schema> = async ({ services, log }) => {
  const plans = await expireBeautyPlans(services);
  if (plans) log.info({ plans }, 'expired Beauty Plans past their validity');
  return { plans };
};

/** Beauty Plan sending, the patient view, acceptance, signature and payment: registers this module's job handlers. */
export function register(jobs: JobRuntime, _platform: PlatformAdapters): void {
  jobs.register(beautyplanJobs.beautyPlansExpire, beautyPlansExpireHandler);
}
