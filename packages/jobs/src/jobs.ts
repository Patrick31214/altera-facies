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

export const ALL_JOBS = [emailSend, partitionsEnsure, authCleanup, proposalsExpire, reencrypt, spendAlerts];
