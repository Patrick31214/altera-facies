import { processPaymentEvent, reconcileCharges, retryPaymentEvents, runDunning, syncPaymentAccounts } from '@af/core';
import { billingDunningRun, paymentsAccountsSync, paymentsEventProcess, paymentsEventsRetry, paymentsReconcile } from '@af/jobs';
import type { JobRuntime } from '../framework';
import { registerSupportJobs } from './support';
import { registerGrowthJobs } from './growth';

/** Build 4 — payments, subscription charging, growth and network jobs. */
export function registerNetworkJobs(jobs: JobRuntime): void {
  jobs
    .register(paymentsEventProcess, async ({ data, services }) => {
      const status = await processPaymentEvent(services, data.eventId);
      // An event that could not be applied yet is retried by the job, then by payments.events_retry.
      if (status === 'failed') throw new Error('payment event could not be applied yet');
      return { status };
    })
    .register(paymentsEventsRetry, async ({ services }) => retryPaymentEvents(services))
    .register(paymentsReconcile, async ({ services }) => reconcileCharges(services))
    .register(paymentsAccountsSync, async ({ services }) => syncPaymentAccounts(services))
    .register(billingDunningRun, async ({ services }) => runDunning(services));
  registerSupportJobs(jobs);
  registerGrowthJobs(jobs);
}
