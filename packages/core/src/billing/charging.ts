import { and, asc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import {
  dunningActions,
  dunningPolicies,
  grants,
  invoiceNumberSequences,
  invoices,
  memberships,
  newId,
  organizations,
  plans,
  subscriptions,
  withContext,
  type InvoiceLine,
  type Tx,
} from '@af/db';
import type { Services } from '../actions/types';
import { aadFor } from '../crypto/fields';
import { applyDiscount } from '../money/index';
import { decodeTaxId, formatAddressLines, addressOf } from '../countries/index';
import { notifyNetwork } from '../network/notify';
import { L } from '../i18n/index';
import { gatewayOf, onSubscriptionEvent } from '../payments/service';
import type { NormalizedEvent } from '../payments/types';
import { isProviderId, type ProviderId } from '../payments/catalog';
import { billingHooks } from './hooks';

type SubRow = typeof subscriptions.$inferSelect;
type InvoiceRow = typeof invoices.$inferSelect;

export interface DunningPolicy {
  readonly retryDays: readonly number[];
  readonly reminderDaysBefore: readonly number[];
  readonly graceDays: number;
  readonly cancelAfterDays: number;
  readonly reactivateOnPayment: boolean;
  readonly incompleteExpiryHours: number;
  readonly source: 'country' | 'default' | 'built_in';
}

export const BUILT_IN_DUNNING: DunningPolicy = {
  retryDays: [1, 3, 5, 7],
  reminderDaysBefore: [3, 0],
  graceDays: 7,
  cancelAfterDays: 45,
  reactivateOnPayment: true,
  incompleteExpiryHours: 24,
  source: 'built_in',
};

/** The Founder's dunning rules for a country (country rule, then the default rule, then built-in values). */
export async function dunningPolicyFor(tx: Tx, countryCode: string | null): Promise<DunningPolicy> {
  const rows = await tx
    .select()
    .from(dunningPolicies)
    .where(and(isNull(dunningPolicies.deletedAt), countryCode ? sql`(${dunningPolicies.countryCode} = ${countryCode} or ${dunningPolicies.countryCode} is null)` : isNull(dunningPolicies.countryCode)));
  const row = rows.find((r) => r.countryCode === countryCode) ?? rows.find((r) => r.countryCode === null);
  if (!row) return BUILT_IN_DUNNING;
  return {
    retryDays: [...row.retryDays].sort((a, b) => a - b),
    reminderDaysBefore: [...row.reminderDaysBefore].sort((a, b) => b - a),
    graceDays: row.graceDays,
    cancelAfterDays: row.cancelAfterDays,
    reactivateOnPayment: row.reactivateOnPayment,
    incompleteExpiryHours: row.incompleteExpiryHours,
    source: row.countryCode ? 'country' : 'default',
  };
}

/** Gap-free sequential invoice number for the year ("2026-000123"). */
export async function nextInvoiceNumber(tx: Tx, now: Date): Promise<string> {
  const year = now.getUTCFullYear();
  const r = await tx
    .insert(invoiceNumberSequences)
    .values({ year, lastNumber: 1 })
    .onConflictDoUpdate({ target: invoiceNumberSequences.year, set: { lastNumber: sql`${invoiceNumberSequences.lastNumber} + 1` } })
    .returning({ n: invoiceNumberSequences.lastNumber });
  return `${year}-${String(r[0]!.n).padStart(6, '0')}`;
}

export function addCycle(start: Date, cycle: 'monthly' | 'annual'): Date {
  const d = new Date(start);
  if (cycle === 'monthly') d.setUTCMonth(d.getUTCMonth() + 1);
  else d.setUTCFullYear(d.getUTCFullYear() + 1);
  return d;
}

/** The price charged for the next cycle of a subscription (discount applied while it lasts). */
export function chargedAmount(s: Pick<SubRow, 'unitPriceCents' | 'discountKind' | 'discountPercentBp' | 'discountAmountCents' | 'discountCyclesRemaining'>): number {
  if (!s.discountKind || (s.discountCyclesRemaining !== null && s.discountCyclesRemaining <= 0)) return s.unitPriceCents;
  return applyDiscount(s.unitPriceCents, s.discountKind === 'percent' ? { kind: 'percent', percentBp: s.discountPercentBp ?? 0 } : { kind: 'fixed', amountOffCents: s.discountAmountCents ?? 0 });
}

/** Users of an organization holding a permission (who gets billing notifications). */
export async function orgUsersWith(tx: Tx, organizationId: string, permission: string): Promise<string[]> {
  const r = await tx
    .selectDistinct({ userId: grants.userId })
    .from(grants)
    .innerJoin(memberships, and(eq(memberships.userId, grants.userId), eq(memberships.organizationId, organizationId), isNull(memberships.deletedAt), eq(memberships.status, 'active')))
    .where(and(eq(grants.permissionKey, permission), isNull(grants.deletedAt), sql`(${grants.organizationId} = ${organizationId})`, sql`(${grants.expiresAt} is null or ${grants.expiresAt} > now())`));
  return r.map((x) => x.userId);
}

async function notifyBilling(tx: Tx, services: Services, sub: SubRow, kind: string, title: ReturnType<typeof L>, body: ReturnType<typeof L>, link: string, dedupe: string) {
  const userIds = await orgUsersWith(tx, sub.organizationId, 'billing.subscription.read');
  await notifyNetwork(tx, services, { userIds, category: 'billing', kind, title, body, link, organizationId: sub.organizationId, dedupeKey: dedupe });
}

async function customerSnapshot(tx: Tx, services: Services, organizationId: string) {
  const [o] = await tx.select().from(organizations).where(eq(organizations.id, organizationId));
  if (!o) throw new Error('organization not found');
  const tax = await decodeTaxId(services.crypto, 'organizations', o);
  return { name: o.legalName ?? o.name, country: o.countryCode, taxIdType: tax?.type ?? null, taxId: tax?.value ?? null, addressLines: formatAddressLines(o.countryCode, addressOf(o)) };
}

/** Creates our invoice for a cycle (from a provider invoice, or a manual one). */
export async function createInvoice(
  tx: Tx,
  services: Services,
  sub: SubRow,
  input: { provider: ProviderId | 'manual'; providerInvoiceRef: string | null; totalCents: number; currency: string; dueAt: Date; hostedUrl: string | null; now: Date },
): Promise<InvoiceRow> {
  const [plan] = await tx.select().from(plans).where(eq(plans.id, sub.planId));
  const cust = await customerSnapshot(tx, services, sub.organizationId);
  // The invoice covers the current period, or the next one when it is due at (or after) the period end.
  const nextCycle = input.dueAt.getTime() >= sub.currentPeriodEnd.getTime() - 86_400_000;
  const periodStart = nextCycle ? sub.currentPeriodEnd : sub.currentPeriodStart;
  const periodEnd = nextCycle ? addCycle(sub.currentPeriodEnd, sub.billingCycle) : sub.currentPeriodEnd;
  const subtotal = Math.max(sub.unitPriceCents, input.totalCents);
  const discount = subtotal - input.totalCents;
  const lines: InvoiceLine[] = [{ description: `${plan?.name ?? 'Plano'} · ${sub.billingCycle === 'annual' ? 'anual' : 'mensal'}`, quantity: 1, unitAmountCents: subtotal, amountCents: subtotal }];
  if (discount > 0) lines.push({ description: 'Desconto promocional', quantity: 1, unitAmountCents: -discount, amountCents: -discount });
  const id = newId();
  const [seq] = (await tx.execute<{ n: number }>(sql`select count(*)::int as n from invoices where subscription_id = ${sub.id}`)).rows;
  const [row] = await tx
    .insert(invoices)
    .values({
      id,
      organizationId: sub.organizationId,
      subscriptionId: sub.id,
      planId: sub.planId,
      number: await nextInvoiceNumber(tx, input.now),
      currency: input.currency,
      subtotalCents: subtotal,
      discountCents: discount,
      totalCents: input.totalCents,
      lines,
      periodStart,
      periodEnd,
      dueAt: input.dueAt,
      provider: input.provider,
      providerInvoiceRef: input.providerInvoiceRef,
      hostedUrl: input.hostedUrl,
      customerName: cust.name,
      customerTaxIdType: cust.taxIdType,
      customerTaxIdCiphertext: cust.taxId ? services.crypto.encrypt(cust.taxId, aadFor('invoices', 'customer_tax_id', id)) : null,
      customerAddressLines: cust.addressLines,
      customerCountry: cust.country,
      sequence: Number(seq?.n ?? 0) + 1,
    })
    .returning();
  return row!;
}

/**
 * An invoice was paid: receipt number, subscription active again (reactivation), period advanced,
 * promotional cycles counted down (the provider price returns to the full price when they end),
 * and the invoice-paid hooks (commissions, conversions).
 */
export async function markInvoicePaid(tx: Tx, services: Services, inv: InvoiceRow, paidAt: Date, amountPaid: number): Promise<void> {
  if (inv.status === 'paid') return;
  await tx
    .update(invoices)
    .set({ status: 'paid', paidAt, amountPaidCents: amountPaid, receiptNumber: `R-${inv.number}`, nextAttemptAt: null, lastFailureReason: null })
    .where(eq(invoices.id, inv.id));
  const [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.id, inv.subscriptionId)).for('update');
  if (!sub) return;
  const policy = await dunningPolicyFor(tx, sub.countryCode);
  const patch: Partial<typeof subscriptions.$inferInsert> = { paidInvoices: sub.paidInvoices + 1 };
  const wasBlocked = sub.status === 'past_due' || sub.status === 'suspended' || sub.status === 'incomplete' || sub.status === 'trialing';
  if (wasBlocked && (sub.status !== 'suspended' || policy.reactivateOnPayment)) {
    patch.status = 'active';
    patch.graceUntil = null;
    patch.pastDueSince = null;
    patch.suspendedAt = null;
  }
  if (inv.periodEnd > sub.currentPeriodEnd) {
    patch.currentPeriodStart = inv.periodStart;
    patch.currentPeriodEnd = inv.periodEnd;
  }
  if (sub.discountKind && sub.discountCyclesRemaining !== null && sub.discountCyclesRemaining > 0 && inv.discountCents > 0) {
    patch.discountCyclesRemaining = sub.discountCyclesRemaining - 1;
  }
  await tx.update(subscriptions).set(patch).where(eq(subscriptions.id, sub.id));
  if (sub.status === 'suspended' && patch.status === 'active') {
    await tx.insert(dunningActions).values({ id: newId(), organizationId: sub.organizationId, subscriptionId: sub.id, invoiceId: inv.id, kind: 'reactivate', result: 'done', occurredAt: paidAt }).onConflictDoNothing();
  }
  // Promotion over: the provider charges the full price from the next cycle.
  if (patch.discountCyclesRemaining === 0 && sub.provider && sub.providerRef && isProviderId(sub.provider)) {
    const gateway = gatewayOf(services, sub.provider);
    await gateway.updateSubscriptionAmount?.({ kind: 'platform' }, sub.providerRef, sub.unitPriceCents, sub.currency, sub.billingCycle === 'annual' ? 'year' : 'month');
  }
  await billingHooks.invoicePaid(tx, services, {
    invoiceId: inv.id,
    organizationId: inv.organizationId,
    subscriptionId: inv.subscriptionId,
    planId: inv.planId,
    amountCents: amountPaid,
    currency: inv.currency,
    periodStart: inv.periodStart,
    periodEnd: inv.periodEnd,
    paidAt,
    sequence: sub.paidInvoices + 1,
  });
}

