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
import type { AnyAction } from './actions/types';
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
  ] as unknown as AnyAction[];
  registry.register(...all);
  bindAiRegistry(registry);
  bindBuild2Registry(registry);
  return registry;
}

export const registry = buildRegistry();
