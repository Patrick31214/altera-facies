import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { dunningActions, dunningPolicies, encodeCursor, invoices, newId, organizations, plans, promoCodes, promoLinks, redemptions, subscriptions, users, type Tx } from '@af/db';
import { defineAction } from '../actions/define';
import type { ActionContext } from '../actions/types';
import { AppError } from '../errors';
import { aadFor } from '../crypto/fields';
import { emailAad } from '../auth/users';
import { formatTaxId, loadCountrySettings, planPriceIn } from '../countries/index';
import { isProviderId, type ProviderId } from '../payments/catalog';
import { gatewayOf, paymentsRouter } from '../payments/service';
import { BUILT_IN_DUNNING, addCycle, cancelSubscriptionNow, chargedAmount, dunningPolicyFor, markInvoicePaid } from '../billing/charging';
import { billingHooks } from '../billing/hooks';
import { purchasablePlan } from './founder-plans';
import { validatePromo } from './founder-subscriptions';
import { S, iso, isoOrNull, okOutput, OK, pageLimit, pageOutput, readCursor, requireActor, zId, zIso, zPageInput, zReason } from './shared';

const TAGS = ['billing'];
const org = { auth: 'session' as const, tenant: 'organization' as const, tags: TAGS };
const zCycle = z.enum(['monthly', 'annual']);

// ── Shapes ──────────────────────────────────────────────────────────────────────────
const zInvoice = z.object({
  id: zId(),
  number: z.string(),
  status: z.enum(['open', 'paid', 'void', 'uncollectible', 'refunded', 'partially_refunded']),
  currency: z.string(),
  subtotalCents: z.number().int(),
  discountCents: z.number().int(),
  totalCents: z.number().int(),
  amountPaidCents: z.number().int(),
  amountRefundedCents: z.number().int(),
  periodStart: zIso(),
  periodEnd: zIso(),
  dueAt: zIso(),
  paidAt: zIso().nullable(),
  provider: z.string(),
  hostedUrl: z.string().nullable(),
  attemptCount: z.number().int(),
  nextAttemptAt: zIso().nullable(),
  lastFailureReason: z.string().nullable(),
  receiptNumber: z.string().nullable(),
  createdAt: zIso(),
});

const invoiceOut = (i: typeof invoices.$inferSelect): z.input<typeof zInvoice> => ({
  id: i.id,
  number: i.number,
  status: i.status,
  currency: i.currency,
  subtotalCents: i.subtotalCents,
  discountCents: i.discountCents,
  totalCents: i.totalCents,
  amountPaidCents: i.amountPaidCents,
  amountRefundedCents: i.amountRefundedCents,
  periodStart: iso(i.periodStart),
  periodEnd: iso(i.periodEnd),
  dueAt: iso(i.dueAt),
  paidAt: isoOrNull(i.paidAt),
  provider: i.provider,
  hostedUrl: i.status === 'open' ? i.hostedUrl : null,
  attemptCount: i.attemptCount,
  nextAttemptAt: isoOrNull(i.nextAttemptAt),
  lastFailureReason: i.lastFailureReason,
  receiptNumber: i.receiptNumber,
  createdAt: iso(i.createdAt),
});

const zBillingSubscription = z.object({
  id: zId(),
  planId: zId(),
  planName: z.string(),
  status: z.enum(['incomplete', 'trialing', 'active', 'past_due', 'suspended', 'paused', 'canceled']),
  billingCycle: zCycle,
  currency: z.string(),
  unitPriceCents: z.number().int(),
  /** What the next cycle costs (promotion applied while it lasts). */
  nextChargeCents: z.number().int(),
  discountCyclesRemaining: z.number().int().nullable(),
  promoCode: z.string().nullable(),
  trialEndsAt: zIso().nullable(),
  currentPeriodStart: zIso(),
  currentPeriodEnd: zIso(),
  cancelAtPeriodEnd: z.boolean(),
  graceUntil: zIso().nullable(),
  suspendedAt: zIso().nullable(),
  provider: z.string().nullable(),
  checkoutUrl: z.string().nullable(),
  canManagePaymentMethod: z.boolean(),
});

async function subOut(tx: Tx, s: typeof subscriptions.$inferSelect): Promise<z.input<typeof zBillingSubscription>> {
  const [p] = await tx.select({ name: plans.name }).from(plans).where(eq(plans.id, s.planId));
  const [c] = s.promoCodeId ? await tx.select({ code: promoCodes.code }).from(promoCodes).where(eq(promoCodes.id, s.promoCodeId)) : [];
  return {
    id: s.id,
    planId: s.planId,
    planName: p?.name ?? '',
    status: s.status,
    billingCycle: s.billingCycle,
    currency: s.currency,
    unitPriceCents: s.unitPriceCents,
    nextChargeCents: chargedAmount(s),
    discountCyclesRemaining: s.discountCyclesRemaining,
    promoCode: c?.code ?? null,
    trialEndsAt: isoOrNull(s.trialEndsAt),
    currentPeriodStart: iso(s.currentPeriodStart),
    currentPeriodEnd: iso(s.currentPeriodEnd),
    cancelAtPeriodEnd: s.cancelAtPeriodEnd,
    graceUntil: isoOrNull(s.graceUntil),
    suspendedAt: isoOrNull(s.suspendedAt),
    provider: s.provider,
    checkoutUrl: s.status === 'incomplete' ? s.checkoutUrl : null,
    canManagePaymentMethod: s.provider === 'stripe' && !!s.providerCustomerRef,
  };
}

async function currentSub(tx: Tx, orgId: string, lock = false) {
  const q = tx
    .select()
    .from(subscriptions)
    .where(and(eq(subscriptions.organizationId, orgId), isNull(subscriptions.deletedAt), sql`${subscriptions.status} <> 'canceled'`))
    .orderBy(desc(subscriptions.createdAt))
    .limit(1);
  const [s] = lock ? await q.for('update') : await q;
  return s ?? null;
}

