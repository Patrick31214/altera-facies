import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext } from '@af/db';
import { AppError, isFlagEnabled, resolveEntitlements } from '../src/index';
import { call, createHarness, expectCode, makeFounder, type Harness, type Session } from './harness';

let h: Harness;
let founder: Session;
let orgId: string;

const ents = [
  { key: 'module.studio_3d', enabled: true },
  { key: 'module.face_ai', enabled: true },
  { key: 'module.copilot', enabled: true },
  { key: 'limit.seats', enabled: true, limitValue: 3 },
  { key: 'limit.units', enabled: true, limitValue: 1 },
  { key: 'limit.whatsapp_messages_month', enabled: true, limitValue: 2000 },
  { key: 'limit.ai_credits_month', enabled: true, limitValue: 500 },
  { key: 'limit.reconstructions_3d_month', enabled: true, limitValue: null },
  { key: 'whatsapp.platform_number', enabled: true },
];

beforeAll(async () => {
  h = await createHarness('founder');
  founder = await makeFounder(h);
  const o = await call<{ organizationId: string }>(h, 'platform.organization.create', { name: 'Clínica Aurora', clinics: [{ name: 'Centro' }], owner: { email: 'owner@aurora.com.br', displayName: 'Owner' } }, { session: founder });
  orgId = o.organizationId;
});
afterAll(() => h.close());

type Plan = { id: string; code: string; status: string; deleted: boolean; liveSubscriptions: number; estimatedMarginBp: number | null; entitlements: { key: string }[] };

