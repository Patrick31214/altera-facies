import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { countrySettings, newId, planCountryPrices, plans, usagePrices } from '@af/db';
import { defineAction } from '../actions/define';
import type { ActionContext } from '../actions/types';
import { AppError } from '../errors';
import { localizedText } from '../i18n/index';
import { METERS, isMeter } from '../spend/meters';
import {
  COUNTRY_CODES,
  PLATFORM_LOCALES,
  addressLayout,
  checkAddress,
  checkTaxId,
  countryName,
  countryReadiness,
  currencyName,
  defaultCountrySettings,
  examplePhone,
  formatAddressLines,
  formatPhoneFor,
  getCountry,
  isCurrencyCode,
  languageName,
  loadAllCountrySettings,
  loadCountrySettings,
  minorUnits,
  normalizePhoneFor,
  taxIdTypes,
  zAddressInput,
  zCountryCode,
  zCurrency,
  type CountrySettings,
} from '../countries/index';
import { PROVIDERS, isProviderId, methodsListed, providerDefinition, providerOperatesIn, providersFor, type ProviderId, type ProviderPurpose } from '../payments/catalog';
import { S, iso, isoOrNull, zIso, zReason } from './shared';

const TAGS = ['countries'];

// ── Shapes ──────────────────────────────────────────────────────────────────────────
const zCountrySummary = z.object({
  code: z.string(),
  name: z.string(),
  continent: z.string(),
  currency: z.string(),
  callingCodes: z.array(z.number().int()),
});

const zCountryDetail = zCountrySummary.extend({
  currencyName: z.string(),
  currencyMinorUnits: z.number().int(),
  languages: z.array(z.object({ tag: z.string(), name: z.string() })),
  timeZones: z.array(z.string()),
  defaultTimeZone: z.string(),
  phoneExample: z.string().nullable(),
  taxIdTypes: z.array(z.object({ id: z.string(), abbreviation: z.string(), name: z.string(), entity: z.enum(['company', 'individual', 'any']), checksum: z.boolean() })),
  address: z.object({
    layout: z.array(z.array(z.object({ field: z.string(), required: z.boolean(), labelKind: z.string() }))),
    postalCodePattern: z.string().nullable(),
    postalCodeExamples: z.array(z.string()),
    regions: z.array(z.object({ key: z.string(), name: z.string(), latinName: z.string().nullable() })),
  }),
});

function summary(code: string, locale: string) {
  const c = getCountry(code)!;
  return { code: c.code, name: countryName(c.code, locale), continent: c.continent, currency: c.currency, callingCodes: [...c.callingCodes] };
}

function detail(code: string, locale: string): z.input<typeof zCountryDetail> {
  const c = getCountry(code)!;
  return {
    ...summary(code, locale),
    currencyName: currencyName(c.currency, locale),
    currencyMinorUnits: minorUnits(c.currency),
    languages: c.languages.map((tag) => ({ tag, name: languageName(tag, locale) })),
    timeZones: [...c.timeZones],
    defaultTimeZone: c.timeZones[0] as string,
    phoneExample: examplePhone(c.code),
    taxIdTypes: taxIdTypes(c.code).map((t) => ({ id: t.id, abbreviation: t.abbreviation, name: t.name, entity: t.entity, checksum: t.checksum })),
    address: {
      layout: addressLayout(c.code).map((line) => line.map((f) => ({ ...f }))),
      postalCodePattern: c.address.postalCodePattern,
      postalCodeExamples: [...c.address.postalCodeExamples],
      regions: c.address.regions.map(([key, name, latin]) => ({ key, name, latinName: latin || null })),
    },
  };
}

const zCountryParam = { countryCode: zCountryCode() };

// ── Reference data for every signed-in person (address, phone and tax-ID forms) ────
export const listCountries = defineAction({
  id: 'reference.country.list',
  method: 'GET',
  path: '/countries',
  summary: S('Países (ISO 3166-1) com moeda e códigos de telefone', 'Countries (ISO 3166-1) with currency and calling codes', 'Países (ISO 3166-1) con moneda y códigos telefónicos'),
  tags: TAGS,
  auth: 'session',
  tenant: 'none',
  permission: 'reference.country.read',
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: z.object({ items: z.array(zCountrySummary) }),
  handler: (ctx) => {
    const items = COUNTRY_CODES.map((c) => summary(c, ctx.locale));
    items.sort((a, b) => a.name.localeCompare(b.name, ctx.locale));
    return Promise.resolve({ items });
  },
});