/** An invoice could not be paid: the subscription goes past due with its grace period; the clinic is told. */
export async function markInvoiceFailed(tx: Tx, services: Services, inv: InvoiceRow, reason: string | null, now: Date): Promise<void> {
  const [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.id, inv.subscriptionId)).for('update');
  if (!sub) return;
  const policy = await dunningPolicyFor(tx, sub.countryCode);
  const attempt = inv.attemptCount + 1;
  const next = policy.retryDays.find((d) => inv.dueAt.getTime() + d * 86_400_000 > now.getTime());
  await tx
    .update(invoices)
    .set({ attemptCount: attempt, lastFailureReason: reason ?? 'payment_failed', nextAttemptAt: next === undefined ? null : new Date(inv.dueAt.getTime() + next * 86_400_000) })
    .where(eq(invoices.id, inv.id));
  if (sub.status === 'active' || sub.status === 'trialing') {
    await tx
      .update(subscriptions)
      .set({ status: 'past_due', pastDueSince: now, graceUntil: new Date(Math.max(now.getTime(), inv.dueAt.getTime()) + policy.graceDays * 86_400_000) })
      .where(eq(subscriptions.id, sub.id));
  }
  await notifyBilling(
    tx,
    services,
    sub,
    'billing.payment_failed',
    L('Pagamento da assinatura não aprovado', 'Subscription payment not approved', 'Pago de la suscripción no aprobado'),
    L(`A fatura ${inv.number} não foi paga. Pague para manter o acesso.`, `Invoice ${inv.number} was not paid. Pay it to keep access.`, `La factura ${inv.number} no fue pagada. Páguela para mantener el acceso.`),
    `/assinatura/faturas/${inv.id}`,
    `payment_failed:${inv.id}:${attempt}`,
  );
}