describe('plans', () => {
  let pro: Plan;
  it('creates, edits, duplicates, archives, restores and soft-deletes plans', async () => {
    pro = await call<Plan>(h, 'platform.plan.create', { code: 'pro-3d', name: 'Pro 3D', priceMonthlyCents: 49_900, priceAnnualCents: 499_000, trialDays: 14, status: 'active', entitlements: ents }, { session: founder });
    expect(pro.entitlements).toHaveLength(ents.length);
    expect(pro.estimatedMarginBp).toBeNull(); // unlimited 3D reconstructions → margin unknown
    await expectCode(call(h, 'platform.plan.create', { code: 'pro-3d', name: 'Dup', priceMonthlyCents: 1, priceAnnualCents: 1 }, { session: founder }), 'already_exists');
    await expectCode(call(h, 'platform.plan.create', { code: 'bad window', name: 'x', priceMonthlyCents: 1, priceAnnualCents: 1 }, { session: founder }), 'validation_failed');
    await expectCode(
      call(h, 'platform.plan.create', { code: 'window', name: 'x', priceMonthlyCents: 1, priceAnnualCents: 1, availableFrom: '2026-12-01T00:00:00Z', availableUntil: '2026-11-01T00:00:00Z' }, { session: founder }),
      'validation_failed',
    );
    await call(h, 'platform.usage_price.set', { meterKey: 'face3d.reconstruction', unitPriceCents: 200, unitCostCents: 80 }, { session: founder });
    await call(h, 'platform.usage_price.set', { meterKey: 'whatsapp.message.utility', unitPriceCents: 6, unitCostCents: 4 }, { session: founder });
    await call(h, 'platform.usage_price.set', { meterKey: 'ai.credit', unitPriceCents: 10, unitCostCents: 5 }, { session: founder });
    const edited = await call<Plan>(h, 'platform.plan.update', { planId: pro.id, entitlements: ents.map((e) => (e.key === 'limit.reconstructions_3d_month' ? { ...e, limitValue: 20 } : e)) }, { session: founder });
    // (49900 - (2000*4 + 500*5 + 20*80)) / 49900 = 75.75%
    expect(edited.estimatedMarginBp).toBe(7575);
    const copy = await call<Plan>(h, 'platform.plan.duplicate', { planId: pro.id }, { session: founder });
    expect(copy).toMatchObject({ code: 'pro-3d-copia', status: 'draft' });
    const copy2 = await call<Plan>(h, 'platform.plan.duplicate', { planId: pro.id }, { session: founder });
    expect(copy2.code).toBe('pro-3d-copia-2');
    const archived = await call<Plan>(h, 'platform.plan.archive', { planId: copy.id }, { session: founder });
    expect(archived.status).toBe('archived');
    await expectCode(call(h, 'platform.plan.archive', { planId: copy.id }, { session: founder }), 'conflict');
    const list = await call<{ items: Plan[] }>(h, 'platform.plan.list', { view: 'archived' }, { session: founder });
    expect(list.items.map((p) => p.id)).toEqual([copy.id]);
    await call(h, 'platform.plan.unarchive', { planId: copy.id }, { session: founder });
    const deleted = await call<Plan>(h, 'platform.plan.delete', { planId: copy2.id, reason: 'duplicate by mistake' }, { session: founder });
    expect(deleted.deleted).toBe(true);
    const trash = await call<{ items: Plan[] }>(h, 'platform.plan.list', { view: 'deleted' }, { session: founder });
    expect(trash.items.map((p) => p.id)).toEqual([copy2.id]);
    const restored = await call<Plan>(h, 'platform.plan.restore', { planId: copy2.id }, { session: founder });
    expect(restored.deleted).toBe(false);
    const got = await call<Plan>(h, 'platform.plan.get', { planId: pro.id }, { session: founder });
    expect(got.code).toBe('pro-3d');
  });

  it('subscribes a clinic with a promo code and resolves entitlements', async () => {
    const code = await call<{ id: string; code: string }>(
      h,
      'platform.promo_code.create',
      { code: 'fundador30', discountKind: 'percent', percentBp: 3000, durationCycles: 3, maxRedemptions: 1, firstPurchaseOnly: true, planIds: [pro.id] },
      { session: founder },
    );
    expect(code.code).toBe('FUNDADOR30');
    await expectCode(call(h, 'platform.promo_code.create', { code: 'NOPCT', discountKind: 'percent' }, { session: founder }), 'validation_failed');
    const link = await call<{ id: string; slug: string; url: string }>(h, 'platform.promo_link.create', { promoCodeId: code.id, utmCampaign: 'agente-lucas', ref: 'lucas' }, { session: founder });
    expect(link.url).toContain('/p/fundador30-agente-lucas');
    expect(link.url).toContain('utm_campaign=agente-lucas');
    const opened = await call<{ code: string; valid: boolean }>(h, 'promo.link.open', { slug: link.slug });
    expect(opened).toMatchObject({ code: 'FUNDADOR30', valid: true });

    const sub = await call<{ id: string; status: string; mrrCents: number; promoCode: string }>(
      h,
      'platform.subscription.create',
      { organizationId: orgId, planId: pro.id, billingCycle: 'monthly', promoLinkSlug: link.slug, startTrial: false },
      { session: founder },
    );
    expect(sub).toMatchObject({ status: 'active', promoCode: 'FUNDADOR30', mrrCents: 34_930 });
    const links = await call<{ items: { clicks: number; conversions: number }[] }>(h, 'platform.promo_link.list', { promoCodeId: code.id }, { session: founder });
    expect(links.items[0]).toMatchObject({ clicks: 1, conversions: 1 });
    const hist = await call<{ items: { code: string; organizationName: string }[] }>(h, 'platform.redemption.list', {}, { session: founder });
    expect(hist.items[0]).toMatchObject({ code: 'FUNDADOR30', organizationName: 'Clínica Aurora' });

    const resolved = await withContext(h.services.db, { scope: 'system' }, (tx) => resolveEntitlements(tx, orgId));
    expect(resolved.enabled['module.studio_3d']).toBe(true);
    expect(resolved.enabled['module.marketing_ai']).toBe(false);
    expect(resolved.limits['limit.seats']).toBe(3);
    expect(resolved.limits['limit.active_patients']).toBe(0);

    // Overrides on top of the plan.
    await call(h, 'platform.subscription.set_overrides', { subscriptionId: sub.id, overrides: [{ key: 'limit.seats', enabled: true, limitValue: 10, reason: 'negotiated' }, { key: 'module.marketing_ai', enabled: true }] }, { session: founder });
    const after = await withContext(h.services.db, { scope: 'system' }, (tx) => resolveEntitlements(tx, orgId));
    expect(after.limits['limit.seats']).toBe(10);
    expect(after.enabled['module.marketing_ai']).toBe(true);

    // The plan can't be deleted while a clinic is on it.
    await expectCode(call(h, 'platform.plan.delete', { planId: pro.id, reason: 'try' }, { session: founder }), 'conflict');
    // One live subscription per organization.
    await expectCode(call(h, 'platform.subscription.create', { organizationId: orgId, planId: pro.id, billingCycle: 'annual' }, { session: founder }), 'conflict');

    // Promo capacity and first-purchase rules.
    const o2 = await call<{ organizationId: string }>(h, 'platform.organization.create', { name: 'Sorriso Vivo', clinics: [{ name: 'Sede' }], owner: { email: 'sv@sorriso.com', displayName: 'SV' } }, { session: founder });
    const err = await expectCode(call(h, 'platform.subscription.create', { organizationId: o2.organizationId, planId: pro.id, billingCycle: 'monthly', promoCode: 'FUNDADOR30' }, { session: founder }), 'promo_invalid');
    expect(err.details.reason).toBe('exhausted');
    const trial = await call<{ status: string; mrrCents: number; trialEndsAt: string }>(h, 'platform.subscription.create', { organizationId: o2.organizationId, planId: pro.id, billingCycle: 'annual' }, { session: founder });
    expect(trial.status).toBe('trialing');
    expect(trial.mrrCents).toBe(0);

    // Status changes and plan change.
    await call(h, 'platform.subscription.set_status', { subscriptionId: sub.id, status: 'paused', reason: 'clinic on vacation' }, { session: founder });
    const r = await call<{ status: string }>(h, 'platform.subscription.set_status', { subscriptionId: sub.id, status: 'active', reason: 'back' }, { session: founder });
    expect(r.status).toBe('active');
    const basic = await call<Plan>(h, 'platform.plan.create', { code: 'solo', name: 'Solo', priceMonthlyCents: 29_900, priceAnnualCents: 299_000, status: 'active', entitlements: [] }, { session: founder });
    const changed = await call<{ planName: string; unitPriceCents: number }>(h, 'platform.subscription.change_plan', { subscriptionId: sub.id, planId: basic.id }, { session: founder });
    expect(changed).toMatchObject({ planName: 'Solo', unitPriceCents: 29_900 });
    const subs = await call<{ items: unknown[] }>(h, 'platform.subscription.list', {}, { session: founder });
    expect(subs.items.length).toBe(2);
    const provider = await call<{ connected: boolean }>(h, 'platform.billing.provider_status', {}, { session: founder });
    expect(provider.connected).toBe(false);
  });

  it('promo codes: validity window, per-customer limit, pause, delete and restore', async () => {
    const c = await call<{ id: string }>(h, 'platform.promo_code.create', { code: 'VERAO', discountKind: 'fixed', amountOffCents: 5_000, validFrom: '2020-01-01T00:00:00Z', validUntil: '2020-02-01T00:00:00Z' }, { session: founder });
    const plans = await call<{ items: Plan[] }>(h, 'platform.plan.list', {}, { session: founder });
    const o3 = await call<{ organizationId: string }>(h, 'platform.organization.create', { name: 'Bella Face', clinics: [{ name: 'Sede' }], owner: { email: 'bf@bella.com', displayName: 'BF' } }, { session: founder });
    const e = await expectCode(call(h, 'platform.subscription.create', { organizationId: o3.organizationId, planId: plans.items.find((p) => p.code === 'solo')!.id, billingCycle: 'monthly', promoCode: 'VERAO' }, { session: founder }), 'promo_invalid');
    expect(e.details.reason).toBe('expired');
    await call(h, 'platform.promo_code.update', { promoCodeId: c.id, validUntil: null, status: 'paused' }, { session: founder });
    const e2 = await expectCode(call(h, 'platform.subscription.create', { organizationId: o3.organizationId, planId: plans.items.find((p) => p.code === 'solo')!.id, billingCycle: 'monthly', promoCode: 'VERAO' }, { session: founder }), 'promo_invalid');
    expect(e2.details.reason).toBe('inactive');
    await call(h, 'platform.promo_code.delete', { promoCodeId: c.id, reason: 'campaign over' }, { session: founder });
    const deleted = await call<{ items: { id: string }[] }>(h, 'platform.promo_code.list', { view: 'deleted' }, { session: founder });
    expect(deleted.items.map((x) => x.id)).toEqual([c.id]);
    await call(h, 'platform.promo_code.restore', { promoCodeId: c.id }, { session: founder });
    const list = await call<{ items: { id: string }[] }>(h, 'platform.promo_code.list', {}, { session: founder });
    expect(list.items.map((x) => x.id)).toContain(c.id);
  });
});

