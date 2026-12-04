import { ActionRegistry } from './actions/registry';
import { accountActions } from './domain/account';
import { aiActions, bindAiRegistry } from './domain/ai';
import { authActions } from './domain/auth';
import { flagActions } from './domain/flags';
import { founderOrgActions } from './domain/founder-org';
import { planActions } from './domain/founder-plans';
import { promoActions } from './domain/founder-promos';
import { spendActions } from './domain/founder-spend';
import { subscriptionActions } from './domain/founder-subscriptions';
import { orgActions } from './domain/org';
import { teamActions } from './domain/team';
import { face3dActions } from './domain/face3d';
import { face3dPlatformActions } from './domain/face3d-platform';
import { facePackUploadActions } from './domain/face3d-pack-upload';
import { face3dClinicalActions } from './domain/face3d-clinical';
import { face3dMapActions } from './domain/face3d-map';
import { bindFaceAiRegistry, faceAiActions } from './domain/face-ai';
import type { AnyAction } from './actions/types';
// Build 5B · the iPhone/iPad app
import { iosActions } from './ios/actions';
import { iosPushActions } from './ios/push';
// Build 2
import { BUILD2_ACTIONS, bindBuild2Registry } from './domain/build2';
// Build 4 — countries, payments, growth and network
import { countryActions } from './domain/countries';
import { supportClinicActions } from './domain/support';
import { supportKbActions } from './domain/support-kb';
import { supportPlatformActions } from './domain/support-platform';
import { paymentActions } from './domain/payments';
import { billingChargingActions } from './domain/billing-charging';
import { partnerActions } from './domain/partners';
import { networkOverviewActions } from './domain/founder-network-overview';
import { growthSiteActions } from './domain/growth-site';
import { growthSalesActions } from './domain/growth-sales';
import { agentPayoutActions } from './domain/growth-agent-payouts';

/** The single registry of every capability in the system (law 9). */
export function buildRegistry(): ActionRegistry {
  const registry = new ActionRegistry();
  const all = [
    ...authActions,
    ...accountActions,
    ...teamActions,
    ...orgActions,
    ...founderOrgActions,
    ...planActions,
    ...promoActions,
    ...subscriptionActions,
    ...spendActions,
    ...flagActions,
    ...aiActions,
    // Build 2: platform layer and clinic modules
    ...BUILD2_ACTIONS,
    // Build 4 — countries, payments, growth and network
    ...countryActions,
    ...supportClinicActions,
    ...supportPlatformActions,
    ...supportKbActions,
    ...paymentActions,
    ...billingChargingActions,
    ...partnerActions,
    ...networkOverviewActions,
    ...growthSiteActions,
    ...growthSalesActions,
    ...agentPayoutActions,
    // Build 3B · 3D Studio, Face AI, scans, anatomy packs
    ...face3dActions,
    ...face3dPlatformActions,
    ...facePackUploadActions,
    ...face3dClinicalActions,
    ...face3dMapActions,
    ...faceAiActions,
    // Build 5B · the iPhone/iPad app
    ...iosActions,
    ...iosPushActions,
  ] as unknown as AnyAction[];
  registry.register(...all);
  bindAiRegistry(registry);
  // Build 3B
  bindFaceAiRegistry(registry);
  bindBuild2Registry(registry);
  return registry;
}

export const registry = buildRegistry();
