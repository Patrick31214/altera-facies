import { dispatchCampaign, dispatchDueCampaigns } from '@af/core';
import { marketingJobs } from '@af/jobs';
import type { PlatformAdapters } from '@af/platform';
import type { JobHandler, JobRuntime } from '../../framework';

/** Sends the first batch of a campaign a person just confirmed. */
export const campaignDispatchHandler: JobHandler<typeof marketingJobs.marketingCampaignDispatch.schema> = async ({ data, services, log }) => {
  const result = await dispatchCampaign(services, data.campaignId);
  if (result.state === 'paused') log.warn({ ...result }, 'campaign paused');
  return result;
};

/** Every minute: starts due scheduled campaigns and sends the next batch of each running one. */
export const campaignTickHandler: JobHandler<typeof marketingJobs.marketingCampaignTick.schema> = async ({ services, log }) => {
  const results = await dispatchDueCampaigns(services);
  const paused = results.filter((r) => r.state === 'paused');
  if (paused.length) log.warn({ paused: paused.map((r) => ({ campaignId: r.campaignId, reason: r.pausedReason })) }, 'campaigns paused');
  return { campaigns: results.length, sent: results.reduce((n, r) => n + r.sent, 0), paused: paused.length };
};

/** Business AI and Marketing AI: registers this module's job handlers. */
export function register(jobs: JobRuntime, _platform: PlatformAdapters): void {
  jobs.register(marketingJobs.marketingCampaignDispatch, campaignDispatchHandler);
  jobs.register(marketingJobs.marketingCampaignTick, campaignTickHandler);
}