describe('spend guard, ledger, limits and kill switch (law 15)', () => {
  it('records usage idempotently at the current price and updates the counters', async () => {
    await call(h, 'platform.usage_price.set', { meterKey: 'whatsapp.message.marketing', unitPriceCents: 9, unitCostCents: 6 }, { session: founder });
    const prices = await call<{ meters: { key: string; current: { unitPriceCents: number } | null; history: unknown[] }[] }>(h, 'platform.usage_price.list', {}, { session: founder });
    expect(prices.meters.find((m) => m.key === 'whatsapp.message.marketing')?.current?.unitPriceCents).toBe(9);
    const rec = (key: string) =>
      withContext(h.services.db, { scope: 'system' }, (tx) =>
        h.services.spend.record(tx, { orgId, meter: 'whatsapp.message.marketing', quantity: 100, idempotencyKey: key, sourceType: 'job' }),
      );
    const a = await rec('msg-batch-1');
    expect(a).toMatchObject({ amountCents: 900, costCents: 600, duplicate: false });
    const b = await rec('msg-batch-1');
    expect(b).toMatchObject({ id: a.id, amountCents: 900, duplicate: true });
    await rec('msg-batch-2');
    const summary = await call<{ counters: { meterKey: string; period: string; costCents: number }[] }>(h, 'platform.spend.summary', {}, { session: founder });
    expect(summary.counters.find((c) => c.meterKey === '*' && c.period === 'month')?.costCents).toBe(1200);
    const ledger = await call<{ items: unknown[]; nextCursor: string | null }>(h, 'platform.spend.ledger', { limit: 1 }, { session: founder });
    expect(ledger.items).toHaveLength(1);
    const page2 = await call<{ items: unknown[]; nextCursor: string | null }>(h, 'platform.spend.ledger', { limit: 1, cursor: ledger.nextCursor! }, { session: founder });
    expect(page2.items).toHaveLength(1);
    // Corrections are reversing entries; the ledger itself is append-only.
    const upd = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute(sql`update spend_ledger set amount_cents = 0`)).catch((e: unknown) => e);
    expect(upd).toBeInstanceOf(Error);
  });

  it('blocks spending over a limit and when the kill switch is on', async () => {
    await h.services.spend.assertAllowed({ orgId, meter: 'whatsapp.message.marketing' });
    await call(h, 'platform.spend_limit.set', { scopeType: 'organization', organizationId: orgId, meterKey: '*', period: 'month', measure: 'cost', limitCents: 1_000 }, { session: founder });
    await expectCode(h.services.spend.assertAllowed({ orgId, meter: 'ai.credit' }), 'spend_limit_reached');
    const sum = await call<{ limits: { id: string; usedCents: number }[] }>(h, 'platform.spend.summary', {}, { session: founder });
    expect(sum.limits[0]?.usedCents).toBe(1200);
    await call(h, 'platform.spend_limit.delete', { limitId: sum.limits[0]!.id, reason: 'raise later' }, { session: founder });
    await h.services.spend.assertAllowed({ orgId, meter: 'ai.credit' });
    await call(h, 'platform.spend_limit.restore', { limitId: sum.limits[0]!.id }, { session: founder });
    await call(h, 'platform.spend_limit.set', { scopeType: 'organization', organizationId: orgId, meterKey: '*', period: 'month', measure: 'cost', limitCents: 100_000 }, { session: founder });
    await h.services.spend.assertAllowed({ orgId, meter: 'ai.credit', estimatedCostCents: 10 });
    await expectCode(h.services.spend.assertAllowed({ orgId, meter: 'ai.credit', estimatedCostCents: 200_000 }), 'spend_limit_reached');

    const k = await call<{ active: boolean }>(h, 'platform.kill_switch.activate', { scopeType: 'platform', reason: 'anomaly in AI spend' }, { session: founder });
    expect(k.active).toBe(true);
    await expectCode(h.services.spend.assertAllowed({ orgId: null, meter: 'ai.credit' }), 'spend_paused');
    const ov = await call<{ spend: { paused: boolean; pausedReason: string } }>(h, 'platform.overview.get', {}, { session: founder });
    expect(ov.spend).toMatchObject({ paused: true, pausedReason: 'anomaly in AI spend' });
    await call(h, 'platform.kill_switch.release', { scopeType: 'platform' }, { session: founder });
    await call(h, 'platform.kill_switch.activate', { scopeType: 'organization', organizationId: orgId, reason: 'billing dispute' }, { session: founder });
    await expectCode(h.services.spend.assertAllowed({ orgId, meter: 'ai.credit' }), 'spend_paused');
    await h.services.spend.assertAllowed({ orgId: null, meter: 'ai.credit' });
    await call(h, 'platform.kill_switch.release', { scopeType: 'organization', organizationId: orgId }, { session: founder });
  });

  it('the kill switch requires a recent step-up', async () => {
    h.advance(h.services.config.session.stepUpMinutes * 60_000 + 1_000);
    await expectCode(call(h, 'platform.kill_switch.activate', { scopeType: 'platform', reason: 'test' }, { session: founder }), 'step_up_required');
  });
});

