/** What the worker (jobs) and tests use from the marketing module. */
export { DISPATCH_JOB, CAMPAIGN_METER, EMAIL_METER, REPLY_WINDOW_DAYS } from './campaigns';
export { dispatchCampaign, dispatchDueCampaigns, insideWindow, type DispatchResult } from './dispatch';
export { MARKETING_PERMISSIONS } from './permissions';
export { unsubscribeToken, recipientOfToken, MARKETING_CONSENT_VERSION } from './preferences';
export { campaignCost, priceFor, priceCeil, withinApproved, aiMaxCost, tokensOf } from './estimate';
export { MARKETING_BRIEFING, INSIGHT_KINDS } from './insights';