export const getCountryAction = defineAction({
  id: 'reference.country.get',
  method: 'GET',
  path: '/countries/{countryCode}',
  summary: S('Formatos de um país (endereço, telefone, documento fiscal, moeda)', 'A country’s formats (address, phone, tax ID, currency)', 'Formatos de un país (dirección, teléfono, documento fiscal, moneda)'),
  tags: TAGS,
  auth: 'session',
  tenant: 'none',
  permission: 'reference.country.read',
  audit: 'none',
  ai: 'read',
  input: z.object(zCountryParam),
  output: zCountryDetail,
  handler: (ctx, input) => Promise.resolve(detail(input.countryCode, ctx.locale)),
});

export const validateCountryFields = defineAction({
  id: 'reference.country.validate',
  method: 'POST',
  path: '/countries/{countryCode}/validate',
  summary: S('Validar e formatar documento fiscal, telefone e endereço de um país', 'Validate and format a country’s tax ID, phone and address', 'Validar y formatear documento fiscal, teléfono y dirección de un país'),
  tags: TAGS,
  auth: 'session',
  tenant: 'none',
  permission: 'reference.country.read',
  // Values are never logged; the call itself is recorded (identifiers may be checked here).
  audit: 'read',
  ai: 'never',
  successStatus: 200,
  rateLimit: { max: 120, windowSeconds: 60, by: 'user' },
  input: z.object({
    ...zCountryParam,
    taxId: z.object({ type: z.string().max(40), value: z.string().max(40) }).optional(),
    phone: z.string().max(40).optional(),
    address: zAddressInput().optional(),
    partialAddress: z.boolean().default(false),
  }),
  output: z.object({
    valid: z.boolean(),
    errors: z.record(z.string(), z.string()),
    taxId: z.object({ type: z.string(), value: z.string() }).nullable(),
    phone: z.object({ e164: z.string(), formatted: z.string() }).nullable(),
    address: z.object({ lines: z.array(z.string()), normalized: z.record(z.string(), z.string().nullable()) }).nullable(),
  }),
  handler: (_ctx, input) => {
    const errors: Record<string, string> = {};
    let taxId: { type: string; value: string } | null = null;
    if (input.taxId) {
      const r = checkTaxId(input.countryCode, input.taxId);
      if (r.ok) taxId = { type: r.type.id, value: r.value };
      else errors[`taxId.${r.field}`] = r.message;
    }
    let phone: { e164: string; formatted: string } | null = null;
    if (input.phone !== undefined) {
      const e164 = normalizePhoneFor(input.phone, input.countryCode);
      if (e164) phone = { e164, formatted: formatPhoneFor(e164, input.countryCode) };
      else errors.phone = 'validation.phone';
    }
    let address: { lines: string[]; normalized: Record<string, string | null> } | null = null;
    if (input.address) {
      const r = checkAddress(input.countryCode, input.address, { partial: input.partialAddress });
      for (const [k, v] of Object.entries(r.errors)) errors[`address.${k}`] = v;
      address = { lines: formatAddressLines(input.countryCode, r.address), normalized: { ...r.address } };
    }
    return Promise.resolve({ valid: Object.keys(errors).length === 0, errors, taxId, phone, address });
  },
});

// ── The Founder's Países section ──────────────────────────────────────────────────
const platform = { auth: 'session' as const, tenant: 'none' as const, tags: ['founder', 'countries'] };

const zProviderId = z.string().refine(isProviderId, 'validation.provider');
const zSettingsOut = z.object({
  countryCode: z.string(),
  configured: z.boolean(),
  saleEnabled: z.boolean(),
  launchedAt: zIso().nullable(),
  currency: z.string(),
  languages: z.array(z.string()),
  defaultLocale: z.enum(PLATFORM_LOCALES),
  defaultTimeZone: z.string(),
  subscriptionProviders: z.array(z.string()),
  clinicProviders: z.array(z.string()),
  payoutProviders: z.array(z.string()),
  paymentMethods: z.array(z.string()),
  maxInstallments: z.number().int(),
  pricesIncludeTax: z.boolean(),
  note: z.string().nullable(),
  updatedAt: zIso().nullable(),
});

