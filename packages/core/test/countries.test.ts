import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext } from '@af/db';
import { STRONG_PASSWORD, auditCount, call, createHarness, expectCode, makeFounder, makeUser, signIn, type Harness, type Session } from './harness';

let h: Harness;
let founder: Session;
let orgId: string;
let owner: Session;

type FounderCountry = {
  settings: { countryCode: string; saleEnabled: boolean; configured: boolean; currency: string; subscriptionProviders: string[]; launchedAt: string | null; defaultTimeZone: string };
  readiness: string[];
  planPrices: { planId: string; priceMonthlyCents: number | null; currency: string | null; source: string | null }[];
  usagePrices: { meterKey: string; unitPriceCents: number | null; source: string | null }[];
  providers: { id: string }[];
  country: { code: string; currency: string; taxIdTypes: { id: string }[]; address: { layout: { field: string }[][] } };
};

beforeAll(async () => {
  h = await createHarness('countries');
  founder = await makeFounder(h);
  const o = await call<{ organizationId: string; ownerInvitationLink: string }>(
    h,
    'platform.organization.create',
    { name: 'Clínica Aurora', cnpj: '11.222.333/0001-81', clinics: [{ name: 'Centro', city: 'São Paulo', region: 'sp' }], owner: { email: 'owner@aurora.com.br', displayName: 'Owner' } },
    { session: founder },
  );
  orgId = o.organizationId;
  const base = await call<{ id: string }>(h, 'platform.plan.create', { code: 'base', name: 'Base', priceMonthlyCents: 29_900, priceAnnualCents: 299_000, status: 'active', entitlements: [{ key: 'limit.units', enabled: true, limitValue: 5 }] }, { session: founder });
  await call(h, 'platform.subscription.create', { organizationId: orgId, planId: base.id, billingCycle: 'monthly', startTrial: false }, { session: founder });
  const token = /convite\/([\w-]+)/.exec(o.ownerInvitationLink)![1]!;
  await call(h, 'auth.invitation.accept', { token, displayName: 'Owner Aurora', password: STRONG_PASSWORD });
  owner = await signIn(h, 'owner@aurora.com.br');
});
afterAll(() => h.close());

describe('reference data for every signed-in person', () => {
  it('lists countries, describes one and validates its formats', async () => {
    const list = await call<{ items: { code: string; name: string }[] }>(h, 'reference.country.list', {}, { session: owner });
    expect(list.items).toHaveLength(249);
    expect(list.items.find((c) => c.code === 'BR')?.name).toBe('Brasil');
    const pt = await call<FounderCountry['country'] & { phoneExample: string; currencyMinorUnits: number }>(h, 'reference.country.get', { countryCode: 'pt' }, { session: owner });
    expect(pt).toMatchObject({ code: 'PT', currency: 'EUR', currencyMinorUnits: 2 });
    expect(pt.taxIdTypes.map((t) => t.id)).toContain('pt.nif');
    const v = await call<{ valid: boolean; errors: Record<string, string>; taxId: unknown; phone: { e164: string }; address: { lines: string[] } }>(
      h,
      'reference.country.validate',
      { countryCode: 'PT', taxId: { type: 'pt.nif', value: '123456789' }, phone: '912345678', address: { line1: 'Rua Augusta 10', city: 'Lisboa', postalCode: '1100-053' } },
      { session: owner },
    );
    expect(v).toMatchObject({ valid: true, taxId: { type: 'pt.nif', value: '123456789' }, phone: { e164: '+351912345678' } });
    expect(v.address.lines).toEqual(['Rua Augusta 10', '1100-053 LISBOA']);
    const bad = await call<{ valid: boolean; errors: Record<string, string> }>(h, 'reference.country.validate', { countryCode: 'BR', taxId: { type: 'br.cnpj', value: '1' }, phone: '1', address: { postalCode: 'x' } }, { session: owner });
    expect(bad.valid).toBe(false);
    expect(bad.errors).toMatchObject({ 'taxId.value': 'validation.cnpj', phone: 'validation.phone', 'address.postalCode': 'validation.postal_code', 'address.line1': 'validation.required' });
    await expectCode(call(h, 'reference.country.get', { countryCode: 'ZZ' }, { session: owner }), 'validation_failed');
  });

  it('the public list shows where the platform is live (Brazil by default)', async () => {
    const pub = await call<{ items: { code: string; available: boolean; name: string }[] }>(h, 'public.country.list', { locale: 'en' });
    expect(pub.items.find((c) => c.code === 'BR')).toMatchObject({ available: true, name: 'Brazil' });
    expect(pub.items.find((c) => c.code === 'PT')?.available).toBe(false);
  });
});