describe('overview, organizations, audit and flags', () => {
  it('reports real numbers', async () => {
    const o = await call<{ organizations: number; clinics: number; activeSubscriptions: number; trialingSubscriptions: number; mrrCents: number; mrrHistory: { month: string; mrrCents: number }[]; planMix: unknown[]; recentActivity: unknown[] }>(
      h,
      'platform.overview.get',
      {},
      { session: founder },
    );
    expect(o.organizations).toBe(3);
    expect(o.clinics).toBe(3);
    expect(o.activeSubscriptions).toBe(1);
    expect(o.trialingSubscriptions).toBe(1);
    expect(o.mrrCents).toBe(29_900 - 8_970); // Solo with 30% for the remaining cycles
    expect(o.mrrHistory).toHaveLength(12);
    expect(o.mrrHistory[11]?.mrrCents).toBe(o.mrrCents);
    expect(o.planMix).toHaveLength(1);
    expect(o.recentActivity.length).toBeGreaterThan(0);
    const orgs = await call<{ items: { name: string; planName: string | null }[] }>(h, 'platform.organization.list', { q: 'auro' }, { session: founder });
    expect(orgs.items).toEqual([expect.objectContaining({ name: 'Clínica Aurora', planName: 'Solo' })]);
    await call(h, 'platform.organization.set_status', { organizationId: orgId, status: 'suspended', reason: 'unpaid' }, { session: founder });
    const s = await call<{ items: unknown[] }>(h, 'platform.organization.list', { status: 'suspended' }, { session: founder });
    expect(s.items).toHaveLength(1);
    const audit = await call<{ items: { action: string }[]; nextCursor: string | null }>(h, 'platform.audit.list', { action: 'platform.plan.create', limit: 2 }, { session: founder });
    expect(audit.items).toHaveLength(2);
    expect(audit.nextCursor).not.toBeNull();
  });

  it('feature flags with overrides', async () => {
    await call(h, 'platform.flag.upsert', { key: 'studio.new_renderer', description: 'Novo renderizador', defaultEnabled: false }, { session: founder });
    await call(h, 'platform.flag.override', { key: 'studio.new_renderer', organizationId: orgId, enabled: true }, { session: founder });
    expect(await withContext(h.services.db, { scope: 'system' }, (tx) => isFlagEnabled(tx, 'studio.new_renderer', { organizationId: orgId }))).toBe(true);
    expect(await withContext(h.services.db, { scope: 'system' }, (tx) => isFlagEnabled(tx, 'studio.new_renderer', {}))).toBe(false);
    expect(await withContext(h.services.db, { scope: 'system' }, (tx) => isFlagEnabled(tx, 'missing.flag', {}))).toBe(false);
    const flags = await call<{ items: { overrides: unknown[] }[] }>(h, 'platform.flag.list', {}, { session: founder });
    expect(flags.items[0]?.overrides).toHaveLength(1);
    expect(AppError).toBeDefined();
  });
});