function settingsOut(s: CountrySettings): z.input<typeof zSettingsOut> {
  return {
    ...s,
    languages: [...s.languages],
    subscriptionProviders: [...s.subscriptionProviders],
    clinicProviders: [...s.clinicProviders],
    payoutProviders: [...s.payoutProviders],
    paymentMethods: [...s.paymentMethods],
    launchedAt: isoOrNull(s.launchedAt),
    updatedAt: isoOrNull(s.updatedAt),
  };
}

const zCountryRow = z.object({
  code: z.string(),
  name: z.string(),
  continent: z.string(),
  currency: z.string(),
  saleEnabled: z.boolean(),
  configured: z.boolean(),
  launchedAt: zIso().nullable(),
  organizations: z.number().int(),
  activeSubscriptions: z.number().int(),
  pricedPlans: z.number().int(),
  subscriptionProviders: z.array(z.string()),
  waitlist: z.number().int(),
});

export const founderListCountries = defineAction({
  ...platform,
  id: 'platform.country.list',
  method: 'GET',
  path: '/founder/countries',
  summary: S('Países: vendas ligadas, moedas, provedores e clínicas', 'Countries: sales on, currencies, providers and clinics', 'Países: ventas activas, monedas, proveedores y clínicas'),
  permission: 'platform.country.read',
  audit: 'none',
  ai: 'read',
  input: z.object({
    q: z.string().trim().max(80).optional(),
    continent: z.enum(['AF', 'AN', 'AS', 'EU', 'NA', 'OC', 'SA']).optional(),
    sale: z.enum(['on', 'off']).optional(),
  }),
  output: z.object({ items: z.array(zCountryRow), totals: z.object({ countries: z.number().int(), onSale: z.number().int() }) }),
  handler: async (ctx, input) => {
    const all = await loadAllCountrySettings(ctx.tx);
    const stats = await ctx.tx.execute<{ country_code: string; orgs: number; subs: number; priced: number; waitlist: number }>(sql`
      with o as (
        select country_code, count(*)::int as orgs from organizations where deleted_at is null group by country_code
      ), s as (
        select o.country_code, count(*)::int as subs from subscriptions s join organizations o on o.id = s.organization_id
        where s.deleted_at is null and s.status in ('active', 'past_due', 'trialing') group by o.country_code
      ), p as (
        select country_code, count(*)::int as priced from plan_country_prices pr join plans pl on pl.id = pr.plan_id
        where pr.deleted_at is null and pl.deleted_at is null and pl.status = 'active' group by country_code
      )
      select c.country_code, coalesce(o.orgs, 0) as orgs, coalesce(s.subs, 0) as subs, coalesce(p.priced, 0) as priced, 0 as waitlist
      from (select distinct country_code from (select country_code from o union select country_code from s union select country_code from p) u) c
      left join o using (country_code) left join s using (country_code) left join p using (country_code)`);
    const st = new Map(stats.rows.map((r) => [r.country_code, r]));
    const [basePriced] = (
      await ctx.tx.execute<{ n: number }>(sql`select count(*)::int as n from plans where deleted_at is null and status = 'active' and currency = 'BRL'`)
    ).rows;
    const q = input.q?.toLowerCase();
    const items = COUNTRY_CODES.map((code) => {
      const s = all.get(code)!;
      const r = st.get(code);
      return {
        ...summary(code, ctx.locale),
        currency: s.currency,
        saleEnabled: s.saleEnabled,
        configured: s.configured,
        launchedAt: isoOrNull(s.launchedAt),
        organizations: Number(r?.orgs ?? 0),
        activeSubscriptions: Number(r?.subs ?? 0),
        pricedPlans: Number(r?.priced ?? 0) + (code === 'BR' ? Number(basePriced?.n ?? 0) : 0),
        subscriptionProviders: [...s.subscriptionProviders],
        waitlist: Number(r?.waitlist ?? 0),
      };
    })
      .filter((c) => (!input.continent || c.continent === input.continent) && (!input.sale || (input.sale === 'on') === c.saleEnabled))
      .filter((c) => !q || c.name.toLowerCase().includes(q) || c.code.toLowerCase() === q || c.currency.toLowerCase() === q);
    // Countries on sale first, then by name.
    items.sort((a, b) => Number(b.saleEnabled) - Number(a.saleEnabled) || a.name.localeCompare(b.name, ctx.locale));
    return { items, totals: { countries: COUNTRY_CODES.length, onSale: [...all.values()].filter((s) => s.saleEnabled).length } };
  },
});