describe('organizations and clinics carry their country, tax ID and address', () => {
  it('migrated the CNPJ into the generic tax ID and keeps it readable', async () => {
    const org = await call<{ countryCode: string; currency: string; taxId: { type: string; formatted: string } }>(h, 'org.organization.get', {}, { session: owner, tenant: { orgId } });
    expect(org).toMatchObject({ countryCode: 'BR', currency: 'BRL', taxId: { type: 'br.cnpj', formatted: '11.222.333/0001-81' } });
    const clinics = await call<{ items: { countryCode: string; address: { city: string; region: string } }[] }>(h, 'org.clinic.list', {}, { session: owner, tenant: { orgId } });
    expect(clinics.items[0]).toMatchObject({ countryCode: 'BR', address: { city: 'São Paulo', region: 'SP' } });
  });

  it('updates the address and tax ID with the country’s rules', async () => {
    const updated = await call<{ address: { postalCode: string; region: string }; addressLines: string[] }>(
      h,
      'org.organization.update',
      { address: { line1: 'Av. Paulista, 1000', district: 'Bela Vista', city: 'São Paulo', region: 'São Paulo', postalCode: '01310100' } },
      { session: owner, tenant: { orgId } },
    );
    expect(updated.address).toMatchObject({ postalCode: '01310-100', region: 'SP' });
    expect(updated.addressLines).toContain('SÃO PAULO-SP');
    await expectCode(call(h, 'org.organization.update', { taxId: { type: 'pt.nif', value: '123456789' } }, { session: owner, tenant: { orgId } }), 'validation_failed');
    await expectCode(call(h, 'org.organization.update', { address: { postalCode: '1' } }, { session: owner, tenant: { orgId } }), 'validation_failed');
    // The currency follows the country: a live subscription in reais blocks a move to Portugal.
    const e = await expectCode(call(h, 'org.organization.update', { countryCode: 'PT' }, { session: owner, tenant: { orgId } }), 'currency_mismatch');
    expect(e.details).toEqual({ subscriptionCurrency: 'BRL', countryCurrency: 'EUR' });
  });

  it('creates clinics in another country with that country’s phone and address formats', async () => {
    const created = await call<{ id: string; countryCode: string; phone: string; phoneFormatted: string; timeZone: string; taxId: { type: string } }>(
      h,
      'org.clinic.create',
      { name: 'Aurora Lisboa', countryCode: 'PT', phone: '212 345 678', taxId: { type: 'pt.nipc', value: '501442600' }, address: { line1: 'Rua Augusta 10', city: 'Lisboa', postalCode: '1100-053' } },
      { session: owner, tenant: { orgId } },
    );
    expect(created).toMatchObject({ countryCode: 'PT', phone: '+351212345678', phoneFormatted: '21 234 5678', timeZone: 'Europe/Lisbon', taxId: { type: 'pt.nipc' } });
    await expectCode(call(h, 'org.clinic.update', { clinicId: created.id, countryCode: 'ES' }, { session: owner, tenant: { orgId } }), 'validation_failed');
    const moved = await call<{ countryCode: string; address: { postalCode: string | null; city: string } }>(
      h,
      'org.clinic.update',
      { clinicId: created.id, countryCode: 'ES', taxId: null, address: { line1: 'Calle Mayor 1', city: 'Madrid', postalCode: '28013', region: 'Madrid' } },
      { session: owner, tenant: { orgId } },
    );
    expect(moved).toMatchObject({ countryCode: 'ES', address: { postalCode: '28013', city: 'Madrid' } });
  });

  it('the Founder creates organizations in any country with its defaults', async () => {
    await expectCode(
      call(h, 'platform.organization.create', { name: 'Bad CNPJ', cnpj: '123', clinics: [{ name: 'X1' }], owner: { email: 'x@x.com', displayName: 'X X' } }, { session: founder }),
      'validation_failed',
    );
    const o = await call<{ organizationId: string }>(
      h,
      'platform.organization.create',
      { name: 'Clínica Porto', countryCode: 'PT', taxId: { type: 'pt.nipc', value: '501442600' }, clinics: [{ name: 'Porto Centro', city: 'Porto' }], owner: { email: 'owner@porto.pt', displayName: 'Dono Porto' } },
      { session: founder },
    );
    const d = await call<{ countryCode: string; timeZone: string; clinics: { countryCode: string }[] }>(h, 'platform.organization.get', { organizationId: o.organizationId }, { session: founder });
    expect(d).toMatchObject({ countryCode: 'PT', timeZone: 'Europe/Lisbon', clinics: [{ countryCode: 'PT' }] });
    const row = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ locale: string }>(sql`select locale from organizations where id = ${o.organizationId}`));
    expect(row.rows[0]?.locale).toBe('pt-BR');
  });
});