async function orgOf(tx: Tx, id: string) {
  const [o] = await tx.select().from(organizations).where(and(eq(organizations.id, id), isNull(organizations.deletedAt)));
  if (!o) throw new AppError('not_found', { details: { resource: 'organization' } });
  return o;
}

// ── Plans for the clinic's country and the price preview ─────────────────────────────
const zOffer = z.object({
  planId: zId(),
  code: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  currency: z.string(),
  priceMonthlyCents: z.number().int(),
  priceAnnualCents: z.number().int(),
  trialDays: z.number().int(),
  promoLabel: z.string().nullable(),
  entitlements: z.array(z.object({ key: z.string(), enabled: z.boolean(), limitValue: z.number().int().nullable() })),
});

export const listOffers = defineAction({
  ...org,
  id: 'billing.plan.catalog',
  method: 'GET',
  path: '/org/billing/plans',
  summary: S('Planos disponíveis no país da clínica, com preços na moeda do país', 'Plans available in the clinic’s country, priced in its currency', 'Planes disponibles en el país de la clínica, con precios en su moneda'),
  permission: 'billing.subscription.read',
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: z.object({ countryCode: z.string(), currency: z.string(), saleEnabled: z.boolean(), providers: z.array(z.string()), items: z.array(zOffer) }),
  handler: async (ctx) => {
    const o = await orgOf(ctx.tx, ctx.tenant.orgId as string);
    const settings = await loadCountrySettings(ctx.tx, o.countryCode);
    const now = ctx.services.now();
    const rows = await ctx.tx.execute<{ id: string }>(sql`
      select id from plans where deleted_at is null and status = 'active' and visibility = 'public'
        and (available_from is null or available_from <= ${now}) and (available_until is null or available_until > ${now})
      order by display_order, name`);
    const items: z.input<typeof zOffer>[] = [];
    for (const r of rows.rows) {
      const price = await planPriceIn(ctx.tx, r.id, o.countryCode);
      if (!price) continue;
      const [p] = await ctx.tx.select().from(plans).where(eq(plans.id, r.id));
      const ents = await ctx.tx.execute<{ entitlement_key: string; enabled: boolean; limit_value: number | null }>(sql`
        select entitlement_key, enabled, limit_value from plan_entitlements where plan_id = ${r.id} and deleted_at is null order by entitlement_key`);
      items.push({
        planId: r.id,
        code: p!.code,
        name: p!.name,
        description: p!.description,
        currency: price.currency,
        priceMonthlyCents: price.priceMonthlyCents,
        priceAnnualCents: price.priceAnnualCents,
        trialDays: p!.trialDays,
        promoLabel: p!.promoLabel,
        entitlements: ents.rows.map((e) => ({ key: e.entitlement_key, enabled: e.enabled, limitValue: e.limit_value === null ? null : Number(e.limit_value) })),
      });
    }
    let providers: ProviderId[] = [];
    try {
      const router = paymentsRouter(ctx.services);
      providers = settings.subscriptionProviders.filter((p) => router.gateway(p)?.configured());
    } catch {
      providers = [];
    }
    return { countryCode: o.countryCode, currency: settings.currency, saleEnabled: settings.saleEnabled, providers, items };
  },
});

interface Quote {
  plan: NonNullable<Awaited<ReturnType<typeof purchasablePlan>>>;
  currency: string;
  unitPriceCents: number;
  promo: Awaited<ReturnType<typeof validatePromo>> | null;
  linkId: string | null;
  firstChargeCents: number;
  trialDays: number;
  firstChargeAt: Date;
}

async function quote(ctx: ActionContext, orgId: string, input: { planId: string; billingCycle: 'monthly' | 'annual'; promoCode?: string | undefined; promoLinkSlug?: string | undefined }): Promise<Quote> {
  const now = ctx.services.now();
  const o = await orgOf(ctx.tx, orgId);
  const plan = await purchasablePlan(ctx.tx, input.planId, now);
  if (!plan || plan.visibility === 'hidden') throw new AppError('plan_unavailable');
  const price = await planPriceIn(ctx.tx, plan.id, o.countryCode);
  if (!price) throw new AppError('plan_unavailable', { details: { reason: 'not_sold_in_country', country: o.countryCode } });
  let code = input.promoCode?.trim().toUpperCase();
  let linkId: string | null = null;
  if (input.promoLinkSlug) {
    const [link] = await ctx.tx.select().from(promoLinks).where(and(eq(promoLinks.slug, input.promoLinkSlug), isNull(promoLinks.deletedAt), eq(promoLinks.status, 'active')));
    if (!link) throw new AppError('promo_invalid', { details: { reason: 'unknown_link' } });
    const [c] = await ctx.tx.select({ code: promoCodes.code }).from(promoCodes).where(eq(promoCodes.id, link.promoCodeId));
    if (code && c && code !== c.code) throw new AppError('promo_invalid', { details: { reason: 'link_code_mismatch' } });
    code = c?.code;
    linkId = link.id;
  }
  // A promotional plan is reachable only through a promotion.
  if (plan.visibility === 'promotional' && !code) throw new AppError('plan_unavailable', { details: { reason: 'promotional_plan' } });
  const promo = code ? await validatePromo(ctx.tx, { code, planId: plan.id, organizationId: orgId, now }) : null;
  if (promo?.discountKind === 'fixed' && promo.currency !== price.currency) throw new AppError('promo_invalid', { details: { reason: 'currency' } });
  const unit = input.billingCycle === 'monthly' ? price.priceMonthlyCents : price.priceAnnualCents;
  const firstCharge = chargedAmount({
    unitPriceCents: unit,
    discountKind: promo?.discountKind ?? null,
    discountPercentBp: promo?.percentBp ?? null,
    discountAmountCents: promo?.amountOffCents ?? null,
    discountCyclesRemaining: promo ? promo.durationCycles : null,
  });
  const trialDays = plan.trialDays;
  return { plan, currency: price.currency, unitPriceCents: unit, promo, linkId, firstChargeCents: firstCharge, trialDays, firstChargeAt: new Date(now.getTime() + trialDays * 86_400_000) };
}