describe('console read endpoints', () => {
  it('reads one organization, one promo code, a subscription’s overrides, and trial entitlements', async () => {
    const orgs = await call<{ items: { id: string; name: string }[] }>(h, 'platform.organization.list', { q: 'Sorriso' }, { session: founder });
    const sv = orgs.items[0]!;
    const detail = await call<{ name: string; clinics: unknown[]; membersCount: number; subscriptionId: string | null }>(h, 'platform.organization.get', { organizationId: sv.id }, { session: founder });
    expect(detail).toMatchObject({ name: 'Sorriso Vivo', membersCount: 0 });
    expect(detail.clinics).toHaveLength(1);
    expect(detail.subscriptionId).not.toBeNull();
    // A trialing subscription resolves entitlements (trial end read from raw SQL).
    const ent = await call<{ subscription: { status: string; trialEndsAt: string } }>(h, 'billing.entitlement.get', {}, { session: founder, tenant: { orgId: sv.id } });
    expect(ent.subscription).toMatchObject({ status: 'trialing' });
    expect(new Date(ent.subscription.trialEndsAt).getTime()).toBeGreaterThan(Date.now());
    const codes = await call<{ items: { id: string; code: string }[] }>(h, 'platform.promo_code.list', {}, { session: founder });
    const one = await call<{ code: string }>(h, 'platform.promo_code.get', { promoCodeId: codes.items[0]!.id }, { session: founder });
    expect(one.code).toBe(codes.items[0]!.code);
    const subs = await call<{ items: { id: string; organizationId: string }[] }>(h, 'platform.subscription.list', {}, { session: founder });
    const aurora = subs.items.find((s) => s.organizationId === orgId)!;
    const ov = await call<{ overrides: { key: string; limitValue: number | null }[] }>(h, 'platform.subscription.get_overrides', { subscriptionId: aurora.id }, { session: founder });
    expect(ov.overrides.map((o) => o.key)).toEqual(['limit.seats', 'module.marketing_ai']);
  });
});
