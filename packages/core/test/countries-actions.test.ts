import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId, withContext } from '@af/db';
import { countryReadiness, defaultCountrySettings, loadCountrySettings, organizationCountry, organizationCurrency, planPriceIn } from '../src/index';
import { STRONG_PASSWORD, call, createHarness, expectCode, makeFounder, signIn, type Harness, type Session } from './harness';

/** Build 4 — the Founder's country settings, edge by edge: validation, versioned prices, readiness, step-up. */
let h: Harness;
let founder: Session;
let owner: Session;
let orgId: string;
let plan: { id: string };
let other: { id: string };

type FounderCountry = {
  settings: { countryCode: string; currency: string; subscriptionProviders: string[]; clinicProviders: string[]; payoutProviders: string[]; maxInstallments: number; pricesIncludeTax: boolean; note: string | null };
  readiness: string[];
  planPrices: { planId: string; priceMonthlyCents: number | null; priceAnnualCents: number | null; currency: string | null; source: string | null }[];
  usagePrices: { meterKey: string; unitPriceCents: number | null; currency: string | null; source: string | null }[];
};
type History = { plans: { planId: string; priceMonthlyCents: number; until: string | null }[]; usage: unknown[] };

const sys = <T>(fn: Parameters<typeof withContext<T>>[2]) => withContext(h.services.db, { scope: 'system' }, fn);

beforeAll(async () => {
  h = await createHarness('countries_actions');
  founder = await makeFounder(h);
  plan = await call<{ id: string }>(h, 'platform.plan.create', { code: 'solo', name: 'Solo', priceMonthlyCents: 29_900, priceAnnualCents: 299_000, status: 'active', entitlements: [{ key: 'limit.units', enabled: true, limitValue: 1 }] }, { session: founder });
  other = await call<{ id: string }>(h, 'platform.plan.create', { code: 'equipe', name: 'Equipe', priceMonthlyCents: 59_900, priceAnnualCents: 599_000, status: 'active' }, { session: founder });
  const o = await call<{ organizationId: string; ownerInvitationLink: string }>(
    h,
    'platform.organization.create',
    { name: 'Clínica Ciudad', countryCode: 'MX', clinics: [{ name: 'Centro' }], owner: { email: 'dueno@ciudad.mx', displayName: 'Dueño' } },
    { session: founder },
  );
  orgId = o.organizationId;
  await call(h, 'auth.invitation.accept', { token: /convite\/([\w-]+)/.exec(o.ownerInvitationLink)![1]!, displayName: 'Dueño', password: STRONG_PASSWORD });
  owner = await signIn(h, 'dueno@ciudad.mx');
});
afterAll(() => h.close());

describe('country settings helpers', () => {
  it('resolves an organization’s country and currency (Brazil for an unknown organization)', async () => {
    expect(await sys((tx) => organizationCountry(tx, orgId))).toBe('MX');
    expect(await sys((tx) => organizationCurrency(tx, orgId))).toBe('MXN');
    expect(await sys((tx) => organizationCountry(tx, newId()))).toBe('BR');
    expect(await sys((tx) => organizationCurrency(tx, newId()))).toBe('BRL');
  });

  it('prices a plan in a country: its own price, the plan’s price in Brazil, or not sold', async () => {
    expect(await sys((tx) => planPriceIn(tx, plan.id, 'br'))).toEqual({ currency: 'BRL', priceMonthlyCents: 29_900, priceAnnualCents: 299_000, source: 'plan' });
    expect(await sys((tx) => planPriceIn(tx, newId(), 'BR'))).toBeNull();
    expect(await sys((tx) => planPriceIn(tx, plan.id, 'MX'))).toBeNull();
    await call(h, 'platform.country.set_plan_prices', { countryCode: 'MX', prices: [{ planId: plan.id, priceMonthlyCents: 99_900, priceAnnualCents: 999_000 }] }, { session: founder });
    expect(await sys((tx) => planPriceIn(tx, plan.id, 'mx'))).toEqual({ currency: 'MXN', priceMonthlyCents: 99_900, priceAnnualCents: 999_000, source: 'country' });
  });

  it('reports every readiness problem', async () => {
    const empty = { ...defaultCountrySettings('AQ'), subscriptionProviders: [], languages: [] };
    expect(await sys((tx) => countryReadiness(tx, empty))).toEqual(['no_subscription_provider', 'no_language', 'no_priced_plan']);
    const mx = await sys((tx) => loadCountrySettings(tx, 'MX'));
    expect(await sys((tx) => countryReadiness(tx, mx))).toEqual([]);
    // The selling currency changes while off sale: the MXN price no longer matches.
    expect(await sys((tx) => countryReadiness(tx, { ...mx, currency: 'USD' }))).toEqual(['currency_mismatch']);
  });
});

