import { assessReply, completePlans, dispatchDue, escalateAlerts, startPlans } from '@af/core';
import { careJobs } from '@af/jobs';
import type { PlatformAdapters } from '@af/platform';
import type { JobRuntime } from '../../framework';

const { careAssess, careDispatch } = careJobs;

/** Care AI follow-up from day 0 to day 5: the per-minute dispatcher and the AI triage of replies. */
export function register(jobs: JobRuntime, _platform: PlatformAdapters): void {
  jobs
    .register(careDispatch, async ({ services }) => {
      const started = await startPlans(services);
      const sent = await dispatchDue(services);
      const escalated = await escalateAlerts(services);
      const completed = await completePlans(services);
      return { started, ...sent, escalated, completed };
    })
    .register(careAssess, ({ data, services }) => assessReply(services, data.messageId, data.planId));
}