const zProviderAvailability = z.object({
  id: z.string(),
  name: z.string(),
  purposes: z.array(z.string()),
  methods: z.array(z.string()),
  maxInstallments: z.number().int(),
  clinicOnboarding: z.string(),
});

const zPlanPriceRow = z.object({
  planId: z.string(),
  planName: z.string(),
  planStatus: z.string(),
  basePriceMonthlyCents: z.number().int(),
  baseCurrency: z.string(),
  priceMonthlyCents: z.number().int().nullable(),
  priceAnnualCents: z.number().int().nullable(),
  currency: z.string().nullable(),
  source: z.enum(['country', 'plan']).nullable(),
});

const zUsagePriceRow = z.object({
  meterKey: z.string(),
  label: z.string(),
  unit: z.string(),
  currency: z.string().nullable(),
  unitPriceCents: z.number().int().nullable(),
  unitCostCents: z.number().int().nullable(),
  perQuantity: z.number().int().nullable(),
  source: z.enum(['country', 'default']).nullable(),
  effectiveFrom: zIso().nullable(),
});

const zFounderCountry = z.object({
  country: zCountryDetail,
  settings: zSettingsOut,
  readiness: z.array(z.string()),
  providers: z.array(zProviderAvailability),
  planPrices: z.array(zPlanPriceRow),
  usagePrices: z.array(zUsagePriceRow),
});

async function founderCountry(ctx: ActionContext, code: string): Promise<z.input<typeof zFounderCountry>> {
  const settings = await loadCountrySettings(ctx.tx, code);
  const planRows = await ctx.tx
    .select({ p: plans, pr: planCountryPrices })
    .from(plans)
    .leftJoin(planCountryPrices, and(eq(planCountryPrices.planId, plans.id), eq(planCountryPrices.countryCode, code), isNull(planCountryPrices.deletedAt)))
    .where(and(isNull(plans.deletedAt), inArray(plans.status, ['active', 'draft'])))
    .orderBy(asc(plans.displayOrder), asc(plans.name));
  const prices = await ctx.tx
    .select()
    .from(usagePrices)
    .where(and(isNull(usagePrices.deletedAt), isNull(usagePrices.effectiveUntil), sql`(${usagePrices.countryCode} = ${code} or ${usagePrices.countryCode} is null)`));
  return {
    country: detail(code, ctx.locale),
    settings: settingsOut(settings),
    readiness: await countryReadiness(ctx.tx, settings),
    providers: PROVIDERS.filter((p) => p.countries.includes(code)).map((p) => ({
      id: p.id,
      name: p.name,
      purposes: [...p.purposes],
      methods: [...methodsListed(p, code)],
      maxInstallments: p.installments[code] ?? 1,
      clinicOnboarding: p.clinicOnboarding,
    })),
    planPrices: planRows.map(({ p, pr }) => {
      const base = !pr && code === 'BR';
      return {
        planId: p.id,
        planName: p.name,
        planStatus: p.status,
        basePriceMonthlyCents: p.priceMonthlyCents,
        baseCurrency: p.currency,
        priceMonthlyCents: pr ? pr.priceMonthlyCents : base ? p.priceMonthlyCents : null,
        priceAnnualCents: pr ? pr.priceAnnualCents : base ? p.priceAnnualCents : null,
        currency: pr ? pr.currency : base ? p.currency : null,
        source: pr ? ('country' as const) : base ? ('plan' as const) : null,
      };
    }),
    usagePrices: METERS.map((m) => {
      const own = prices.find((p) => p.meterKey === m.key && p.countryCode === code);
      const fallback = prices.find((p) => p.meterKey === m.key && p.countryCode === null);
      const p = own ?? fallback;
      return {
        meterKey: m.key,
        label: localizedText(m.label, ctx.locale),
        unit: localizedText(m.unit, ctx.locale),
        currency: p?.currency ?? null,
        unitPriceCents: p?.unitPriceCents ?? null,
        unitCostCents: p?.unitCostCents ?? null,
        perQuantity: p?.perQuantity ?? null,
        source: own ? ('country' as const) : fallback ? ('default' as const) : null,
        effectiveFrom: p ? iso(p.effectiveFrom) : null,
      };
    }),
  };
}