async function subscriptionByProviderRef(tx: Tx, provider: ProviderId, ref: string): Promise<SubRow | null> {
  const [s] = await tx.select().from(subscriptions).where(and(eq(subscriptions.provider, provider), eq(subscriptions.providerRef, ref))).for('update');
  return s ?? null;
}

/** Applies the providers' subscription events (registered with the payments layer). */
export async function applySubscriptionEvent(tx: Tx, services: Services, provider: ProviderId, event: Extract<NormalizedEvent, { kind: 'subscription_invoice' | 'subscription' | 'checkout_completed' }>): Promise<'applied' | 'unknown'> {
  const now = services.now();
  if (event.kind === 'checkout_completed') {
    if (!event.reference || !/^[0-9a-f-]{36}$/i.test(event.reference)) return 'unknown';
    const [s] = await tx.select().from(subscriptions).where(and(eq(subscriptions.id, event.reference), eq(subscriptions.provider, provider))).for('update');
    if (!s) return 'unknown';
    const trial = s.trialEndsAt !== null && s.trialEndsAt > now;
    await tx
      .update(subscriptions)
      .set({
        providerRef: event.providerSubscriptionRef ?? s.providerRef,
        providerCustomerRef: event.providerCustomerRef ?? s.providerCustomerRef,
        checkoutUrl: null,
        ...(s.status === 'incomplete' ? { status: trial ? 'trialing' : 'active' } : {}),
      })
      .where(eq(subscriptions.id, s.id));
    return 'applied';
  }
  const sub = await subscriptionByProviderRef(tx, provider, event.providerSubscriptionRef);
  if (!sub) return 'unknown';
  if (event.kind === 'subscription') {
    if (event.status === 'canceled' && sub.status !== 'canceled') {
      await tx.update(subscriptions).set({ status: 'canceled', canceledAt: now, endedAt: now, cancelReason: sub.cancelReason ?? 'canceled at the provider' }).where(eq(subscriptions.id, sub.id));
      await billingHooks.subscriptionEnded(tx, services, { organizationId: sub.organizationId, subscriptionId: sub.id, reason: 'canceled', at: now });
    } else if (event.status === 'past_due' && sub.status === 'active') {
      const policy = await dunningPolicyFor(tx, sub.countryCode);
      await tx.update(subscriptions).set({ status: 'past_due', pastDueSince: now, graceUntil: new Date(now.getTime() + policy.graceDays * 86_400_000) }).where(eq(subscriptions.id, sub.id));
    }
    return 'applied';
  }
  // subscription_invoice
  let [inv] = await tx.select().from(invoices).where(and(eq(invoices.provider, provider), eq(invoices.providerInvoiceRef, event.providerInvoiceRef))).for('update');
  if (!inv) {
    if (event.status === 'void') return 'applied';
    inv = await createInvoice(tx, services, sub, { provider, providerInvoiceRef: event.providerInvoiceRef, totalCents: event.amountCents, currency: event.currency || sub.currency, dueAt: event.dueAt ?? now, hostedUrl: event.hostedUrl, now });
  } else if (event.hostedUrl && event.hostedUrl !== inv.hostedUrl) {
    await tx.update(invoices).set({ hostedUrl: event.hostedUrl }).where(eq(invoices.id, inv.id));
  }
  switch (event.status) {
    case 'paid':
      await markInvoicePaid(tx, services, inv, event.paidAt ?? now, event.amountCents || inv.totalCents);
      break;
    case 'failed':
      if (inv.status === 'open') await markInvoiceFailed(tx, services, inv, event.failureReason, now);
      break;
    case 'void':
      if (inv.status === 'open') await tx.update(invoices).set({ status: 'void', voidedAt: now, voidReason: 'voided at the provider', nextAttemptAt: null }).where(eq(invoices.id, inv.id));
      break;
    case 'refunded':
      if (inv.status === 'paid' || inv.status === 'partially_refunded') {
        await tx.update(invoices).set({ status: 'refunded', amountRefundedCents: inv.amountPaidCents }).where(eq(invoices.id, inv.id));
        await billingHooks.invoiceRefunded(tx, services, { invoiceId: inv.id, organizationId: inv.organizationId, refundedCents: inv.amountPaidCents - inv.amountRefundedCents, currency: inv.currency, at: now });
      }
      break;
    case 'open':
      // An overdue notification (Asaas) is a failed attempt for dunning purposes.
      if (event.failureReason === 'overdue' && inv.status === 'open') await markInvoiceFailed(tx, services, inv, 'overdue', now);
      break;
  }
  return 'applied';
}