const zCheckoutInput = {
  planId: zId(),
  billingCycle: zCycle,
  promoCode: z.string().trim().max(40).optional(),
  promoLinkSlug: z.string().max(80).optional(),
};

export const previewCheckout = defineAction({
  ...org,
  id: 'billing.checkout.preview',
  method: 'POST',
  path: '/org/billing/checkout/preview',
  summary: S('Simular a assinatura: preço, desconto, teste grátis e primeira cobrança', 'Preview the subscription: price, discount, free trial and first charge', 'Simular la suscripción: precio, descuento, prueba gratis y primer cobro'),
  permission: 'billing.subscription.read',
  audit: 'read',
  ai: 'never',
  successStatus: 200,
  input: z.object(zCheckoutInput),
  output: z.object({ currency: z.string(), unitPriceCents: z.number().int(), discountCents: z.number().int(), firstChargeCents: z.number().int(), discountCycles: z.number().int().nullable(), trialDays: z.number().int(), firstChargeAt: zIso() }),
  handler: async (ctx, input) => {
    const q = await quote(ctx, ctx.tenant.orgId as string, input);
    return {
      currency: q.currency,
      unitPriceCents: q.unitPriceCents,
      discountCents: q.unitPriceCents - q.firstChargeCents,
      firstChargeCents: q.firstChargeCents,
      discountCycles: q.promo ? q.promo.durationCycles : null,
      trialDays: q.trialDays,
      firstChargeAt: iso(q.firstChargeAt),
    };
  },
});

async function billingEmail(ctx: ActionContext): Promise<string | null> {
  const [u] = await ctx.tx.select().from(users).where(eq(users.id, requireActor(ctx).userId));
  return u ? ctx.services.crypto.decrypt(u.emailCiphertext, emailAad(u.id)) : null;
}

export const checkout = defineAction({
  ...org,
  id: 'billing.checkout.create',
  method: 'POST',
  path: '/org/billing/checkout',
  summary: S('Assinar um plano e pagar pelo provedor do país', 'Subscribe to a plan and pay through the country’s provider', 'Suscribirse a un plan y pagar por el proveedor del país'),
  permission: 'billing.checkout.create',
  audit: 'mutation',
  ai: 'never',
  input: z.object({ ...zCheckoutInput, referralCode: z.string().trim().max(80).optional(), provider: z.enum(['stripe', 'asaas', 'pagarme', 'mercadopago']).optional() }),
  output: z.object({ subscription: zBillingSubscription, checkoutUrl: z.string().nullable() }),
  handler: async (ctx, input) => {
    const orgId = ctx.tenant.orgId as string;
    const o = await orgOf(ctx.tx, orgId);
    const settings = await loadCountrySettings(ctx.tx, o.countryCode);
    if (!settings.saleEnabled) throw new AppError('country_not_for_sale', { details: { country: o.countryCode } });
    const live = await currentSub(ctx.tx, orgId, true);
    if (live && live.status !== 'incomplete') throw new AppError('conflict', { details: { reason: 'organization_has_live_subscription', subscriptionId: live.id } });
    if (live) {
      // A previous checkout that was never completed is replaced.
      await ctx.tx.update(subscriptions).set({ status: 'canceled', canceledAt: ctx.services.now(), endedAt: ctx.services.now(), cancelReason: 'replaced by a new checkout', checkoutUrl: null }).where(eq(subscriptions.id, live.id));
    }
    const router = paymentsRouter(ctx.services);
    const available = settings.subscriptionProviders.filter((p) => {
      const g = router.gateway(p);
      return Boolean(g?.configured() && typeof g.createSubscription === 'function');
    });
    const provider = input.provider ?? available[0];
    if (!provider || !available.includes(provider)) throw new AppError('provider_unavailable', { details: { country: o.countryCode } });
    const gateway = gatewayOf(ctx.services, provider);
    const q = await quote(ctx, orgId, input);
    const taxId = o.taxIdCiphertext ? await ctx.services.crypto.decrypt(o.taxIdCiphertext, aadFor('organizations', 'cnpj', o.id)) : null;
    // Brazilian providers need the CNPJ/CPF on the customer: point to the exact field to fill (law 13).
    if (provider === 'asaas' && !taxId) throw new AppError('validation_failed', { details: { fields: { 'organization.taxId': 'validation.required' }, href: '/conta/organizacao#taxId' } });
    const now = ctx.services.now();
    const id = newId();
    const trial = q.trialDays > 0;
    const values: typeof subscriptions.$inferInsert = {
      id,
      organizationId: orgId,
      planId: q.plan.id,
      status: provider === 'stripe' ? 'incomplete' : trial ? 'trialing' : 'active',
      billingCycle: input.billingCycle,
      currency: q.currency,
      unitPriceCents: q.unitPriceCents,
      promoCodeId: q.promo?.id ?? null,
      discountKind: q.promo?.discountKind ?? null,
      discountPercentBp: q.promo?.percentBp ?? null,
      discountAmountCents: q.promo?.amountOffCents ?? null,
      discountCyclesRemaining: q.promo ? q.promo.durationCycles : null,
      trialEndsAt: trial ? q.firstChargeAt : null,
      startedAt: now,
      currentPeriodStart: now,
      currentPeriodEnd: trial ? q.firstChargeAt : addCycle(now, input.billingCycle),
      provider,
      countryCode: o.countryCode,
      referralCode: input.referralCode ?? null,
    };
    await ctx.tx.insert(subscriptions).values(values);
    const email = await billingEmail(ctx);
    const r = await gateway.createSubscription!({
      account: { kind: 'platform' },
      countryCode: o.countryCode,
      customer: { name: o.legalName ?? o.name, email, taxId, taxIdType: o.taxIdType, countryCode: o.countryCode },
      amountCents: q.firstChargeCents,
      currency: q.currency,
      interval: input.billingCycle === 'annual' ? 'year' : 'month',
      description: q.plan.name,
      reference: id,
      idempotencyKey: `subscription:${id}`,
      methods: settings.paymentMethods.filter((m) => m !== 'debit'),
      firstChargeAt: trial ? q.firstChargeAt : now,
      urls: { successUrl: `${ctx.services.config.appUrl}/assinatura?checkout=concluido`, cancelUrl: `${ctx.services.config.appUrl}/assinatura?checkout=cancelado`, notificationUrl: router.notificationUrl(provider) },
    });
    await ctx.tx
      .update(subscriptions)
      .set({ providerRef: r.providerSubscriptionRef, providerCustomerRef: r.providerCustomerRef, providerCheckoutRef: r.providerCheckoutRef ?? null, checkoutUrl: r.checkoutUrl })
      .where(eq(subscriptions.id, id));
    if (q.promo) {
      const taken = await ctx.tx
        .update(promoCodes)
        .set({ redemptionsCount: sql`${promoCodes.redemptionsCount} + 1` })
        .where(and(eq(promoCodes.id, q.promo.id), sql`(${promoCodes.maxRedemptions} is null or ${promoCodes.redemptionsCount} < ${promoCodes.maxRedemptions})`))
        .returning({ id: promoCodes.id });
      if (!taken.length) throw new AppError('promo_invalid', { details: { reason: 'exhausted' } });
      await ctx.tx.insert(redemptions).values({
        id: newId(),
        promoCodeId: q.promo.id,
        promoLinkId: q.linkId,
        organizationId: orgId,
        subscriptionId: id,
        planId: q.plan.id,
        redeemedBy: requireActor(ctx).userId,
        redeemedAt: now,
        discountKind: q.promo.discountKind,
        percentBp: q.promo.percentBp,
        amountOffCents: q.promo.amountOffCents,
        durationCycles: q.promo.durationCycles,
      });
      if (q.linkId) await ctx.tx.update(promoLinks).set({ conversionsCount: sql`${promoLinks.conversionsCount} + 1` }).where(eq(promoLinks.id, q.linkId));
    }
    await billingHooks.subscriptionStarted(ctx.tx, ctx.services, {
      organizationId: orgId,
      subscriptionId: id,
      planId: q.plan.id,
      trial,
      referralCode: input.referralCode ?? null,
      promoCode: q.promo?.code ?? null,
      userId: requireActor(ctx).userId,
      at: now,
    });
    const [row] = await ctx.tx.select().from(subscriptions).where(eq(subscriptions.id, id));
    const out = await subOut(ctx.tx, row!);
    await ctx.audit({ action: 'billing.checkout.create', targetType: 'subscription', targetId: id, after: out });
    return { subscription: out, checkoutUrl: r.checkoutUrl };
  },
});