export const founderGetCountry = defineAction({
  ...platform,
  id: 'platform.country.get',
  method: 'GET',
  path: '/founder/countries/{countryCode}',
  summary: S('Configuração de venda de um país', 'A country’s sale settings', 'Configuración de venta de un país'),
  permission: 'platform.country.read',
  audit: 'none',
  ai: 'read',
  input: z.object(zCountryParam),
  output: zFounderCountry,
  handler: async (ctx, input) => founderCountry(ctx, input.countryCode),
});

/** Writes the settings row (creating it from the defaults on first change). */
async function writeSettings(ctx: ActionContext, code: string, patch: Partial<typeof countrySettings.$inferInsert>) {
  const current = await loadCountrySettings(ctx.tx, code);
  if (current.configured) {
    await ctx.tx.update(countrySettings).set(patch).where(and(eq(countrySettings.countryCode, code), isNull(countrySettings.deletedAt)));
  } else {
    const d = defaultCountrySettings(code);
    await ctx.tx.insert(countrySettings).values({
      id: newId(),
      countryCode: code,
      saleEnabled: d.saleEnabled,
      currency: d.currency,
      languages: [...d.languages],
      defaultLocale: d.defaultLocale,
      defaultTimeZone: d.defaultTimeZone,
      subscriptionProviders: [...d.subscriptionProviders],
      clinicProviders: [...d.clinicProviders],
      payoutProviders: [...d.payoutProviders],
      paymentMethods: [...d.paymentMethods],
      maxInstallments: d.maxInstallments,
      pricesIncludeTax: d.pricesIncludeTax,
      ...patch,
    });
  }
  return { before: current, after: await loadCountrySettings(ctx.tx, code) };
}

function checkProviders(code: string, purpose: ProviderPurpose, list: readonly string[] | undefined, field: string): ProviderId[] | undefined {
  if (list === undefined) return undefined;
  const out: ProviderId[] = [];
  for (const id of list) {
    if (!isProviderId(id) || !providerOperatesIn(id, code) || !providerDefinition(id).purposes.includes(purpose)) {
      throw new AppError('validation_failed', { details: { fields: { [field]: 'validation.provider' } } });
    }
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

export const founderUpdateCountry = defineAction({
  ...platform,
  id: 'platform.country.update',
  method: 'PATCH',
  path: '/founder/countries/{countryCode}',
  summary: S('Configurar um país (idiomas, moeda, fuso, provedores, meios de pagamento)', 'Configure a country (languages, currency, time zone, providers, payment methods)', 'Configurar un país (idiomas, moneda, zona horaria, proveedores, medios de pago)'),
  permission: 'platform.country.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    ...zCountryParam,
    currency: zCurrency().optional(),
    languages: z.array(z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/)).min(1).max(20).optional(),
    defaultLocale: z.enum(PLATFORM_LOCALES).optional(),
    defaultTimeZone: z.string().max(64).optional(),
    subscriptionProviders: z.array(zProviderId).max(4).optional(),
    clinicProviders: z.array(zProviderId).max(4).optional(),
    payoutProviders: z.array(zProviderId).max(4).optional(),
    paymentMethods: z.array(z.enum(['card', 'pix', 'boleto', 'debit', 'bank_transfer'])).min(1).max(5).optional(),
    maxInstallments: z.number().int().min(1).max(24).optional(),
    pricesIncludeTax: z.boolean().optional(),
    note: z.string().trim().max(2000).nullable().optional(),
  }),
  output: zFounderCountry,
  handler: async (ctx, input) => {
    const code = input.countryCode;
    const c = getCountry(code)!;
    if (input.defaultTimeZone !== undefined && !c.timeZones.includes(input.defaultTimeZone)) {
      throw new AppError('validation_failed', { details: { fields: { defaultTimeZone: 'validation.time_zone' } } });
    }
    const current = await loadCountrySettings(ctx.tx, code);
    if (input.currency && input.currency !== current.currency && current.saleEnabled) {
      // Changing the selling currency of a live country would re-price live subscriptions.
      throw new AppError('invalid_state', { details: { reason: 'currency_locked_while_on_sale' } });
    }
    const patch: Partial<typeof countrySettings.$inferInsert> = {};
    if (input.currency !== undefined) patch.currency = input.currency;
    if (input.languages !== undefined) patch.languages = [...new Set(input.languages)];
    if (input.defaultLocale !== undefined) patch.defaultLocale = input.defaultLocale;
    if (input.defaultTimeZone !== undefined) patch.defaultTimeZone = input.defaultTimeZone;
    const subs = checkProviders(code, 'subscriptions', input.subscriptionProviders, 'subscriptionProviders');
    const clinic = checkProviders(code, 'clinic', input.clinicProviders, 'clinicProviders');
    const payout = checkProviders(code, 'payouts', input.payoutProviders, 'payoutProviders');
    if (subs) patch.subscriptionProviders = subs;
    if (clinic) patch.clinicProviders = clinic;
    if (payout) patch.payoutProviders = payout;
    if (input.paymentMethods !== undefined) patch.paymentMethods = [...new Set(input.paymentMethods)];
    if (input.maxInstallments !== undefined) patch.maxInstallments = input.maxInstallments;
    if (input.pricesIncludeTax !== undefined) patch.pricesIncludeTax = input.pricesIncludeTax;
    if (input.note !== undefined) patch.note = input.note;
    if (current.saleEnabled && subs && subs.length === 0) {
      throw new AppError('country_not_ready', { details: { problems: ['no_subscription_provider'] } });
    }
    const { before, after } = await writeSettings(ctx, code, patch);
    await ctx.audit({ action: 'platform.country.update', targetType: 'country', targetId: code, before: settingsOut(before), after: settingsOut(after) });
    return founderCountry(ctx, code);
  },
});

