import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId, withContext } from '@af/db';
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