export const getBillingSubscription = defineAction({
  ...org,
  id: 'billing.subscription.status',
  method: 'GET',
  path: '/org/billing/subscription',
  summary: S('Assinatura, próxima cobrança e faturas em aberto', 'Subscription, next charge and open invoices', 'Suscripción, próximo cobro y facturas pendientes'),
  permission: 'billing.subscription.read',
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: z.object({ subscription: zBillingSubscription.nullable(), openInvoices: z.array(zInvoice), countryCode: z.string(), saleEnabled: z.boolean(), dunning: z.object({ graceDays: z.number().int(), cancelAfterDays: z.number().int() }) }),
  handler: async (ctx) => {
    const orgId = ctx.tenant.orgId as string;
    const o = await orgOf(ctx.tx, orgId);
    const s = await currentSub(ctx.tx, orgId);
    const open = s ? await ctx.tx.select().from(invoices).where(and(eq(invoices.subscriptionId, s.id), eq(invoices.status, 'open'), isNull(invoices.deletedAt))).orderBy(desc(invoices.dueAt)) : [];
    const policy = await dunningPolicyFor(ctx.tx, o.countryCode);
    return {
      subscription: s ? await subOut(ctx.tx, s) : null,
      openInvoices: open.map(invoiceOut),
      countryCode: o.countryCode,
      saleEnabled: (await loadCountrySettings(ctx.tx, o.countryCode)).saleEnabled,
      dunning: { graceDays: policy.graceDays, cancelAfterDays: policy.cancelAfterDays },
    };
  },
});

export const changePlan = defineAction({
  ...org,
  id: 'billing.subscription.change_plan',
  method: 'POST',
  path: '/org/billing/subscription/change-plan',
  summary: S('Trocar de plano (vale a partir do próximo ciclo)', 'Change plan (from the next cycle)', 'Cambiar de plan (desde el próximo ciclo)'),
  permission: 'billing.subscription.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ planId: zId(), billingCycle: zCycle.optional() }),
  output: zBillingSubscription,
  handler: async (ctx, input) => {
    const orgId = ctx.tenant.orgId as string;
    const s = await currentSub(ctx.tx, orgId, true);
    if (!s || s.status === 'incomplete') throw new AppError('invalid_state', { details: { reason: 'no_live_subscription' } });
    const cycle = input.billingCycle ?? s.billingCycle;
    const q = await quote(ctx, orgId, { planId: input.planId, billingCycle: cycle });
    if (q.currency !== s.currency) throw new AppError('currency_mismatch');
    // A downgrade cannot leave the clinic above the new plan's limits.
    const limits = await ctx.tx.execute<{ key: string; limit_value: number | null; enabled: boolean }>(sql`
      select entitlement_key as key, limit_value, enabled from plan_entitlements where plan_id = ${q.plan.id} and deleted_at is null
        and entitlement_key in ('limit.units', 'limit.seats')`);
    const usage = await ctx.tx.execute<{ units: number; seats: number }>(sql`
      select (select count(*)::int from clinics where organization_id = ${orgId} and deleted_at is null) as units,
             (select count(*)::int from memberships where organization_id = ${orgId} and deleted_at is null and status = 'active') as seats`);
    const u = usage.rows[0]!;
    for (const l of limits.rows) {
      const max = l.enabled ? (l.limit_value === null ? null : Number(l.limit_value)) : 0;
      const used = l.key === 'limit.units' ? Number(u.units) : Number(u.seats);
      if (max !== null && used > max) throw new AppError('conflict', { details: { reason: 'limits_exceeded', entitlement: l.key, used, limit: max } });
    }
    const before = await subOut(ctx.tx, s);
    await ctx.tx.update(subscriptions).set({ planId: q.plan.id, billingCycle: cycle, unitPriceCents: q.unitPriceCents }).where(eq(subscriptions.id, s.id));
    const [after] = await ctx.tx.select().from(subscriptions).where(eq(subscriptions.id, s.id));
    if (s.provider && s.providerRef && isProviderId(s.provider)) {
      await gatewayOf(ctx.services, s.provider).updateSubscriptionAmount?.({ kind: 'platform' }, s.providerRef, chargedAmount(after!), after!.currency, cycle === 'annual' ? 'year' : 'month');
    }
    const out = await subOut(ctx.tx, after!);
    await ctx.audit({ action: 'billing.subscription.change_plan', targetType: 'subscription', targetId: s.id, before, after: out });
    return out;
  },
});

