import { z } from 'zod';
import { defineJob } from './define';
import { SUPPORT_JOBS } from './jobs-support';
import { GROWTH_JOBS } from './jobs-growth';
// Build 3B · 3D faces
import { FACE3D_JOBS } from './face3d';
// Build 2 scope modules (one file each)
import { jobs as agendaJobs } from './build2/agenda';
import { jobs as anamnesisJobs } from './build2/anamnesis';
import { jobs as documentsJobs } from './build2/documents';
import { jobs as beautyplanJobs } from './build2/beautyplan';
import { jobs as purchasingJobs } from './build2/purchasing';
import { jobs as financeJobs } from './build2/finance';
import { jobs as marketingJobs } from './build2/marketing';
import { jobs as messagingJobs } from './build2/messaging';
import { jobs as careJobs } from './build2/care';
import { jobs as portalJobs } from './build2/portal';
import { jobs as passportJobs } from './build2/passport';
import { jobs as voiceJobs } from './build2/voice';
import { jobs as emergencyJobs } from './build2/emergency';
import { jobs as lgpdJobs } from './build2/lgpd';

const BUILD2_MODULE_JOBS = [...agendaJobs, ...anamnesisJobs, ...documentsJobs, ...beautyplanJobs, ...purchasingJobs, ...financeJobs, ...marketingJobs, ...messagingJobs, ...careJobs, ...portalJobs, ...passportJobs, ...voiceJobs, ...emergencyJobs, ...lgpdJobs];

/** Transactional e-mail (invitations, password resets, security notices). */
export const emailSend = defineJob({
  name: 'email.send',
  queue: 'email',
  schema: z.object({
    messageId: z.string().min(1).max(100),
    to: z.email(),
    subject: z.string().min(1).max(300),
    text: z.string().min(1).max(20_000),
    kind: z.enum(['invitation', 'password_reset', 'security_notice', 'spend_alert', 'notification', /* Build 4 */ 'waitlist', /* Build 2 */ 'marketing']),
    /** RFC 8058 one-click unsubscribe URL (bulk mail only). */
    listUnsubscribeUrl: z.url({ protocol: /^https?$/ }).max(2000).optional(),
  }),
  idempotencyKey: (d) => d.messageId,
  attempts: 10,
  backoffMs: 10_000,
});

/** Creates the next months' partitions of the audit log and the spend ledger. */
export const partitionsEnsure = defineJob({
  name: 'maintenance.partitions_ensure',
  queue: 'maintenance',
  schema: z.object({ runAt: z.string() }),
  idempotencyKey: (d) => d.runAt,
  repeat: { pattern: '17 3 * * *' },
  audit: 'all',
});

/** Destroys expired secrets (refresh/reset tokens), expires sessions, purges idempotency records. */
export const authCleanup = defineJob({
  name: 'maintenance.auth_cleanup',
  queue: 'maintenance',
  schema: z.object({ runAt: z.string() }),
  idempotencyKey: (d) => d.runAt,
  repeat: { pattern: '7 * * * *' },
});

/** Marks AI proposals past their expiry as expired. */
export const proposalsExpire = defineJob({
  name: 'maintenance.ai_proposals_expire',
  queue: 'maintenance',
  schema: z.object({ runAt: z.string() }),
  idempotencyKey: (d) => d.runAt,
  repeat: { pattern: '*/10 * * * *' },
});

/** Re-encrypts every encrypted column with the active data key after a rotation, in batches. */
export const reencrypt = defineJob({
  name: 'maintenance.reencrypt',
  queue: 'maintenance',
  schema: z.object({ requestedBy: z.uuid(), requestedAt: z.string() }),
  idempotencyKey: (d) => d.requestedAt,
  attempts: 3,
  timeoutMs: 30 * 60_000,
  audit: 'all',
});

/** Warns the Founder when a spend limit crosses its alert threshold. */
export const spendAlerts = defineJob({
  name: 'spend.alerts_check',
  queue: 'spend',
  schema: z.object({ runAt: z.string() }),
  idempotencyKey: (d) => d.runAt,
  repeat: { pattern: '*/15 * * * *' },
});

// ── Build 2 (platform layer and clinic modules) ─────────────────────────────────
/** Sniffs, scans (ClamAV), strips metadata, builds derivatives and encrypts an uploaded file. */
export const mediaProcess = defineJob({
  name: 'media.process',
  queue: 'media',
  schema: z.object({ objectId: z.uuid() }),
  idempotencyKey: (d) => d.objectId,
  attempts: 10,
  backoffMs: 15_000,
  timeoutMs: 10 * 60_000,
  audit: 'failures',
});

