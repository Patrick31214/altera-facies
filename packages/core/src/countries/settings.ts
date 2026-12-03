import { and, eq, isNull, sql } from 'drizzle-orm';
import { countrySettings, organizations, planCountryPrices, plans, type DbOrTx } from '@af/db';
import { methodsOf, maxInstallmentsOf, providersFor, type MethodKind, type ProviderId } from '../payments/catalog';
import { COUNTRY_CODES, DEFAULT_COUNTRY, country, defaultPlatformLocale, getCountry, type PlatformLocale } from './catalog';

/**
 * The Founder's switches for one country, with the catalog defaults filled in when the country
 * has no row yet (every country is configured; only Brazil is on for sale until he launches others).
 */
export interface CountrySettings {
  readonly countryCode: string;
  readonly configured: boolean;
  readonly saleEnabled: boolean;
  readonly launchedAt: Date | null;
  readonly currency: string;
  readonly languages: readonly string[];
  readonly defaultLocale: PlatformLocale;
  readonly defaultTimeZone: string;
  readonly subscriptionProviders: readonly ProviderId[];
  readonly clinicProviders: readonly ProviderId[];
  readonly payoutProviders: readonly ProviderId[];
  readonly paymentMethods: readonly MethodKind[];
  readonly maxInstallments: number;
  readonly pricesIncludeTax: boolean;
  readonly note: string | null;
  readonly updatedAt: Date | null;
}

const BR_PREFERENCE: Record<'subscriptions' | 'clinic' | 'payouts', ProviderId[]> = {
  subscriptions: ['asaas', 'stripe'],
  clinic: ['asaas', 'pagarme', 'mercadopago', 'stripe'],
  payouts: ['asaas', 'stripe'],
};

export function defaultCountrySettings(code: string): CountrySettings {
  const c = country(code);
  const pick = (purpose: 'subscriptions' | 'clinic' | 'payouts'): ProviderId[] => {
    const available = providersFor(c.code, purpose);
    if (c.code !== 'BR') return available;
    return BR_PREFERENCE[purpose].filter((p) => available.includes(p));
  };
  const subscriptionProviders = pick('subscriptions');
  const clinicProviders = pick('clinic');
  const methods = new Set<MethodKind>();
  for (const p of [...subscriptionProviders, ...clinicProviders]) for (const m of methodsOf(p, c.code)) methods.add(m);
  const installments = Math.max(1, ...clinicProviders.map((p) => maxInstallmentsOf(p, c.code)));
  return {
    countryCode: c.code,
    configured: false,
    saleEnabled: c.code === DEFAULT_COUNTRY,
    launchedAt: null,
    currency: c.currency,
    languages: c.languages.length ? c.languages : [`en-${c.code}`],
    defaultLocale: defaultPlatformLocale(c.code),
    defaultTimeZone: c.timeZones[0] as string,
    subscriptionProviders,
    clinicProviders,
    payoutProviders: pick('payouts'),
    paymentMethods: methods.size ? [...methods] : ['card'],
    maxInstallments: Math.min(12, installments),
    pricesIncludeTax: true,
    note: null,
    updatedAt: null,
  };
}

function fromRow(row: typeof countrySettings.$inferSelect): CountrySettings {
  return {
    countryCode: row.countryCode,
    configured: true,
    saleEnabled: row.saleEnabled,
    launchedAt: row.launchedAt,
    currency: row.currency,
    languages: row.languages,
    defaultLocale: row.defaultLocale,
    defaultTimeZone: row.defaultTimeZone,
    subscriptionProviders: row.subscriptionProviders as ProviderId[],
    clinicProviders: row.clinicProviders as ProviderId[],
    payoutProviders: row.payoutProviders as ProviderId[],
    paymentMethods: row.paymentMethods,
    maxInstallments: row.maxInstallments,
    pricesIncludeTax: row.pricesIncludeTax,
    note: row.note,
    updatedAt: row.updatedAt,
  };
}