describe('the Founder’s Países section', () => {
  let planId: string;

  it('lists every country, Brazil on sale', async () => {
    const r = await call<{ items: { code: string; saleEnabled: boolean; organizations: number }[]; totals: { countries: number; onSale: number } }>(h, 'platform.country.list', {}, { session: founder });
    expect(r.totals).toEqual({ countries: 249, onSale: 1 });
    expect(r.items[0]).toMatchObject({ code: 'BR', saleEnabled: true });
    expect(r.items.find((c) => c.code === 'PT')?.organizations).toBe(1);
    const eu = await call<{ items: { code: string }[] }>(h, 'platform.country.list', { continent: 'EU', sale: 'off', q: 'portu' }, { session: founder });
    expect(eu.items.map((c) => c.code)).toEqual(['PT']);
  });

  it('configures a country, prices plans and usage there, and refuses to launch it unready', async () => {
    const plan = await call<{ id: string }>(h, 'platform.plan.create', { code: 'pro', name: 'Pro', priceMonthlyCents: 49_900, priceAnnualCents: 499_000, status: 'active' }, { session: founder });
    planId = plan.id;
    let pt = await call<FounderCountry>(h, 'platform.country.get', { countryCode: 'PT' }, { session: founder });
    expect(pt.settings).toMatchObject({ configured: false, saleEnabled: false, currency: 'EUR', subscriptionProviders: ['stripe'] });
    expect(pt.readiness).toEqual(['no_priced_plan']);
    expect(pt.planPrices.find((p) => p.planId === planId)).toMatchObject({ priceMonthlyCents: null, source: null });
    await expectCode(call(h, 'platform.country.set_sale', { countryCode: 'PT', enabled: true, reason: 'launch Portugal' }, { session: founder }), 'country_not_ready');
    await expectCode(call(h, 'platform.country.update', { countryCode: 'PT', subscriptionProviders: ['asaas'] }, { session: founder }), 'validation_failed');
    await expectCode(call(h, 'platform.country.update', { countryCode: 'PT', defaultTimeZone: 'America/Sao_Paulo' }, { session: founder }), 'validation_failed');
    pt = await call<FounderCountry>(h, 'platform.country.update', { countryCode: 'PT', languages: ['pt-PT', 'en-GB'], defaultLocale: 'pt-BR', paymentMethods: ['card'], defaultTimeZone: 'Atlantic/Azores' }, { session: founder });
    expect(pt.settings).toMatchObject({ configured: true, defaultTimeZone: 'Atlantic/Azores' });
    pt = await call<FounderCountry>(h, 'platform.country.set_plan_prices', { countryCode: 'PT', prices: [{ planId, priceMonthlyCents: 9_900, priceAnnualCents: 99_000 }] }, { session: founder });
    expect(pt.planPrices.find((p) => p.planId === planId)).toMatchObject({ priceMonthlyCents: 9_900, currency: 'EUR', source: 'country' });
    expect(pt.readiness).toEqual([]);
    await expectCode(call(h, 'platform.country.set_plan_prices', { countryCode: 'PT', prices: [{ planId: '0190a000-0000-7000-8000-000000000000', priceMonthlyCents: 1, priceAnnualCents: 1 }] }, { session: founder }), 'not_found');
    pt = await call<FounderCountry>(h, 'platform.country.set_usage_price', { countryCode: 'PT', meterKey: 'whatsapp.message.utility', unitPriceCents: 4, unitCostCents: 2 }, { session: founder });
    expect(pt.usagePrices.find((u) => u.meterKey === 'whatsapp.message.utility')).toMatchObject({ unitPriceCents: 4, source: 'country' });
    pt = await call<FounderCountry>(h, 'platform.country.set_sale', { countryCode: 'PT', enabled: true, reason: 'launch Portugal' }, { session: founder });
    expect(pt.settings.saleEnabled).toBe(true);
    expect(pt.settings.launchedAt).not.toBeNull();
    // Idempotent; the selling currency is locked while on sale.
    await call(h, 'platform.country.set_sale', { countryCode: 'PT', enabled: true, reason: 'again' }, { session: founder });
    await expectCode(call(h, 'platform.country.update', { countryCode: 'PT', currency: 'USD' }, { session: founder }), 'invalid_state');
    await expectCode(call(h, 'platform.country.update', { countryCode: 'PT', subscriptionProviders: [] }, { session: founder }), 'country_not_ready');
    expect(await auditCount(h, { action: 'platform.country.set_sale', outcome: 'success' })).toBe(2);
    expect(await auditCount(h, { action: 'platform.country.set_sale', outcome: 'failure' })).toBe(1);
    const history = await call<{ plans: unknown[]; usage: unknown[] }>(h, 'platform.country.price_history', { countryCode: 'PT' }, { session: founder });
    expect(history.plans).toHaveLength(1);
    expect(history.usage).toHaveLength(1);
    // Removing the price and switching off again.
    pt = await call<FounderCountry>(h, 'platform.country.set_sale', { countryCode: 'PT', enabled: false, reason: 'pause Portugal' }, { session: founder });
    pt = await call<FounderCountry>(h, 'platform.country.set_plan_prices', { countryCode: 'PT', prices: [{ planId, priceMonthlyCents: null, priceAnnualCents: null }] }, { session: founder });
    expect(pt.readiness).toEqual(['no_priced_plan']);
    pt = await call<FounderCountry>(h, 'platform.country.set_usage_price', { countryCode: 'PT', meterKey: 'whatsapp.message.utility', unitPriceCents: null }, { session: founder });
    expect(pt.usagePrices.find((u) => u.meterKey === 'whatsapp.message.utility')?.source).toBeNull();
  });

  it('usage is charged at the organization’s country price, falling back to the default', async () => {
    await call(h, 'platform.usage_price.set', { meterKey: 'ai.credit', unitPriceCents: 10, unitCostCents: 5 }, { session: founder });
    await call(h, 'platform.country.set_usage_price', { countryCode: 'BR', meterKey: 'ai.credit', unitPriceCents: 7, unitCostCents: 3 }, { session: founder });
    const entry = await withContext(h.services.db, { scope: 'system' }, (tx) =>
      h.services.spend.record(tx, { orgId, meter: 'ai.credit', quantity: 10, idempotencyKey: 'country-price-1', sourceType: 'adjustment' }),
    );
    expect(entry).toMatchObject({ amountCents: 70, costCents: 30 });
    const fallback = await withContext(h.services.db, { scope: 'system' }, (tx) =>
      h.services.spend.record(tx, { orgId: null, meter: 'ai.credit', quantity: 10, idempotencyKey: 'country-price-2', sourceType: 'adjustment' }),
    );
    expect(fallback).toMatchObject({ amountCents: 100, costCents: 50 });
    // The foundation's list shows the default prices only.
    const list = await call<{ meters: { key: string; current: { unitPriceCents: number } | null }[] }>(h, 'platform.usage_price.list', {}, { session: founder });
    expect(list.meters.find((m) => m.key === 'ai.credit')?.current?.unitPriceCents).toBe(10);
  });

  it('is permission-gated: clinic owners cannot see or change countries', async () => {
    await expectCode(call(h, 'platform.country.list', {}, { session: owner }), 'permission_denied');
    await expectCode(call(h, 'platform.country.set_sale', { countryCode: 'AR', enabled: true, reason: 'nope nope' }, { session: owner }), 'permission_denied');
    const uid = await makeUser(h, 'nobody@example.com', 'No Body');
    expect(uid).toBeTruthy();
  });
});