/** Delivers one notification on Web Push and e-mail (preferences, quiet hours, retries). */
export const notificationsDeliver = defineJob({
  name: 'notifications.deliver',
  queue: 'notifications',
  schema: z.object({ notificationId: z.uuid(), channel: z.enum(['all', 'push', 'email']).default('all'), after: z.string().optional() }),
  idempotencyKey: (d) => `${d.notificationId}:${d.channel}:${d.after ?? 'now'}`,
  attempts: 8,
  backoffMs: 10_000,
});

/** Expires stale uploads and removes their staging parts (transient blobs). */
export const uploadsExpire = defineJob({
  name: 'maintenance.uploads_expire',
  queue: 'maintenance',
  schema: z.object({ runAt: z.string() }),
  idempotencyKey: (d) => d.runAt,
  repeat: { pattern: '23 * * * *' },
});

export const BUILD2_JOBS = [mediaProcess, notificationsDeliver, uploadsExpire, ...BUILD2_MODULE_JOBS];

// ── Build 4: payments, subscription charging, growth and network ──────────────────
/** Applies one verified payment-provider notification (stored in the inbox by the API). */
export const paymentsEventProcess = defineJob({
  name: 'payments.event_process',
  queue: 'payments',
  schema: z.object({ eventId: z.uuid() }),
  idempotencyKey: (d) => d.eventId,
  attempts: 10,
  backoffMs: 15_000,
});

/** Retries notifications that could not be applied yet (e.g. they arrived before our own write). */
export const paymentsEventsRetry = defineJob({
  name: 'payments.events_retry',
  queue: 'payments',
  schema: z.object({ runAt: z.string() }),
  idempotencyKey: (d) => d.runAt,
  repeat: { pattern: '*/5 * * * *' },
});

/** Compares open charges with the providers and expires the ones past their expiry. */
export const paymentsReconcile = defineJob({
  name: 'payments.reconcile',
  queue: 'payments',
  schema: z.object({ runAt: z.string() }),
  idempotencyKey: (d) => d.runAt,
  repeat: { pattern: '*/15 * * * *' },
  timeoutMs: 10 * 60_000,
  audit: 'all',
});

/** Syncs clinic receiving accounts (verification status) and refreshes expiring OAuth tokens. */
export const paymentsAccountsSync = defineJob({
  name: 'payments.accounts_sync',
  queue: 'payments',
  schema: z.object({ runAt: z.string() }),
  idempotencyKey: (d) => d.runAt,
  repeat: { pattern: '23 * * * *' },
  timeoutMs: 10 * 60_000,
});

/** Sends an approved payout (partners, affiliates, agents) through the payments layer. */
export const paymentsPayoutSend = defineJob({
  name: 'payments.payout_send',
  queue: 'payments',
  schema: z.object({ payoutId: z.uuid() }),
  idempotencyKey: (d) => d.payoutId,
  attempts: 5,
  backoffMs: 60_000,
  audit: 'all',
});

/** Dunning: reminders, retries, suspension, cancellation, trial notices and abandoned checkouts. */
export const billingDunningRun = defineJob({
  name: 'billing.dunning_run',
  queue: 'payments',
  schema: z.object({ runAt: z.string() }),
  idempotencyKey: (d) => d.runAt,
  repeat: { pattern: '41 * * * *' },
  timeoutMs: 15 * 60_000,
  audit: 'all',
});

/** Partner program: sends approved payouts left unsent, settles finished ones, announces matured commissions. */
export const partnersMaintenance = defineJob({
  name: 'partners.maintenance',
  queue: 'network',
  schema: z.object({ runAt: z.string() }),
  idempotencyKey: (d) => d.runAt,
  repeat: { pattern: '*/10 * * * *' },
  timeoutMs: 10 * 60_000,
});

export const BUILD4_JOBS = [paymentsEventProcess, paymentsEventsRetry, paymentsReconcile, paymentsAccountsSync, paymentsPayoutSend, billingDunningRun, partnersMaintenance, ...SUPPORT_JOBS, ...GROWTH_JOBS];

export const ALL_JOBS = [emailSend, partitionsEnsure, authCleanup, proposalsExpire, reencrypt, spendAlerts, ...BUILD2_JOBS, ...BUILD4_JOBS, /* Build 3B */ ...FACE3D_JOBS];

/** The job definition for a name (the domain enqueues by name through core's JobEnqueuer). */
export function jobByName(name: string) {
  return ALL_JOBS.find((j) => j.name === name);
}
