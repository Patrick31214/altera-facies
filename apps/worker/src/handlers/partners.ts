import { partnersMaintenance, sendPartnerPayout } from '@af/core';
import { partnersMaintenance as maintenanceJob, paymentsPayoutSend } from '@af/jobs';
import type { JobRuntime } from '../framework';

/** Build 4 — partner program jobs: payouts through the payments layer and the program's maintenance. */
export function registerPartnerJobs(jobs: JobRuntime): void {
  jobs
    .register(paymentsPayoutSend, async ({ data, services }) => {
      const status = await sendPartnerPayout(services, data.payoutId);
      return { status };
    })
    .register(maintenanceJob, async ({ services }) => partnersMaintenance(services));
}
