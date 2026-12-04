import { z } from 'zod';
import { defineJob, type JobDefinition } from '../define';

/**
 * Business AI and Marketing AI: background jobs.
 *
 * Campaigns are sent only after a person confirmed them (with the cost shown). Right after the
 * confirmation `marketing.campaign_dispatch` sends the first batch; then the minute tick sends the
 * next batch of every running campaign (rate-limited, inside the send window), starts scheduled
 * campaigns that are due and pauses any campaign stopped by the Founder's kill switch or limits.
 * Each message is metered by the messaging layer when it is delivered.
 */
export const marketingCampaignDispatch = defineJob({
  name: 'marketing.campaign_dispatch',
  queue: 'messaging',
  schema: z.object({ campaignId: z.uuid(), at: z.string() }),
  idempotencyKey: (d) => `${d.campaignId}:${d.at}`,
  attempts: 5,
  backoffMs: 15_000,
  timeoutMs: 4 * 60_000,
  keepCompletedSeconds: 86_400,
});

export const marketingCampaignTick = defineJob({
  name: 'marketing.campaign_tick',
  queue: 'messaging',
  schema: z.object({ runAt: z.string() }),
  idempotencyKey: (d) => d.runAt,
  repeat: { pattern: '* * * * *' },
  attempts: 2,
  backoffMs: 10_000,
  timeoutMs: 4 * 60_000,
  keepCompletedSeconds: 3_600,
});

export const jobs: JobDefinition[] = [marketingCampaignDispatch, marketingCampaignTick];
