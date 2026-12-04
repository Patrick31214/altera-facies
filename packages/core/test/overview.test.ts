import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId, withContext } from '@af/db';
import { SPEND_TIME_ZONE } from '../src/spend/guard';
import { STRONG_PASSWORD, call, createHarness, expectCode, makeFounder, makeUser, signIn, type Harness, type Session } from './harness';

/** Build 4 — the Founder overview (screen 19): per-currency revenue, never summed across currencies. */
let h: Harness;
let founder: Session;
let plan: { id: string };
const orgs: Record<string, { orgId: string; owner: Session }> = {};

type Overview = {
  country: string | null;
  countries: { code: string; subscriptions: number }[];
  mrr: { currency: string; mrrCents: number; subscriptions: number; averageTicketCents: number }[];
  mrrByCountry: { countryCode: string; currency: string; mrrCents: number }[];
  mrrHistory: { currency: string; points: { month: string; mrrCents: number }[] }[];
  trials: { active: number; endingIn7Days: number; started90d: number; converted90d: number; decided90d: number; conversionBp: number | null };
  churn: { canceled30d: number; base30d: number; churnBp: number | null; pastDue: number };
  partners: { balanceAvailable: { currency: string; amountCents: number }[] };
  payouts: { pendingApproval: number; due: { currency: string; amountCents: number; count: number }[] };
  support: { open: number; unassigned: number };
  waitlist: { available: boolean; pending: number };
};

const exec = (statement: ReturnType<typeof sql>) => withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute(statement));

async function makeOrg(key: string, countryCode: string, opts: { trial?: boolean } = {}) {
  const email = `${key}@overview.test`;
  const o = await call<{ organizationId: string; ownerInvitationLink: string }>(h, 'platform.organization.create', { name: `Clínica ${key}`, countryCode, clinics: [{ name: `${key} Centro` }], owner: { email, displayName: 'Dono' } }, { session: founder });
  await call(h, 'auth.invitation.accept', { token: /convite\/([\w-]+)/.exec(o.ownerInvitationLink)![1]!, displayName: 'Dono', password: STRONG_PASSWORD });
  const owner = await signIn(h, email);
  await call(h, 'platform.subscription.create', { organizationId: o.organizationId, planId: plan.id, billingCycle: 'monthly', startTrial: opts.trial ?? false }, { session: founder });
  orgs[key] = { orgId: o.organizationId, owner };
  return orgs[key];
}

beforeAll(async () => {
  h = await createHarness('overview');
  founder = await makeFounder(h);
  plan = await call<{ id: string }>(h, 'platform.plan.create', { code: 'solo', name: 'Solo', priceMonthlyCents: 29_900, priceAnnualCents: 299_000, trialDays: 14, status: 'active', entitlements: [{ key: 'limit.units', enabled: true, limitValue: 1 }] }, { session: founder });
  await makeOrg('aurora', 'BR');
  await makeOrg('bella', 'BR');
  await makeOrg('lisboa', 'PT');
  await makeOrg('trial', 'BR', { trial: true });
  // Lisbon pays in euros (its country price); Bella has paid twice and canceled this month.
  await exec(sql`update subscriptions set currency = 'EUR', unit_price_cents = 4_900, country_code = 'PT', paid_invoices = 3 where organization_id = ${orgs.lisboa!.orgId}`);
  await exec(sql`update subscriptions set started_at = now() - interval '60 days', paid_invoices = 2 where organization_id in (${orgs.aurora!.orgId}, ${orgs.bella!.orgId}, ${orgs.lisboa!.orgId})`);
  await exec(sql`update subscriptions set status = 'canceled', canceled_at = now() - interval '2 days', ended_at = now() - interval '2 days' where organization_id = ${orgs.bella!.orgId}`);
  // A partner payout waiting for approval.
  const partnerUser = await makeUser(h, 'parceira@overview.test', 'Parceira');
  await exec(sql`insert into payment_payouts (id, direction, beneficiary_type, beneficiary_user_id, provider, amount_cents, currency, method, status, description, idempotency_key)
                 values (${newId()}, 'outgoing', 'partner', ${partnerUser}, 'asaas', 12_345, 'BRL', 'pix', 'pending_approval', 'Comissões de novembro', ${`test:${newId()}`})`);
});
afterAll(() => h.close());

