import { autoSuggestNewTickets, scanSupport } from '@af/core';
import { supportScan } from '@af/jobs';
import type { JobRuntime } from '../framework';

/** Build 4 — support center jobs. */
export function registerSupportJobs(jobs: JobRuntime): void {
  jobs.register(supportScan, async ({ services }) => {
    const scan = await scanSupport(services);
    const suggested = await autoSuggestNewTickets(services);
    return { ...scan, suggested };
  });
}