export const founderSetCountrySale = defineAction({
  ...platform,
  id: 'platform.country.set_sale',
  method: 'POST',
  path: '/founder/countries/{countryCode}/sale',
  summary: S('Ligar ou desligar as vendas em um país', 'Switch sales in a country on or off', 'Activar o desactivar las ventas en un país'),
  permission: 'platform.country.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ ...zCountryParam, enabled: z.boolean(), reason: zReason() }),
  output: zFounderCountry,
  handler: async (ctx, input) => {
    const code = input.countryCode;
    const current = await loadCountrySettings(ctx.tx, code);
    if (current.saleEnabled === input.enabled) return founderCountry(ctx, code);
    if (input.enabled) {
      const problems = await countryReadiness(ctx.tx, current);
      if (problems.length) throw new AppError('country_not_ready', { details: { problems } });
    }
    const now = ctx.services.now();
    const { before, after } = await writeSettings(ctx, code, {
      saleEnabled: input.enabled,
      ...(input.enabled && !current.launchedAt ? { launchedAt: now } : {}),
    });
    await ctx.audit({ action: 'platform.country.set_sale', targetType: 'country', targetId: code, reason: input.reason, before: { saleEnabled: before.saleEnabled }, after: { saleEnabled: after.saleEnabled } });
    return founderCountry(ctx, code);
  },
});