describe('Founder overview (screen 19)', () => {
  it('reports recurring revenue per currency and per country, never adding currencies together', async () => {
    const o = await call<Overview>(h, 'platform.overview.network', {}, { session: founder });
    expect(o.country).toBeNull();
    expect(o.mrr).toEqual([
      { currency: 'BRL', mrrCents: 29_900, subscriptions: 1, previousMrrCents: expect.any(Number) as number, averageTicketCents: 29_900 },
      { currency: 'EUR', mrrCents: 4_900, subscriptions: 1, previousMrrCents: expect.any(Number) as number, averageTicketCents: 4_900 },
    ]);
    expect(o.mrrByCountry).toEqual(expect.arrayContaining([{ countryCode: 'BR', currency: 'BRL', mrrCents: 29_900, subscriptions: 1 }, { countryCode: 'PT', currency: 'EUR', mrrCents: 4_900, subscriptions: 1 }]));
    expect(o.countries.map((c) => c.code)).toEqual(expect.arrayContaining(['BR', 'PT']));
    const eur = o.mrrHistory.find((x) => x.currency === 'EUR')!;
    expect(eur.points).toHaveLength(12);
    expect(eur.points.at(-1)!.mrrCents).toBe(4_900);
  });

  it('counts trials, conversion and churn', async () => {
    const o = await call<Overview>(h, 'platform.overview.network', {}, { session: founder });
    expect(o.trials).toMatchObject({ active: 1, endingIn7Days: 0 });
    expect(o.churn).toMatchObject({ canceled30d: 1, base30d: 3, churnBp: 3_333, pastDue: 0 });
    // The trial ends: one of one decided trials converted.
    await exec(sql`update subscriptions set status = 'active', trial_ends_at = now() - interval '1 day', paid_invoices = 1 where organization_id = ${orgs.trial!.orgId}`);
    const after = await call<Overview>(h, 'platform.overview.network', {}, { session: founder });
    expect(after.trials).toMatchObject({ active: 0, started90d: 1, decided90d: 1, converted90d: 1, conversionBp: 10_000 });
    expect(after.mrr.find((m) => m.currency === 'BRL')).toMatchObject({ mrrCents: 59_800, subscriptions: 2 });
  });

  it('narrows to one country', async () => {
    const pt = await call<Overview>(h, 'platform.overview.network', { country: 'PT' }, { session: founder });
    expect(pt.country).toBe('PT');
    expect(pt.mrr.map((m) => m.currency)).toEqual(['EUR']);
    expect(pt.churn.canceled30d).toBe(0);
    await expectCode(call(h, 'platform.overview.network', { country: 'XX' }, { session: founder }), 'validation_failed');
  });

  it('the classic overview tiles honour the country too (clinics, people, subscriptions, churn, revenue, spend, activity)', async () => {
    type Classic = {
      organizations: number; newOrganizations30d: number; clinics: number; users: number; activeSubscriptions: number; trialingSubscriptions: number;
      mrrCents: number; churn30dBp: number | null; mrrHistory: { mrrCents: number }[]; planMix: { subscriptions: number }[];
      spend: { todayCostCents: number; monthCostCents: number; monthAmountCents: number; dayLimitCents: number | null };
      whatsapp: { monthCostCents: number; monthChargedCents: number; monthMessages: number };
      recentActivity: { organizationId: string | null }[];
    };
    // Spend this month: Lisbon's own counters, and the platform total (which also holds Brazil's).
    const day = sql`(now() at time zone ${SPEND_TIME_ZONE})::date`;
    const month = sql`date_trunc('month', now() at time zone ${SPEND_TIME_ZONE})::date`;
    const lisboa = orgs.lisboa!.orgId;
    await exec(sql`insert into spend_counters (scope_key, organization_id, meter_key, period, period_start, amount_cents, cost_cents, quantity) values
      (${lisboa}, ${lisboa}, '*', 'day', ${day}, 90, 70, 1),
      (${lisboa}, ${lisboa}, '*', 'month', ${month}, 900, 700, 10),
      (${lisboa}, ${lisboa}, 'whatsapp.message', 'month', ${month}, 300, 200, 4),
      ('platform', null, '*', 'day', ${day}, 190, 170, 3),
      ('platform', null, '*', 'month', ${month}, 2_900, 2_000, 30),
      ('platform', null, 'whatsapp.message', 'month', ${month}, 800, 500, 9)`);
    const all = await call<Classic>(h, 'platform.overview.get', {}, { session: founder });
    expect(all).toMatchObject({ organizations: 4, newOrganizations30d: 4, clinics: 4, activeSubscriptions: 3, trialingSubscriptions: 0 });
    expect(all.spend).toMatchObject({ todayCostCents: 170, monthCostCents: 2_000, monthAmountCents: 2_900 });
    expect(all.whatsapp).toEqual({ monthCostCents: 500, monthChargedCents: 800, monthMessages: 9 });

    const pt = await call<Classic>(h, 'platform.overview.get', { country: 'PT' }, { session: founder });
    expect(pt).toMatchObject({ organizations: 1, newOrganizations30d: 1, clinics: 1, users: 1, activeSubscriptions: 1, trialingSubscriptions: 0, mrrCents: 4_900, churn30dBp: 0 });
    expect(pt.mrrHistory.at(-1)!.mrrCents).toBe(4_900);
    expect(pt.planMix).toEqual([expect.objectContaining({ subscriptions: 1, mrrCents: 4_900 })]);
    expect(pt.spend).toMatchObject({ todayCostCents: 70, monthCostCents: 700, monthAmountCents: 900 });
    expect(pt.whatsapp).toEqual({ monthCostCents: 200, monthChargedCents: 300, monthMessages: 4 });
    expect(pt.recentActivity.every((a) => a.organizationId === lisboa)).toBe(true);

    const br = await call<Classic>(h, 'platform.overview.get', { country: 'BR' }, { session: founder });
    // Aurora and the converted trial are live; Bella canceled this month (one of two paying a month ago).
    expect(br).toMatchObject({ organizations: 3, clinics: 3, users: 3, activeSubscriptions: 2, trialingSubscriptions: 0, mrrCents: 59_800, churn30dBp: 5_000 });
    expect(br.spend).toMatchObject({ todayCostCents: 0, monthCostCents: 0 });
    expect(br.recentActivity.length).toBeGreaterThan(0);
    expect(br.recentActivity.some((a) => a.organizationId === lisboa)).toBe(false);

    const none = await call<Classic>(h, 'platform.overview.get', { country: 'AR' }, { session: founder });
    expect(none).toMatchObject({ organizations: 0, clinics: 0, users: 0, activeSubscriptions: 0, mrrCents: 0, churn30dBp: null });
    expect(none.mrrHistory.every((m) => m.mrrCents === 0)).toBe(true);
    await expectCode(call(h, 'platform.overview.get', { country: 'XX' }, { session: founder }), 'validation_failed');
  });

  it('shows payouts due, support load and the waitlist', async () => {
    await call(h, 'support.ticket.create', { subject: 'Dúvida sobre a fatura', body: 'Onde vejo o recibo?' }, { session: orgs.aurora!.owner, tenant: { orgId: orgs.aurora!.orgId } });
    const o = await call<Overview>(h, 'platform.overview.network', {}, { session: founder });
    expect(o.payouts).toMatchObject({ pendingApproval: 1, due: [{ currency: 'BRL', amountCents: 12_345, count: 1 }] });
    expect(o.support.open).toBe(1);
    expect(o.waitlist.available).toBe(true);
    const pt = await call<Overview>(h, 'platform.overview.network', { country: 'PT' }, { session: founder });
    expect(pt.support.open).toBe(0);
  });

  it('is the Founder’s (and permitted platform staff’s) only', async () => {
    await expectCode(call(h, 'platform.overview.network', {}, { session: orgs.aurora!.owner }), 'permission_denied');
  });
});
