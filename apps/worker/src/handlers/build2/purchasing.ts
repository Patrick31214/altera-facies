import { checkClinicStock, escalateStockAlerts, sweepStockClinics } from '@af/core';
import { purchasingJobs } from '@af/jobs';
import type { PlatformAdapters } from '@af/platform';
import type { JobHandler, JobRuntime } from '../../framework';

/** Re-checks one unit's stock: expiry, minimums and the hyaluronidase safety rule. */
export const stockCheckHandler: JobHandler<typeof purchasingJobs.purchasingStockCheck.schema> = async ({ data, services, log }) => {
  const result = await checkClinicStock(services, data.organizationId, data.clinicId);
  if (result.opened.hyaluronidase) log.warn({ clinicId: data.clinicId }, 'hyaluronidase below minimum');
  return result;
};

/** Enqueues the daily check of every unit with stock or open alerts. */
export const expirySweepHandler: JobHandler<typeof purchasingJobs.purchasingExpirySweep.schema> = async ({ services }) => sweepStockClinics(services);

/** Escalates urgent stock alerts nobody acknowledged. */
export const stockWatchHandler: JobHandler<typeof purchasingJobs.purchasingStockWatch.schema> = async ({ services }) => escalateStockAlerts(services);

/** Smart Stock & Purchase: suppliers, stock alerts, purchase orders, receiving: registers this module's job handlers. */
export function register(jobs: JobRuntime, _platform: PlatformAdapters): void {
  jobs.register(purchasingJobs.purchasingStockCheck, stockCheckHandler);
  jobs.register(purchasingJobs.purchasingExpirySweep, expirySweepHandler);
  jobs.register(purchasingJobs.purchasingStockWatch, stockWatchHandler);
}