export const founderSetCountryPlanPrices = defineAction({
  ...platform,
  id: 'platform.country.set_plan_prices',
  method: 'PUT',
  path: '/founder/countries/{countryCode}/plan-prices',
  summary: S('Definir os preços dos planos em um país', 'Set plan prices in a country', 'Definir los precios de los planes en un país'),
  permission: 'platform.country.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    ...zCountryParam,
    prices: z
      .array(
        z.object({
          planId: z.uuid(),
          /** null removes the country price (the plan is then not sold there, or uses its own price in Brazil). */
          priceMonthlyCents: z.number().int().min(0).max(1_000_000_000_000).nullable(),
          priceAnnualCents: z.number().int().min(0).max(12_000_000_000_000).nullable(),
        }),
      )
      .max(200),
  }),
  output: zFounderCountry,
  handler: async (ctx, input) => {
    const code = input.countryCode;
    const settings = await loadCountrySettings(ctx.tx, code);
    const ids = input.prices.map((p) => p.planId);
    const known = ids.length ? await ctx.tx.select({ id: plans.id }).from(plans).where(and(inArray(plans.id, ids), isNull(plans.deletedAt))) : [];
    if (known.length !== new Set(ids).size) throw new AppError('not_found', { details: { resource: 'plan' } });
    const existing = await ctx.tx.select().from(planCountryPrices).where(and(eq(planCountryPrices.countryCode, code), isNull(planCountryPrices.deletedAt), ids.length ? inArray(planCountryPrices.planId, ids) : sql`false`));
    const before = existing.map((e) => ({ planId: e.planId, currency: e.currency, monthly: e.priceMonthlyCents, annual: e.priceAnnualCents }));
    const now = ctx.services.now();
    for (const p of input.prices) {
      const row = existing.find((e) => e.planId === p.planId);
      if (p.priceMonthlyCents === null || p.priceAnnualCents === null) {
        if (row) await ctx.tx.update(planCountryPrices).set({ deletedAt: now, deletedBy: ctx.actor?.userId ?? null, deletionReason: 'price removed' }).where(eq(planCountryPrices.id, row.id));
        continue;
      }
      if (row && row.currency === settings.currency && row.priceMonthlyCents === p.priceMonthlyCents && row.priceAnnualCents === p.priceAnnualCents) continue;
      // Prices are versioned by replacement: the old row is kept (soft-deleted) for the audit trail.
      if (row) await ctx.tx.update(planCountryPrices).set({ deletedAt: now, deletedBy: ctx.actor?.userId ?? null, deletionReason: 'price changed' }).where(eq(planCountryPrices.id, row.id));
      await ctx.tx.insert(planCountryPrices).values({ id: newId(), planId: p.planId, countryCode: code, currency: settings.currency, priceMonthlyCents: p.priceMonthlyCents, priceAnnualCents: p.priceAnnualCents });
    }
    await ctx.audit({ action: 'platform.country.set_plan_prices', targetType: 'country', targetId: code, before, after: input.prices.map((p) => ({ ...p, currency: settings.currency })) });
    return founderCountry(ctx, code);
  },
});

export const founderSetCountryUsagePrice = defineAction({
  ...platform,
  id: 'platform.country.set_usage_price',
  method: 'POST',
  path: '/founder/countries/{countryCode}/usage-prices',
  summary: S('Definir o preço de WhatsApp, IA ou 3D em um país', 'Set the WhatsApp, AI or 3D price in a country', 'Definir el precio de WhatsApp, IA o 3D en un país'),
  permission: 'platform.country.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    ...zCountryParam,
    meterKey: z.string().refine(isMeter, 'unknown_meter'),
    /** null returns the meter to the default price. */
    unitPriceCents: z.number().int().min(0).max(10_000_000).nullable(),
    unitCostCents: z.number().int().min(0).max(10_000_000).default(0),
    perQuantity: z.number().int().min(1).max(1_000_000).default(1),
    note: z.string().trim().max(300).nullable().optional(),
  }),
  output: zFounderCountry,
  handler: async (ctx, input) => {
    const code = input.countryCode;
    const settings = await loadCountrySettings(ctx.tx, code);
    const now = sql`now()` as unknown as Date;
    const [previous] = await ctx.tx
      .update(usagePrices)
      .set({ effectiveUntil: now })
      .where(and(eq(usagePrices.meterKey, input.meterKey), eq(usagePrices.countryCode, code), isNull(usagePrices.effectiveUntil), isNull(usagePrices.deletedAt)))
      .returning();
    let after: Record<string, unknown> | null = null;
    if (input.unitPriceCents !== null) {
      const id = newId();
      await ctx.tx.insert(usagePrices).values({
        id,
        meterKey: input.meterKey,
        countryCode: code,
        currency: settings.currency,
        unitPriceCents: input.unitPriceCents,
        unitCostCents: input.unitCostCents,
        perQuantity: input.perQuantity,
        effectiveFrom: now,
        note: input.note ?? null,
      });
      after = { meterKey: input.meterKey, currency: settings.currency, unitPriceCents: input.unitPriceCents, unitCostCents: input.unitCostCents, perQuantity: input.perQuantity };
    }
    await ctx.audit({
      action: 'platform.country.set_usage_price',
      targetType: 'country',
      targetId: code,
      before: previous ? { meterKey: previous.meterKey, currency: previous.currency, unitPriceCents: previous.unitPriceCents, unitCostCents: previous.unitCostCents } : null,
      after,
    });
    return founderCountry(ctx, code);
  },
});