onSubscriptionEvent(applySubscriptionEvent);

async function recordAction(tx: Tx, sub: SubRow, invoiceId: string | null, kind: typeof dunningActions.$inferInsert.kind, result: typeof dunningActions.$inferInsert.result, at: Date, note?: string): Promise<boolean> {
  const r = await tx
    .insert(dunningActions)
    .values({ id: newId(), organizationId: sub.organizationId, subscriptionId: sub.id, invoiceId, kind, result, occurredAt: at, note: note ?? null })
    .onConflictDoNothing()
    .returning({ id: dunningActions.id });
  return r.length > 0;
}

/**
 * The dunning run (worker, hourly): reminders before the due date, retries after it, suspension at
 * the end of the grace period, cancellation after the suspension period, trial-ending notices,
 * abandoned checkouts, and cancellations scheduled for the period end. Idempotent per day.
 */
export async function runDunning(services: Services): Promise<Record<string, number>> {
  const now = services.now();
  const counts = { reminded: 0, retried: 0, paidOnRetry: 0, suspended: 0, canceled: 0, trialNotices: 0, checkoutsExpired: 0, endedAtPeriodEnd: 0 };
  // 1. Open invoices: reminders and retries.
  const open = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx
      .select({ inv: invoices, sub: subscriptions })
      .from(invoices)
      .innerJoin(subscriptions, eq(subscriptions.id, invoices.subscriptionId))
      .where(and(eq(invoices.status, 'open'), isNull(invoices.deletedAt), sql`${invoices.dueAt} < ${new Date(now.getTime() + 4 * 86_400_000)}`))
      .orderBy(asc(invoices.dueAt))
      .limit(1000),
  );
  for (const { inv, sub } of open) {
    await withContext(services.db, { scope: 'system' }, async (tx) => {
      const policy = await dunningPolicyFor(tx, sub.countryCode);
      const days = Math.floor((inv.dueAt.getTime() - now.getTime()) / 86_400_000);
      if (inv.dueAt > now) {
        if (policy.reminderDaysBefore.includes(days) && (await recordAction(tx, sub, inv.id, 'reminder', 'done', now, `due in ${days} days`))) {
          counts.reminded++;
          await notifyBilling(
            tx,
            services,
            sub,
            'billing.invoice_due',
            L('Fatura da assinatura a vencer', 'Subscription invoice due soon', 'Factura de la suscripción por vencer'),
            L(`A fatura ${inv.number} vence em breve.`, `Invoice ${inv.number} is due soon.`, `La factura ${inv.number} vence pronto.`),
            `/assinatura/faturas/${inv.id}`,
            `invoice_due:${inv.id}:${days}`,
          );
        }
        return;
      }
      if (!inv.nextAttemptAt && inv.attemptCount === 0) {
        // First time we see it overdue: start the retry schedule.
        await markInvoiceFailed(tx, services, inv, 'overdue', now);
        return;
      }
      if (!inv.nextAttemptAt || inv.nextAttemptAt > now) return;
      const gateway = sub.provider && isProviderId(sub.provider) ? gatewayOf(services, sub.provider) : null;
      if (gateway?.retryInvoice && inv.providerInvoiceRef && inv.provider === 'stripe') {
        const r = await gateway.retryInvoice({ kind: 'platform' }, inv.providerInvoiceRef);
        await recordAction(tx, sub, inv.id, 'retry', r.status === 'paid' ? 'paid' : 'failed', now);
        counts.retried++;
        if (r.status === 'paid') {
          counts.paidOnRetry++;
          await markInvoicePaid(tx, services, inv, now, inv.totalCents);
          return;
        }
      } else if (await recordAction(tx, sub, inv.id, 'reminder', 'done', now, 'overdue')) {
        counts.reminded++;
        await notifyBilling(
          tx,
          services,
          sub,
          'billing.invoice_overdue',
          L('Fatura da assinatura em atraso', 'Subscription invoice overdue', 'Factura de la suscripción vencida'),
          L(`A fatura ${inv.number} está em atraso. Pague pelo link para manter o acesso.`, `Invoice ${inv.number} is overdue. Pay it through the link to keep access.`, `La factura ${inv.number} está vencida. Páguela por el enlace para mantener el acceso.`),
          `/assinatura/faturas/${inv.id}`,
          `invoice_overdue:${inv.id}:${inv.attemptCount}`,
        );
      }
      const next = policy.retryDays.find((d) => inv.dueAt.getTime() + d * 86_400_000 > now.getTime());
      await tx
        .update(invoices)
        .set({ attemptCount: inv.attemptCount + 1, nextAttemptAt: next === undefined ? null : new Date(inv.dueAt.getTime() + next * 86_400_000) })
        .where(eq(invoices.id, inv.id));
    });
  }
  // 2. Grace over → suspended; suspended too long → canceled.
  const blocked = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx.select().from(subscriptions).where(and(isNull(subscriptions.deletedAt), inArray(subscriptions.status, ['past_due', 'suspended', 'incomplete']))).limit(2000),
  );
  for (const sub of blocked) {
    await withContext(services.db, { scope: 'system' }, async (tx) => {
      const policy = await dunningPolicyFor(tx, sub.countryCode);
      if (sub.status === 'past_due' && sub.graceUntil && sub.graceUntil <= now) {
        await tx.update(subscriptions).set({ status: 'suspended', suspendedAt: now }).where(eq(subscriptions.id, sub.id));
        await recordAction(tx, sub, null, 'suspend', 'done', now);
        counts.suspended++;
        await notifyBilling(
          tx,
          services,
          sub,
          'billing.suspended',
          L('Assinatura suspensa por falta de pagamento', 'Subscription suspended for non-payment', 'Suscripción suspendida por falta de pago'),
          L('Pague a fatura em aberto para reativar na hora.', 'Pay the open invoice to reactivate at once.', 'Pague la factura pendiente para reactivar al instante.'),
          '/assinatura',
          `suspended:${sub.id}:${now.toISOString().slice(0, 10)}`,
        );
      } else if (sub.status === 'suspended' && sub.suspendedAt && sub.suspendedAt.getTime() + policy.cancelAfterDays * 86_400_000 <= now.getTime()) {
        await cancelSubscriptionNow(tx, services, sub, 'unpaid: canceled after suspension', 'churned');
        await recordAction(tx, sub, null, 'cancel', 'done', now);
        counts.canceled++;
      } else if (sub.status === 'incomplete' && sub.startedAt.getTime() + policy.incompleteExpiryHours * 3_600_000 <= now.getTime()) {
        await tx.update(subscriptions).set({ status: 'canceled', canceledAt: now, endedAt: now, cancelReason: 'checkout not completed', checkoutUrl: null }).where(eq(subscriptions.id, sub.id));
        await recordAction(tx, sub, null, 'checkout_expired', 'done', now);
        counts.checkoutsExpired++;
      }
    });
  }
  // 3. Trials ending in 3 days (Pix/boleto clinics pay the first invoice; card clinics are told).
  const trials = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx
      .select()
      .from(subscriptions)
      .where(and(isNull(subscriptions.deletedAt), eq(subscriptions.status, 'trialing'), sql`${subscriptions.trialEndsAt} between ${now} and ${new Date(now.getTime() + 3 * 86_400_000)}`))
      .limit(2000),
  );
  for (const sub of trials) {
    await withContext(services.db, { scope: 'system' }, async (tx) => {
      const [done] = await tx.select({ id: dunningActions.id }).from(dunningActions).where(and(eq(dunningActions.subscriptionId, sub.id), eq(dunningActions.kind, 'trial_ending')));
      if (done) return;
      await recordAction(tx, sub, null, 'trial_ending', 'done', now);
      counts.trialNotices++;
      await notifyBilling(
        tx,
        services,
        sub,
        'billing.trial_ending',
        L('Seu período de teste termina em breve', 'Your trial ends soon', 'Su período de prueba termina pronto'),
        L('Confira seu plano e a forma de pagamento.', 'Check your plan and payment method.', 'Revise su plan y la forma de pago.'),
        '/assinatura',
        `trial_ending:${sub.id}`,
      );
    });
  }
  // 4. Cancellations scheduled for the end of the period.
  const ending = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx
      .select()
      .from(subscriptions)
      .where(and(isNull(subscriptions.deletedAt), eq(subscriptions.cancelAtPeriodEnd, true), lt(subscriptions.currentPeriodEnd, now), sql`${subscriptions.status} <> 'canceled'`))
      .limit(2000),
  );
  for (const sub of ending) {
    await withContext(services.db, { scope: 'system' }, async (tx) => {
      await cancelSubscriptionNow(tx, services, sub, sub.cancelReason ?? 'canceled at period end', 'canceled');
      counts.endedAtPeriodEnd++;
    });
  }
  return counts;
}

/** Ends a subscription here and at its provider (no more charges), then the ended hooks. */
export async function cancelSubscriptionNow(tx: Tx, services: Services, sub: SubRow, reason: string, kind: 'canceled' | 'churned'): Promise<void> {
  const now = services.now();
  if (sub.provider && sub.providerRef && isProviderId(sub.provider)) {
    try {
      await gatewayOf(services, sub.provider).cancelSubscription?.({ kind: 'platform' }, sub.providerRef);
    } catch {
      // Already canceled at the provider (or the provider is down): the reconciliation catches up.
    }
  }
  await tx.update(subscriptions).set({ status: 'canceled', canceledAt: sub.canceledAt ?? now, endedAt: now, cancelReason: reason }).where(eq(subscriptions.id, sub.id));
  await tx.update(invoices).set({ status: 'uncollectible', nextAttemptAt: null }).where(and(eq(invoices.subscriptionId, sub.id), eq(invoices.status, 'open')));
  await billingHooks.subscriptionEnded(tx, services, { organizationId: sub.organizationId, subscriptionId: sub.id, reason: kind, at: now });
}
