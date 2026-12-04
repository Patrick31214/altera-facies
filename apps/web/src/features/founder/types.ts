import type { paths } from '@af/sdk';

/** Response bodies of the Founder console endpoints (generated from the OpenAPI document). */
type Get<P extends keyof paths> = paths[P] extends { get: { responses: { 200: { content: { 'application/json': infer R } } } } } ? R : never;

export type Overview = Get<'/founder/overview'>;
export type PlanList = Get<'/founder/plans'>;
export type Plan = PlanList['items'][number];
export type PlanEntitlement = Plan['entitlements'][number];
export type PromoCodePage = Get<'/founder/promo-codes'>;
export type PromoCode = PromoCodePage['items'][number];
export type PromoLink = Get<'/founder/promo-links'>['items'][number];
export type RedemptionPage = Get<'/founder/redemptions'>;
export type Redemption = RedemptionPage['items'][number];
export type UsagePrices = Get<'/founder/usage-prices'>;
export type UsageMeter = UsagePrices['meters'][number];
export type UsagePrice = NonNullable<UsageMeter['current']>;
export type SpendSummary = Get<'/founder/spend/summary'>;
export type SpendLimit = SpendSummary['limits'][number];
export type LedgerPage = Get<'/founder/spend/ledger'>;
export type LedgerEntry = LedgerPage['items'][number];
export type OrganizationPage = Get<'/founder/organizations'>;
export type OrganizationRow = OrganizationPage['items'][number];
export type SubscriptionPage = Get<'/founder/subscriptions'>;
export type Subscription = SubscriptionPage['items'][number];
export type BillingProvider = Get<'/founder/billing/provider'>;
export type AuditPage = Get<'/founder/audit'>;
export type AuditEvent = AuditPage['items'][number];
export type UserPage = Get<'/founder/users'>;
export type PlatformUser = UserPage['items'][number];
export type PermissionCatalog = Get<'/team/permissions'>;
export type PermissionItem = PermissionCatalog['items'][number];
export type RoleList = Get<'/team/roles'>;
export type Role = RoleList['items'][number];
export type OrgDetails = Get<'/org'>;
export type OrganizationDetail = Get<'/founder/organizations/{organizationId}'>;
export type SubscriptionOverrides = Get<'/founder/subscriptions/{subscriptionId}/overrides'>;
export type OrgClinics = Get<'/org/clinics'>;
export type OrgEntitlements = Get<'/org/entitlements'>;

// Build 4 — countries
export type CountryList = Get<'/founder/countries'>;
export type CountryRow = CountryList['items'][number];
export type FounderCountry = Get<'/founder/countries/{countryCode}'>;

// Build 4 — growth
export type SiteContentState = Get<'/founder/site/{countryCode}/{locale}'>;
export type SiteContent = SiteContentState['defaults'];
export type WaitlistPage = Get<'/founder/waitlist'>;
export type WaitlistEntry = WaitlistPage['items'][number];
export type SiteAnalytics = Get<'/founder/site/analytics'>;
export type AgentList = Get<'/founder/agents'>;
export type Agent = AgentList['items'][number];
export type Hierarchy = Get<'/founder/agents/hierarchy'>;
export type LeadPage = Get<'/founder/leads'>;
export type Lead = LeadPage['items'][number];
export type LeadDetail = Get<'/founder/leads/{leadId}'>;
export type QueuePage = Get<'/founder/queues'>;
export type QueueSettings = Get<'/founder/queues/settings'>;
export type AgentPayoutDetails = Get<'/founder/agents/me/payouts'>;
export type AgentPayout = AgentPayoutDetails['payouts'][number];
export type TemporaryAccessList = Get<'/founder/temporary-access'>;
export type Performance = Get<'/founder/agents/performance'>;
