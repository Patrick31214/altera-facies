import { buildExport, lgpdMaintenance } from '@af/core';
import { lgpdJobs } from '@af/jobs';
import type { PlatformAdapters } from '@af/platform';
import type { JobRuntime } from '../../framework';

/** LGPD data subject requests: export building and the hourly maintenance (deadlines, purge, retries). */
export function register(jobs: JobRuntime, _platform: PlatformAdapters): void {
  jobs
    .register(lgpdJobs.lgpdExportBuild, ({ data, services }) => buildExport(services, data.exportId))
    .register(lgpdJobs.lgpdMaintenance, ({ services }) => lgpdMaintenance(services));
}
