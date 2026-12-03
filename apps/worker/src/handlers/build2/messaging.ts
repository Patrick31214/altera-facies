import {
  WEBHOOK_JOB,
  deliverMessage,
  escalateOverdue,
  fetchInboundMedia,
  pendingWebhookEvents,
  processWebhookEvent,
  registerMediaPipeline,
  requeueStuck,
  runAutomation,
} from '@af/core';
import { messagingJobs } from '@af/jobs';
import { processImage, type PlatformAdapters } from '@af/platform';
import type { JobRuntime } from '../../framework';

const {
  messagingAutomation,
  messagingMediaFetch,
  messagingRecover,
  messagingSend,
  messagingSlaCheck,
  messagingWebhookProcess,
} = messagingJobs;

/**
 * WhatsApp (Cloud API) and the Secretary AI inbox: webhooks applied idempotently, deliveries
 * (spend guard and ledger inside), inbound media through the scanner, the automations a person
 * configured, the SLA escalation every minute and recovery of anything lost.
 */
export function register(jobs: JobRuntime, platform: PlatformAdapters): void {
  const pipeline = {
    scan: (s: Parameters<typeof platform.scanner.scan>[0]) => platform.scanner.scan(s),
    processImage,
  };
  registerMediaPipeline(pipeline);
  jobs
    .register(messagingWebhookProcess, ({ data, services }) => processWebhookEvent(services, data.eventId))
    .register(messagingSend, ({ data, services }) => deliverMessage(services, data.messageId))
    .register(messagingMediaFetch, ({ data, services }) =>
      fetchInboundMedia(services, pipeline, data.messageId),
    )
    .register(messagingAutomation, ({ data, services }) => runAutomation(services, data.messageId))
    .register(messagingSlaCheck, async ({ services }) => ({ escalated: await escalateOverdue(services) }))
    .register(messagingRecover, async ({ services }) => {
      const sends = await requeueStuck(services);
      const events = await pendingWebhookEvents(services);
      for (const eventId of events) await services.jobs.enqueue(WEBHOOK_JOB, { eventId });
      return { sends, events: events.length };
    });
}