export async function loadCountrySettings(db: DbOrTx, code: string): Promise<CountrySettings> {
  const cc = code.toUpperCase();
  const [row] = await db.select().from(countrySettings).where(and(eq(countrySettings.countryCode, cc), isNull(countrySettings.deletedAt)));
  return row ? fromRow(row) : defaultCountrySettings(cc);
}

/** Every country's settings (rows merged over defaults), keyed by code. One query. */
export async function loadAllCountrySettings(db: DbOrTx): Promise<Map<string, CountrySettings>> {
  const rows = await db.select().from(countrySettings).where(isNull(countrySettings.deletedAt));
  const byCode = new Map(rows.map((r) => [r.countryCode, fromRow(r)]));
  const out = new Map<string, CountrySettings>();
  for (const code of COUNTRY_CODES) out.set(code, byCode.get(code) ?? defaultCountrySettings(code));
  return out;
}

/** The organization's country (Brazil when unknown). */
export async function organizationCountry(db: DbOrTx, organizationId: string): Promise<string> {
  const [o] = await db.select({ c: organizations.countryCode }).from(organizations).where(eq(organizations.id, organizationId));
  return o?.c ?? DEFAULT_COUNTRY;
}

/** The currency an organization is charged and paid in: its country's (contracts.md §2). */
export async function organizationCurrency(db: DbOrTx, organizationId: string): Promise<string> {
  return (await loadCountrySettings(db, await organizationCountry(db, organizationId))).currency;
}

export interface PlanPrice {
  readonly currency: string;
  readonly priceMonthlyCents: number;
  readonly priceAnnualCents: number;
  readonly source: 'country' | 'plan';
}

/**
 * A plan's price in a country: the country's own price, or the plan's price in the default
 * country. Null when the plan is not sold there.
 */
export async function planPriceIn(db: DbOrTx, planId: string, code: string): Promise<PlanPrice | null> {
  const cc = code.toUpperCase();
  const [row] = await db
    .select()
    .from(planCountryPrices)
    .where(and(eq(planCountryPrices.planId, planId), eq(planCountryPrices.countryCode, cc), isNull(planCountryPrices.deletedAt)));
  if (row) return { currency: row.currency, priceMonthlyCents: row.priceMonthlyCents, priceAnnualCents: row.priceAnnualCents, source: 'country' };
  if (cc !== DEFAULT_COUNTRY) return null;
  const [p] = await db.select().from(plans).where(eq(plans.id, planId));
  return p ? { currency: p.currency, priceMonthlyCents: p.priceMonthlyCents, priceAnnualCents: p.priceAnnualCents, source: 'plan' } : null;
}

export type ReadinessProblem = 'no_subscription_provider' | 'no_priced_plan' | 'currency_mismatch' | 'no_language';

/** What still prevents switching a country on for sale (empty = ready). */
export async function countryReadiness(db: DbOrTx, settings: CountrySettings): Promise<ReadinessProblem[]> {
  const problems: ReadinessProblem[] = [];
  if (!settings.subscriptionProviders.length) problems.push('no_subscription_provider');
  if (!settings.languages.length) problems.push('no_language');
  const r = await db.execute<{ priced: number; mismatched: number }>(sql`
    select
      count(*) filter (where pr.id is not null or (${settings.countryCode} = ${DEFAULT_COUNTRY} and p.currency = ${settings.currency}))::int as priced,
      count(*) filter (where pr.id is not null and pr.currency <> ${settings.currency})::int as mismatched
    from plans p
    left join plan_country_prices pr on pr.plan_id = p.id and pr.country_code = ${settings.countryCode} and pr.deleted_at is null
    where p.deleted_at is null and p.status = 'active' and p.visibility <> 'hidden'`);
  // An aggregate without group by always returns exactly one row.
  const counts = r.rows[0]!;
  if (Number(counts.priced) === 0) problems.push('no_priced_plan');
  if (Number(counts.mismatched) > 0) problems.push('currency_mismatch');
  return problems;
}

export function isSellable(code: string, settings: CountrySettings): boolean {
  return Boolean(getCountry(code)) && settings.saleEnabled;
}
