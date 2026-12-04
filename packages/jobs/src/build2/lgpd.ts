import { z } from 'zod';
import { defineJob, type JobDefinition } from '../define';

/**
 * LGPD data subject requests: background jobs.
 *
 * `lgpd.export_build` builds one patient's data export (ZIP with JSON, a readable summary and the
 * photos the clinic shows the patient), envelope-encrypts it into object storage and tells the
 * requester. It is enqueued once per request (idempotent by export id) and never spends money.
 *
 * `lgpd.maintenance` runs hourly: deadline reminders and overdue escalation of open requests,
 * purge of expired export files (the request record stays) and retry of stalled exports.
 */
export const lgpdExportBuild = defineJob({
  name: 'lgpd.export_build',
  queue: 'clinical',
  schema: z.object({ exportId: z.uuid() }),
  idempotencyKey: (d) => d.exportId,
  attempts: 3,
  backoffMs: 60_000,
  timeoutMs: 10 * 60_000,
  audit: 'failures',
});

export const lgpdMaintenance = defineJob({
  name: 'lgpd.maintenance',
  queue: 'maintenance',
  schema: z.object({ runAt: z.string() }),
  idempotencyKey: (d) => d.runAt,
  repeat: { pattern: '17 * * * *' },
  attempts: 3,
  backoffMs: 60_000,
  timeoutMs: 10 * 60_000,
});

export const jobs: JobDefinition[] = [lgpdExportBuild, lgpdMaintenance];