export const cancelOwnSubscription = defineAction({
  ...org,
  id: 'billing.subscription.cancel',
  method: 'POST',
  path: '/org/billing/subscription/cancel',
  summary: S('Cancelar a assinatura no fim do período pago', 'Cancel the subscription at the end of the paid period', 'Cancelar la suscripción al final del período pagado'),
  permission: 'billing.subscription.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ reason: zReason() }),
  output: zBillingSubscription,
  handler: async (ctx, input) => {
    const s = await currentSub(ctx.tx, ctx.tenant.orgId as string, true);
    if (!s || s.status === 'incomplete') throw new AppError('invalid_state', { details: { reason: 'no_live_subscription' } });
    if (s.cancelAtPeriodEnd) return subOut(ctx.tx, s);
    if (s.provider && s.providerRef && isProviderId(s.provider)) {
      const g = gatewayOf(ctx.services, s.provider);
      // Stripe stops renewing at the period end; providers without that option stop generating charges now.
      if (g.setCancelAtPeriodEnd) await g.setCancelAtPeriodEnd({ kind: 'platform' }, s.providerRef, true);
      else await g.cancelSubscription?.({ kind: 'platform' }, s.providerRef);
    }
    const [row] = await ctx.tx.update(subscriptions).set({ cancelAtPeriodEnd: true, cancelReason: input.reason }).where(eq(subscriptions.id, s.id)).returning();
    const out = await subOut(ctx.tx, row!);
    await ctx.audit({ action: 'billing.subscription.cancel', targetType: 'subscription', targetId: s.id, reason: input.reason, after: out });
    return out;
  },
});

export const resumeOwnSubscription = defineAction({
  ...org,
  id: 'billing.subscription.resume',
  method: 'POST',
  path: '/org/billing/subscription/resume',
  summary: S('Desfazer o cancelamento agendado', 'Undo the scheduled cancellation', 'Deshacer la cancelación programada'),
  permission: 'billing.subscription.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({}),
  output: zBillingSubscription,
  handler: async (ctx) => {
    const orgId = ctx.tenant.orgId as string;
    const s = await currentSub(ctx.tx, orgId, true);
    if (!s?.cancelAtPeriodEnd) throw new AppError('invalid_state', { details: { reason: 'not_scheduled' } });
    const patch: Partial<typeof subscriptions.$inferInsert> = { cancelAtPeriodEnd: false, cancelReason: null };
    if (s.provider && s.providerRef && isProviderId(s.provider)) {
      const g = gatewayOf(ctx.services, s.provider);
      if (g.setCancelAtPeriodEnd) await g.setCancelAtPeriodEnd({ kind: 'platform' }, s.providerRef, false);
      else if (g.createSubscription) {
        // The provider's subscription was ended at cancellation: a new one starts at the period end.
        const o = await orgOf(ctx.tx, orgId);
        const taxId = o.taxIdCiphertext ? await ctx.services.crypto.decrypt(o.taxIdCiphertext, aadFor('organizations', 'cnpj', o.id)) : null;
        const r = await g.createSubscription({
          account: { kind: 'platform' },
          countryCode: o.countryCode,
          customer: { name: o.legalName ?? o.name, email: await billingEmail(ctx), taxId, taxIdType: o.taxIdType, countryCode: o.countryCode, customerRef: s.providerCustomerRef },
          amountCents: chargedAmount(s),
          currency: s.currency,
          interval: s.billingCycle === 'annual' ? 'year' : 'month',
          description: 'Assinatura',
          reference: s.id,
          idempotencyKey: `subscription:${s.id}:resume:${s.currentPeriodEnd.getTime()}`,
          methods: ['pix', 'boleto', 'card'],
          firstChargeAt: s.currentPeriodEnd,
          urls: { successUrl: `${ctx.services.config.appUrl}/assinatura`, cancelUrl: `${ctx.services.config.appUrl}/assinatura`, notificationUrl: paymentsRouter(ctx.services).notificationUrl(s.provider) },
        });
        patch.providerRef = r.providerSubscriptionRef;
      }
    }
    const [row] = await ctx.tx.update(subscriptions).set(patch).where(eq(subscriptions.id, s.id)).returning();
    return subOut(ctx.tx, row!);
  },
});

export const paymentMethodPortal = defineAction({
  ...org,
  id: 'billing.subscription.payment_method',
  method: 'POST',
  path: '/org/billing/subscription/payment-method',
  summary: S('Abrir a página segura do provedor para trocar o cartão', 'Open the provider’s secure page to change the card', 'Abrir la página segura del proveedor para cambiar la tarjeta'),
  permission: 'billing.subscription.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({}),
  output: z.object({ url: z.string() }),
  handler: async (ctx) => {
    const s = await currentSub(ctx.tx, ctx.tenant.orgId as string);
    if (!s?.provider || !s.providerCustomerRef || !isProviderId(s.provider)) throw new AppError('invalid_state', { details: { reason: 'no_payment_method' } });
    const g = gatewayOf(ctx.services, s.provider);
    if (!g.billingPortal) throw new AppError('unsupported');
    return g.billingPortal(s.providerCustomerRef, `${ctx.services.config.appUrl}/assinatura`);
  },
});

