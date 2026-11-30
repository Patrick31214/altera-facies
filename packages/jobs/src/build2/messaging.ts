import { z } from 'zod';
import { defineJob, type JobDefinition } from '../define';

/** Applies one verified WhatsApp webhook (stored encrypted by the API). */
export const messagingWebhookProcess = defineJob({
  name: 'messaging.webhook_process',
  queue: 'messaging',
  schema: z.object({ eventId: z.uuid() }),
  idempotencyKey: (d) => d.eventId,
  attempts: 10,
  backoffMs: 10_000,
});

/** Delivers one queued WhatsApp message (spend guard before, spend ledger after). */
export const messagingSend = defineJob({
  name: 'messaging.send',
  queue: 'messaging',
  schema: z.object({ messageId: z.uuid(), retry: z.number().int().optional() }),
  idempotencyKey: (d) => `${d.messageId}:${d.retry ?? 0}`,
  attempts: 8,
  backoffMs: 10_000,
});

/** Downloads one inbound WhatsApp media file and runs it through the file pipeline (scan first). */
export const messagingMediaFetch = defineJob({
  name: 'messaging.media_fetch',
  queue: 'messaging',
  schema: z.object({ messageId: z.uuid() }),
  idempotencyKey: (d) => d.messageId,
  attempts: 8,
  backoffMs: 15_000,
  timeoutMs: 5 * 60_000,
});

/** The automations a person configured for an inbound message (FAQ answers, outside-hours note, AI draft). */
export const messagingAutomation = defineJob({
  name: 'messaging.automation',
  queue: 'messaging',
  schema: z.object({ messageId: z.uuid() }),
  idempotencyKey: (d) => d.messageId,
  attempts: 4,
  backoffMs: 15_000,
  timeoutMs: 3 * 60_000,
});

/** Escalates unanswered conversations whose response time ran out (law 10). */
export const messagingSlaCheck = defineJob({
  name: 'messaging.sla_check',
  queue: 'messaging',
  schema: z.object({ runAt: z.string() }),
  idempotencyKey: (d) => d.runAt,
  repeat: { pattern: '* * * * *' },
  attempts: 2,
});

/** Re-enqueues deliveries and webhooks that were never handed to the worker (restarts, lost jobs). */
export const messagingRecover = defineJob({
  name: 'messaging.recover',
  queue: 'messaging',
  schema: z.object({ runAt: z.string() }),
  idempotencyKey: (d) => d.runAt,
  repeat: { pattern: '*/5 * * * *' },
  attempts: 2,
});

/** WhatsApp (Cloud API) and the Secretary AI inbox: background jobs. */
export const jobs: JobDefinition[] = [
  messagingWebhookProcess,
  messagingSend,
  messagingMediaFetch,
  messagingAutomation,
  messagingSlaCheck,
  messagingRecover,
];
