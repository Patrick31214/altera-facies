import { z } from 'zod';
import { defineJob } from './define';

/** Transactional e-mail (invitations, password resets, security notices). */
export const emailSend = defineJob({
  name: 'email.send',
  queue: 'email',
  schema: z.object({
    messageId: z.string().min(1).max(100),
    to: z.email(),
    subject: z.string().min(1).max(300),
    text: z.string().min(1).max(20_000),
    kind: z.enum(['invitation', 'password_reset', 'security_notice', 'spend_alert']),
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

/** Partner program: sends approved payouts left unsent, settles finished ones, announces matured commissions. */
export const partnersMaintenance = defineJob({
  name: 'partners.maintenance',
  queue: 'network',
  schema: z.object({ runAt: z.string() }),
  idempotencyKey: (d) => d.runAt,
  repeat: { pattern: '*/10 * * * *' },
  timeoutMs: 10 * 60_000,
});

export const BUILD4_JOBS = [paymentsEventProcess, paymentsEventsRetry, paymentsReconcile, paymentsAccountsSync, paymentsPayoutSend, partnersMaintenance];

export const ALL_JOBS = [emailSend, partitionsEnsure, authCleanup, proposalsExpire, reencrypt, spendAlerts, ...BUILD4_JOBS];