export const listOwnInvoices = defineAction({
  ...org,
  id: 'billing.invoice.list',
  method: 'GET',
  path: '/org/billing/invoices',
  summary: S('Faturas e recibos da assinatura', 'Subscription invoices and receipts', 'Facturas y recibos de la suscripción'),
  permission: 'billing.invoice.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ ...zPageInput }),
  output: pageOutput(zInvoice),
  handler: async (ctx, input) => {
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const rows = await ctx.tx
      .select()
      .from(invoices)
      .where(and(eq(invoices.organizationId, ctx.tenant.orgId as string), isNull(invoices.deletedAt), cursor ? sql`(${invoices.createdAt}, ${invoices.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined))
      .orderBy(desc(invoices.createdAt), desc(invoices.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return { items: page.map(invoiceOut), nextCursor: rows.length > limit && last ? encodeCursor([iso(last.createdAt), last.id]) : null };
  },
});

const zInvoiceDetail = zInvoice.extend({
  lines: z.array(z.object({ description: z.string(), quantity: z.number().int(), unitAmountCents: z.number().int(), amountCents: z.number().int() })),
  customer: z.object({ name: z.string(), taxId: z.string().nullable(), taxIdType: z.string().nullable(), addressLines: z.array(z.string()), country: z.string() }),
  planName: z.string(),
  dunning: z.array(z.object({ kind: z.string(), result: z.string(), occurredAt: zIso() })),
});

async function invoiceDetail(ctx: ActionContext, inv: typeof invoices.$inferSelect): Promise<z.input<typeof zInvoiceDetail>> {
  const taxId = inv.customerTaxIdCiphertext ? await ctx.services.crypto.decrypt(inv.customerTaxIdCiphertext, aadFor('invoices', 'customer_tax_id', inv.id)) : null;
  const [p] = await ctx.tx.select({ name: plans.name }).from(plans).where(eq(plans.id, inv.planId));
  const actions = await ctx.tx.select().from(dunningActions).where(eq(dunningActions.invoiceId, inv.id)).orderBy(desc(dunningActions.occurredAt)).limit(50);
  return {
    ...invoiceOut(inv),
    lines: inv.lines,
    customer: { name: inv.customerName, taxId: taxId && inv.customerTaxIdType ? formatTaxId(inv.customerTaxIdType, taxId) : null, taxIdType: inv.customerTaxIdType, addressLines: inv.customerAddressLines, country: inv.customerCountry },
    planName: p?.name ?? '',
    dunning: actions.map((a) => ({ kind: a.kind, result: a.result, occurredAt: iso(a.occurredAt) })),
  };
}

export const getOwnInvoice = defineAction({
  ...org,
  id: 'billing.invoice.get',
  method: 'GET',
  path: '/org/billing/invoices/{invoiceId}',
  summary: S('Uma fatura com o recibo', 'An invoice with its receipt', 'Una factura con su recibo'),
  permission: 'billing.invoice.read',
  audit: 'read',
  ai: 'read',
  input: z.object({ invoiceId: zId() }),
  output: zInvoiceDetail,
  handler: async (ctx, input) => {
    const [inv] = await ctx.tx.select().from(invoices).where(and(eq(invoices.id, input.invoiceId), eq(invoices.organizationId, ctx.tenant.orgId as string), isNull(invoices.deletedAt)));
    if (!inv) throw new AppError('not_found', { details: { resource: 'invoice' } });
    return invoiceDetail(ctx, inv);
  },
});

export const payOwnInvoice = defineAction({
  ...org,
  id: 'billing.invoice.pay',
  method: 'POST',
  path: '/org/billing/invoices/{invoiceId}/pay',
  summary: S('Pagar agora uma fatura em aberto', 'Pay an open invoice now', 'Pagar ahora una factura pendiente'),
  permission: 'billing.checkout.create',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ invoiceId: zId() }),
  output: z.object({ status: z.enum(['paid', 'open']), url: z.string().nullable() }),
  handler: async (ctx, input) => {
    const [inv] = await ctx.tx.select().from(invoices).where(and(eq(invoices.id, input.invoiceId), eq(invoices.organizationId, ctx.tenant.orgId as string))).for('update');
    if (!inv) throw new AppError('not_found', { details: { resource: 'invoice' } });
    if (inv.status !== 'open') throw new AppError('invalid_state', { details: { status: inv.status } });
    if (inv.provider === 'stripe' && inv.providerInvoiceRef) {
      const stripe = gatewayOf(ctx.services, 'stripe');
      const r = stripe.retryInvoice ? await stripe.retryInvoice({ kind: 'platform' }, inv.providerInvoiceRef) : { status: 'open' as const };
      if (r.status === 'paid') {
        await markInvoicePaid(ctx.tx, ctx.services, inv, ctx.services.now(), inv.totalCents);
        return { status: 'paid' as const, url: null };
      }
    }
    return { status: 'open' as const, url: inv.hostedUrl };
  },
});

// ── The Founder: invoices across clinics and the dunning rules ───────────────────────
const platform = { auth: 'session' as const, tenant: 'none' as const, tags: ['founder', 'billing'] };

export const founderListInvoices = defineAction({
  ...platform,
  id: 'platform.invoice.list',
  method: 'GET',
  path: '/founder/invoices',
  summary: S('Faturas de todas as clínicas', 'Every clinic’s invoices', 'Facturas de todas las clínicas'),
  permission: 'platform.invoice.read',
  audit: 'none',
  ai: 'read',
  input: z.object({ ...zPageInput, status: zInvoice.shape.status.optional(), organizationId: zId().optional(), overdue: z.coerce.boolean().optional() }),
  output: pageOutput(zInvoice.extend({ organizationId: zId(), organizationName: z.string(), countryCode: z.string() })),
  handler: async (ctx, input) => {
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const rows = await ctx.tx
      .select({ i: invoices, name: organizations.name, country: organizations.countryCode })
      .from(invoices)
      .innerJoin(organizations, eq(organizations.id, invoices.organizationId))
      .where(
        and(
          isNull(invoices.deletedAt),
          input.status ? eq(invoices.status, input.status) : undefined,
          input.organizationId ? eq(invoices.organizationId, input.organizationId) : undefined,
          input.overdue ? sql`${invoices.status} = 'open' and ${invoices.dueAt} < now()` : undefined,
          cursor ? sql`(${invoices.createdAt}, ${invoices.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(invoices.createdAt), desc(invoices.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return { items: page.map(({ i, name, country }) => ({ ...invoiceOut(i), organizationId: i.organizationId, organizationName: name, countryCode: country })), nextCursor: rows.length > limit && last ? encodeCursor([iso(last.i.createdAt), last.i.id]) : null };
  },
});

async function founderInvoice(ctx: ActionContext, id: string) {
  const [inv] = await ctx.tx.select().from(invoices).where(and(eq(invoices.id, id), isNull(invoices.deletedAt))).for('update');
  if (!inv) throw new AppError('not_found', { details: { resource: 'invoice' } });
  return inv;
}

export const founderGetInvoice = defineAction({
  ...platform,
  id: 'platform.invoice.get',
  method: 'GET',
  path: '/founder/invoices/{invoiceId}',
  summary: S('Uma fatura de uma clínica', 'A clinic’s invoice', 'Una factura de una clínica'),
  permission: 'platform.invoice.read',
  audit: 'read',
  ai: 'read',
  input: z.object({ invoiceId: zId() }),
  output: zInvoiceDetail,
  handler: async (ctx, input) => invoiceDetail(ctx, await founderInvoice(ctx, input.invoiceId)),
});

export const founderVoidInvoice = defineAction({
  ...platform,
  id: 'platform.invoice.void',
  method: 'POST',
  path: '/founder/invoices/{invoiceId}/void',
  summary: S('Anular uma fatura em aberto', 'Void an open invoice', 'Anular una factura pendiente'),
  permission: 'platform.invoice.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ invoiceId: zId(), reason: zReason() }),
  output: zInvoice,
  handler: async (ctx, input) => {
    const inv = await founderInvoice(ctx, input.invoiceId);
    if (inv.status !== 'open') throw new AppError('invalid_state', { details: { status: inv.status } });
    const [row] = await ctx.tx.update(invoices).set({ status: 'void', voidedAt: ctx.services.now(), voidReason: input.reason, nextAttemptAt: null }).where(eq(invoices.id, inv.id)).returning();
    await ctx.audit({ action: 'platform.invoice.void', organizationId: inv.organizationId, targetType: 'invoice', targetId: inv.id, reason: input.reason, before: { status: inv.status }, after: { status: 'void' } });
    return invoiceOut(row!);
  },
});

export const founderMarkInvoicePaid = defineAction({
  ...platform,
  id: 'platform.invoice.mark_paid',
  method: 'POST',
  path: '/founder/invoices/{invoiceId}/mark-paid',
  summary: S('Dar baixa manual em uma fatura paga fora do provedor', 'Settle an invoice paid outside the provider', 'Saldar manualmente una factura pagada fuera del proveedor'),
  permission: 'platform.invoice.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ invoiceId: zId(), reason: zReason() }),
  output: zInvoice,
  handler: async (ctx, input) => {
    const inv = await founderInvoice(ctx, input.invoiceId);
    if (inv.status !== 'open') throw new AppError('invalid_state', { details: { status: inv.status } });
    await markInvoicePaid(ctx.tx, ctx.services, inv, ctx.services.now(), inv.totalCents);
    const [row] = await ctx.tx.select().from(invoices).where(eq(invoices.id, inv.id));
    await ctx.audit({ action: 'platform.invoice.mark_paid', organizationId: inv.organizationId, targetType: 'invoice', targetId: inv.id, reason: input.reason, before: { status: 'open' }, after: { status: 'paid' } });
    return invoiceOut(row!);
  },
});

export const founderCancelForNonPayment = defineAction({
  ...platform,
  id: 'platform.subscription.end_now',
  method: 'POST',
  path: '/founder/subscriptions/{subscriptionId}/end-now',
  summary: S('Encerrar agora uma assinatura (também no provedor)', 'End a subscription now (at the provider too)', 'Terminar ahora una suscripción (también en el proveedor)'),
  permission: 'platform.subscription.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ subscriptionId: zId(), reason: zReason() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const [s] = await ctx.tx.select().from(subscriptions).where(eq(subscriptions.id, input.subscriptionId)).for('update');
    if (!s || s.status === 'canceled') throw new AppError('invalid_state');
    await cancelSubscriptionNow(ctx.tx, ctx.services, s, input.reason, 'canceled');
    await ctx.audit({ action: 'platform.subscription.end_now', organizationId: s.organizationId, targetType: 'subscription', targetId: s.id, reason: input.reason, before: { status: s.status, endedAt: s.endedAt }, after: { status: 'canceled', endedAt: ctx.services.now() } });
    return OK;
  },
});

const zPolicy = z.object({
  countryCode: z.string().nullable(),
  retryDays: z.array(z.number().int()),
  reminderDaysBefore: z.array(z.number().int()),
  graceDays: z.number().int(),
  cancelAfterDays: z.number().int(),
  reactivateOnPayment: z.boolean(),
  incompleteExpiryHours: z.number().int(),
  updatedAt: zIso().nullable(),
});

export const founderDunning = defineAction({
  ...platform,
  id: 'platform.dunning.list',
  method: 'GET',
  path: '/founder/billing/dunning',
  summary: S('Regras de cobrança, carência, suspensão e reativação', 'Dunning, grace, suspension and reactivation rules', 'Reglas de cobro, gracia, suspensión y reactivación'),
  permission: 'platform.invoice.read',
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: z.object({ default: zPolicy, countries: z.array(zPolicy), builtIn: zPolicy, pastDue: z.number().int(), suspended: z.number().int(), openOverdue: z.array(z.object({ currency: z.string(), totalCents: z.number().int(), invoices: z.number().int() })) }),
  handler: async (ctx) => {
    const rows = await ctx.tx.select().from(dunningPolicies).where(isNull(dunningPolicies.deletedAt));
    const out = (r: typeof dunningPolicies.$inferSelect) => ({ countryCode: r.countryCode, retryDays: r.retryDays, reminderDaysBefore: r.reminderDaysBefore, graceDays: r.graceDays, cancelAfterDays: r.cancelAfterDays, reactivateOnPayment: r.reactivateOnPayment, incompleteExpiryHours: r.incompleteExpiryHours, updatedAt: iso(r.updatedAt) });
    const builtIn = { countryCode: null, ...BUILT_IN_DUNNING, retryDays: [...BUILT_IN_DUNNING.retryDays], reminderDaysBefore: [...BUILT_IN_DUNNING.reminderDaysBefore], updatedAt: null };
    const def = rows.find((r) => r.countryCode === null);
    const counts = await ctx.tx.execute<{ past_due: number; suspended: number }>(sql`
      select count(*) filter (where status = 'past_due')::int as past_due, count(*) filter (where status = 'suspended')::int as suspended
      from subscriptions where deleted_at is null`);
    const overdue = await ctx.tx.execute<{ currency: string; total: number; n: number }>(sql`
      select currency, sum(total_cents)::bigint as total, count(*)::int as n from invoices
      where status = 'open' and due_at < now() and deleted_at is null group by currency order by currency`);
    return {
      default: def ? out(def) : builtIn,
      countries: rows.filter((r) => r.countryCode !== null).map(out),
      builtIn,
      pastDue: Number(counts.rows[0]?.past_due ?? 0),
      suspended: Number(counts.rows[0]?.suspended ?? 0),
      openOverdue: overdue.rows.map((r) => ({ currency: r.currency, totalCents: Number(r.total), invoices: Number(r.n) })),
    };
  },
});

export const founderSetDunning = defineAction({
  ...platform,
  id: 'platform.dunning.set',
  method: 'PUT',
  path: '/founder/billing/dunning',
  summary: S('Definir as regras de cobrança (padrão ou de um país)', 'Set the dunning rules (default or for a country)', 'Definir las reglas de cobro (por defecto o de un país)'),
  permission: 'platform.dunning.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    countryCode: z.string().regex(/^[A-Z]{2}$/).nullable(),
    retryDays: z.array(z.number().int().min(0).max(60)).max(10),
    reminderDaysBefore: z.array(z.number().int().min(0).max(30)).max(5),
    graceDays: z.number().int().min(0).max(60),
    cancelAfterDays: z.number().int().min(1).max(365),
    reactivateOnPayment: z.boolean(),
    incompleteExpiryHours: z.number().int().min(1).max(720).default(24),
  }),
  output: zPolicy,
  handler: async (ctx, input) => {
    const [existing] = await ctx.tx
      .select()
      .from(dunningPolicies)
      .where(and(isNull(dunningPolicies.deletedAt), input.countryCode ? eq(dunningPolicies.countryCode, input.countryCode) : isNull(dunningPolicies.countryCode)));
    const values = {
      retryDays: [...new Set(input.retryDays)].sort((a, b) => a - b),
      reminderDaysBefore: [...new Set(input.reminderDaysBefore)].sort((a, b) => b - a),
      graceDays: input.graceDays,
      cancelAfterDays: input.cancelAfterDays,
      reactivateOnPayment: input.reactivateOnPayment,
      incompleteExpiryHours: input.incompleteExpiryHours,
    };
    const [row] = existing
      ? await ctx.tx.update(dunningPolicies).set(values).where(eq(dunningPolicies.id, existing.id)).returning()
      : await ctx.tx.insert(dunningPolicies).values({ id: newId(), countryCode: input.countryCode, ...values }).returning();
    await ctx.audit({ action: 'platform.dunning.set', targetType: 'dunning_policy', targetId: input.countryCode ?? 'default', before: existing ?? null, after: values });
    return { countryCode: row!.countryCode, ...values, updatedAt: iso(row!.updatedAt) };
  },
});

export const founderRemoveDunning = defineAction({
  ...platform,
  id: 'platform.dunning.remove',
  method: 'POST',
  path: '/founder/billing/dunning/{countryCode}/remove',
  summary: S('Voltar um país às regras padrão de cobrança', 'Return a country to the default dunning rules', 'Volver un país a las reglas de cobro por defecto'),
  permission: 'platform.dunning.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ countryCode: z.string().regex(/^[A-Z]{2}$/), reason: zReason() }),
  output: okOutput,
  handler: async (ctx, input) => {
    // Soft-deleted with the Founder's reason; the country's clinics follow the default rules from now on.
    const [existing] = await ctx.tx
      .select()
      .from(dunningPolicies)
      .where(and(eq(dunningPolicies.countryCode, input.countryCode), isNull(dunningPolicies.deletedAt)))
      .for('update');
    if (!existing) throw new AppError('not_found');
    await ctx.tx
      .update(dunningPolicies)
      .set({ deletedAt: ctx.services.now(), deletedBy: ctx.actor?.userId ?? null, deletionReason: input.reason })
      .where(eq(dunningPolicies.id, existing.id));
    const before = { retryDays: existing.retryDays, reminderDaysBefore: existing.reminderDaysBefore, graceDays: existing.graceDays, cancelAfterDays: existing.cancelAfterDays, reactivateOnPayment: existing.reactivateOnPayment, incompleteExpiryHours: existing.incompleteExpiryHours };
    await ctx.audit({ action: 'platform.dunning.remove', targetType: 'dunning_policy', targetId: input.countryCode, before, after: null, reason: input.reason });
    return OK;
  },
});

export const billingChargingActions = [
  listOffers,
  previewCheckout,
  checkout,
  getBillingSubscription,
  changePlan,
  cancelOwnSubscription,
  resumeOwnSubscription,
  paymentMethodPortal,
  listOwnInvoices,
  getOwnInvoice,
  payOwnInvoice,
  founderListInvoices,
  founderGetInvoice,
  founderVoidInvoice,
  founderMarkInvoicePaid,
  founderCancelForNonPayment,
  founderDunning,
  founderSetDunning,
  founderRemoveDunning,
];