describe('the Founder’s country actions', () => {
  it('validates nothing when nothing is given', async () => {
    const v = await call<Record<string, unknown>>(h, 'reference.country.validate', { countryCode: 'mx' }, { session: owner });
    expect(v).toMatchObject({ valid: true, errors: {}, taxId: null, phone: null, address: null });
  });

  it('configures providers, installments, tax and notes; refuses providers that do not serve the purpose', async () => {
    await expectCode(call(h, 'platform.country.update', { countryCode: 'BR', subscriptionProviders: ['pagarme'] }, { session: founder }), 'validation_failed');
    await expectCode(call(h, 'platform.country.update', { countryCode: 'MX', clinicProviders: ['asaas'] }, { session: founder }), 'validation_failed');
    await expectCode(call(h, 'platform.country.update', { countryCode: 'MX', payoutProviders: ['nope'] }, { session: founder }), 'validation_failed');
    const mx = await call<FounderCountry>(
      h,
      'platform.country.update',
      { countryCode: 'MX', subscriptionProviders: ['stripe', 'stripe'], clinicProviders: ['mercadopago', 'stripe'], payoutProviders: ['stripe'], maxInstallments: 6, pricesIncludeTax: false, note: 'IVA incluído depois' },
      { session: founder },
    );
    expect(mx.settings).toMatchObject({ subscriptionProviders: ['stripe'], clinicProviders: ['mercadopago', 'stripe'], payoutProviders: ['stripe'], maxInstallments: 6, pricesIncludeTax: false, note: 'IVA incluído depois' });
    const cleared = await call<FounderCountry>(h, 'platform.country.update', { countryCode: 'MX', note: null }, { session: founder });
    expect(cleared.settings.note).toBeNull();
  });

  it('changes the currency of a country that is not on sale, which shows the price mismatch', async () => {
    const usd = await call<FounderCountry>(h, 'platform.country.update', { countryCode: 'MX', currency: 'usd' }, { session: founder });
    expect(usd.settings.currency).toBe('USD');
    expect(usd.readiness).toEqual(['currency_mismatch']);
    await expectCode(call(h, 'platform.country.set_sale', { countryCode: 'MX', enabled: true, reason: 'launch Mexico' }, { session: founder }), 'country_not_ready');
    // Re-pricing in the new currency fixes it (the old row is kept in the history).
    const repriced = await call<FounderCountry>(h, 'platform.country.set_plan_prices', { countryCode: 'MX', prices: [{ planId: plan.id, priceMonthlyCents: 4_900, priceAnnualCents: 49_000 }] }, { session: founder });
    expect(repriced.planPrices.find((p) => p.planId === plan.id)).toMatchObject({ priceMonthlyCents: 4_900, currency: 'USD', source: 'country' });
    expect(repriced.readiness).toEqual([]);
    await call(h, 'platform.country.update', { countryCode: 'MX', currency: 'MXN' }, { session: founder });
  });

  it('versions plan prices: unchanged prices are kept, changed ones replaced, removals of missing prices ignored', async () => {
    await call(h, 'platform.country.set_plan_prices', { countryCode: 'CO', prices: [{ planId: plan.id, priceMonthlyCents: 100_000, priceAnnualCents: 1_000_000 }] }, { session: founder });
    // The same price again changes nothing.
    await call(h, 'platform.country.set_plan_prices', { countryCode: 'CO', prices: [{ planId: plan.id, priceMonthlyCents: 100_000, priceAnnualCents: 1_000_000 }] }, { session: founder });
    let history = await call<History>(h, 'platform.country.price_history', { countryCode: 'CO' }, { session: founder });
    expect(history.plans).toHaveLength(1);
    // A new annual price replaces the row; removing a price the other plan never had is a no-op.
    const co = await call<FounderCountry>(
      h,
      'platform.country.set_plan_prices',
      { countryCode: 'CO', prices: [{ planId: plan.id, priceMonthlyCents: 100_000, priceAnnualCents: 900_000 }, { planId: other.id, priceMonthlyCents: null, priceAnnualCents: null }] },
      { session: founder },
    );
    expect(co.planPrices.find((p) => p.planId === plan.id)).toMatchObject({ priceAnnualCents: 900_000, currency: 'COP' });
    expect(co.planPrices.find((p) => p.planId === other.id)).toMatchObject({ priceMonthlyCents: null, source: null });
    history = await call<History>(h, 'platform.country.price_history', { countryCode: 'CO' }, { session: founder });
    expect(history.plans).toHaveLength(2);
    expect(history.plans.filter((p) => p.until === null)).toHaveLength(1);
    // An empty list is accepted and changes nothing.
    const same = await call<FounderCountry>(h, 'platform.country.set_plan_prices', { countryCode: 'CO', prices: [] }, { session: founder });
    expect(same.planPrices.find((p) => p.planId === plan.id)?.priceAnnualCents).toBe(900_000);
  });

  it('shows the default usage price where the country has none of its own', async () => {
    await call(h, 'platform.usage_price.set', { meterKey: 'ai.credit', unitPriceCents: 12, unitCostCents: 6 }, { session: founder });
    const ar = await call<FounderCountry>(h, 'platform.country.get', { countryCode: 'AR' }, { session: founder });
    expect(ar.usagePrices.find((u) => u.meterKey === 'ai.credit')).toMatchObject({ unitPriceCents: 12, currency: 'BRL', source: 'default' });
    const own = await call<FounderCountry>(h, 'platform.country.set_usage_price', { countryCode: 'AR', meterKey: 'ai.credit', unitPriceCents: 900, note: 'ARS' }, { session: founder });
    expect(own.usagePrices.find((u) => u.meterKey === 'ai.credit')).toMatchObject({ unitPriceCents: 900, currency: 'ARS', source: 'country' });
    await expectCode(call(h, 'platform.country.set_usage_price', { countryCode: 'AR', meterKey: 'nope.meter', unitPriceCents: 1 }, { session: founder }), 'validation_failed');
  });

  it('lists public countries in the caller’s language when none is asked for', async () => {
    const r = await call<{ items: { code: string; name: string; available: boolean }[] }>(h, 'public.country.list', {});
    expect(r.items.find((c) => c.code === 'MX')).toMatchObject({ name: 'México', available: false });
  });

  it('requires a fresh second factor to change countries, and the permission to see them', async () => {
    const fresh = await signIn(h, 'founder@example.com', STRONG_PASSWORD, { totpSecret: founder.totpSecret });
    // The second factor of the sign-in is older than the step-up window (10 minutes).
    h.advance(11 * 60_000);
    await call(h, 'platform.country.get', { countryCode: 'MX' }, { session: fresh });
    await expectCode(call(h, 'platform.country.update', { countryCode: 'MX', note: 'x' }, { session: fresh }), 'step_up_required');
    await expectCode(call(h, 'platform.country.set_plan_prices', { countryCode: 'MX', prices: [] }, { session: fresh }), 'step_up_required');
    for (const [id, input] of [
      ['platform.country.get', { countryCode: 'MX' }],
      ['platform.country.price_history', { countryCode: 'MX' }],
      ['platform.country.update', { countryCode: 'MX', note: 'x' }],
      ['platform.country.set_usage_price', { countryCode: 'MX', meterKey: 'ai.credit', unitPriceCents: 1 }],
    ] as const) {
      await expectCode(call(h, id, input, { session: owner }), 'permission_denied');
    }
  });
});