/** Pricing history of a country (every plan and usage price, current and past). */
export const founderCountryPriceHistory = defineAction({
  ...platform,
  id: 'platform.country.price_history',
  method: 'GET',
  path: '/founder/countries/{countryCode}/price-history',
  summary: S('Histórico de preços de um país', 'A country’s price history', 'Historial de precios de un país'),
  permission: 'platform.country.read',
  audit: 'none',
  ai: 'read',
  input: z.object(zCountryParam),
  output: z.object({
    plans: z.array(z.object({ planId: z.string(), planName: z.string(), currency: z.string(), priceMonthlyCents: z.number().int(), priceAnnualCents: z.number().int(), from: zIso(), until: zIso().nullable() })),
    usage: z.array(z.object({ meterKey: z.string(), currency: z.string(), unitPriceCents: z.number().int(), unitCostCents: z.number().int(), perQuantity: z.number().int(), from: zIso(), until: zIso().nullable() })),
  }),
  handler: async (ctx, input) => {
    const pr = await ctx.tx
      .select({ r: planCountryPrices, name: plans.name })
      .from(planCountryPrices)
      .innerJoin(plans, eq(plans.id, planCountryPrices.planId))
      .where(eq(planCountryPrices.countryCode, input.countryCode))
      .orderBy(desc(planCountryPrices.createdAt))
      .limit(500);
    const up = await ctx.tx.select().from(usagePrices).where(eq(usagePrices.countryCode, input.countryCode)).orderBy(desc(usagePrices.effectiveFrom)).limit(500);
    return {
      plans: pr.map(({ r, name }) => ({ planId: r.planId, planName: name, currency: r.currency, priceMonthlyCents: r.priceMonthlyCents, priceAnnualCents: r.priceAnnualCents, from: iso(r.createdAt), until: isoOrNull(r.deletedAt) })),
      usage: up.map((u) => ({ meterKey: u.meterKey, currency: u.currency, unitPriceCents: u.unitPriceCents, unitCostCents: u.unitCostCents, perQuantity: u.perQuantity, from: iso(u.effectiveFrom), until: isoOrNull(u.effectiveUntil) })),
    };
  },
});

// ── Public (pre-marketing site): countries and whether the platform is live there ─────
export const publicCountries = defineAction({
  id: 'public.country.list',
  method: 'GET',
  path: '/public/countries',
  summary: S('Países e onde a plataforma já está disponível', 'Countries and where the platform is already available', 'Países y dónde la plataforma ya está disponible'),
  tags: ['public'],
  auth: 'public',
  tenant: 'none',
  permission: null,
  audit: 'none',
  ai: 'never',
  rateLimit: { max: 120, windowSeconds: 60, by: 'ip' },
  input: z.object({ locale: z.enum(PLATFORM_LOCALES).optional() }),
  output: z.object({ items: z.array(z.object({ code: z.string(), name: z.string(), available: z.boolean(), defaultLocale: z.enum(PLATFORM_LOCALES), currency: z.string() })) }),
  handler: async (ctx, input) => {
    const locale = input.locale ?? ctx.locale;
    const all = await loadAllCountrySettings(ctx.tx);
    const items = COUNTRY_CODES.map((code) => {
      const s = all.get(code)!;
      return { code, name: countryName(code, locale), available: s.saleEnabled, defaultLocale: s.defaultLocale, currency: s.currency };
    });
    items.sort((a, b) => a.name.localeCompare(b.name, locale));
    return { items };
  },
});

export const countryActions = [
  listCountries,
  getCountryAction,
  validateCountryFields,
  founderListCountries,
  founderGetCountry,
  founderUpdateCountry,
  founderSetCountrySale,
  founderSetCountryPlanPrices,
  founderSetCountryUsagePrice,
  founderCountryPriceHistory,
  publicCountries,
];

export { isCurrencyCode, providersFor };
