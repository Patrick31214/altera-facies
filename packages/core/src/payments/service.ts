import { randomBytes } from 'node:crypto';
import { and, asc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import {
  newId,
  paymentAccounts,
  paymentCharges,
  paymentDisputes,
  paymentEvents,
  paymentPayouts,
  paymentReconciliationRuns,
  paymentRefunds,
  withContext,
  type Tx,
} from '@af/db';
import type { Services } from '../actions/types';
import { AppError } from '../errors';
import { aadFor, type FieldEncryption } from '../crypto/fields';
import { isProviderId, methodsOf, maxInstallmentsOf, type MethodKind, type ProviderId } from './catalog';
import { paymentsRouterOf, type PaymentsRouter } from './router';
import type { AccountContext, AccountSnapshot, ChargeSnapshot, ChargeStatus, NormalizedEvent, PaymentGateway, VerifiedEvent } from './types';
import { notifyAccountChange, notifyChargeChange, notifyPayoutFailed } from './notify';

type ChargeRow = typeof paymentCharges.$inferSelect;
type AccountRow = typeof paymentAccounts.$inferSelect;

/** The payments router behind `services.payments` (a not-connected foundation provider has none). */
export function paymentsRouter(services: Pick<Services, 'payments'>): PaymentsRouter {
  const r = paymentsRouterOf(services.payments);
  if (!r) throw new AppError('payment_provider_not_connected');
  return r;
}

export function gatewayOf(services: Pick<Services, 'payments'>, provider: string): PaymentGateway {
  return paymentsRouter(services).require(provider);
}

export const linkToken = () => randomBytes(18).toString('base64url');

// ── Credentials of connected accounts (encrypted, never returned) ──────────────────
const credAad = (id: string) => aadFor('payment_accounts', 'credentials', id);

export function encryptCredentials(crypto: FieldEncryption, accountId: string, credentials: Record<string, string> | null | undefined): string | null {
  return credentials && Object.keys(credentials).length ? crypto.encrypt(JSON.stringify(credentials), credAad(accountId)) : null;
}

export async function accountContext(crypto: FieldEncryption, row: AccountRow | null): Promise<AccountContext> {
  if (!row) return { kind: 'platform' };
  const credentials = row.credentialsCiphertext ? (JSON.parse(await crypto.decrypt(row.credentialsCiphertext, credAad(row.id))) as Record<string, string>) : null;
  return { kind: 'connected', accountRef: row.providerAccountRef, walletRef: row.walletRef, credentials };
}

export function snapshotAccountPatch(s: AccountSnapshot, now: Date): Partial<typeof paymentAccounts.$inferInsert> {
  return { status: s.status, chargesEnabled: s.chargesEnabled, payoutsEnabled: s.payoutsEnabled, requirements: [...s.requirements], lastSyncedAt: now };
}

/** The account a clinic receives with: its default active account among the providers its country allows. */
export async function receivingAccount(tx: Tx, organizationId: string, allowed: readonly ProviderId[], accountId?: string | null): Promise<AccountRow> {
  const rows = await tx
    .select()
    .from(paymentAccounts)
    .where(
      and(
        eq(paymentAccounts.organizationId, organizationId),
        isNull(paymentAccounts.deletedAt),
        eq(paymentAccounts.status, 'active'),
        eq(paymentAccounts.chargesEnabled, true),
        accountId ? eq(paymentAccounts.id, accountId) : undefined,
      ),
    );
  const usable = rows.filter((r) => allowed.includes(r.provider));
  usable.sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || allowed.indexOf(a.provider) - allowed.indexOf(b.provider));
  const first = usable[0];
  if (!first) throw new AppError('receiving_account_required', { details: { allowed } });
  return first;
}

/** Methods and installments a charge may offer: the country's, the provider's and the request's, intersected. */
export function chargeMethods(provider: ProviderId, country: string, countryMethods: readonly MethodKind[], requested: readonly MethodKind[] | undefined, countryMax: number, requestedMax: number | undefined) {
  const offered = methodsOf(provider, country).filter((m) => countryMethods.includes(m));
  const methods = requested?.length ? offered.filter((m) => requested.includes(m)) : offered;
  if (!methods.length) throw new AppError('validation_failed', { details: { fields: { methods: 'validation.payment_method' } } });
  const maxInstallments = methods.includes('card') ? Math.max(1, Math.min(requestedMax ?? countryMax, countryMax, maxInstallmentsOf(provider, country))) : 1;
  return { methods, maxInstallments };
}

// ── Listeners: other modules react to charge changes (Build 2's Beauty Plans, Build 4's invoices) ──
export interface ChargeChange {
  readonly charge: ChargeRow;
  readonly previousStatus: ChargeStatus;
}
type ChargeListener = (tx: Tx, services: Services, change: ChargeChange) => Promise<void>;
type SubscriptionListener = (tx: Tx, services: Services, provider: ProviderId, event: Extract<NormalizedEvent, { kind: 'subscription_invoice' | 'subscription' | 'checkout_completed' }>) => Promise<'applied' | 'unknown'>;

const chargeListeners = new Map<string, ChargeListener[]>();
const subscriptionListeners: SubscriptionListener[] = [];

/** Runs `fn` (inside the same transaction) whenever a charge of `sourceType` changes status. '*' = every charge. */
export function onChargeStatus(sourceType: string, fn: ChargeListener): void {
  chargeListeners.set(sourceType, [...(chargeListeners.get(sourceType) ?? []), fn]);
}

/** Subscription billing registers here to receive provider subscription and invoice events. */
export function onSubscriptionEvent(fn: SubscriptionListener): void {
  subscriptionListeners.push(fn);
}

/** Tells the charge's source module (and '*' listeners) that its status or refunds changed. */
export async function runChargeListeners(tx: Tx, services: Services, charge: ChargeRow, previousStatus: ChargeStatus): Promise<void> {
  for (const fn of [...(chargeListeners.get(charge.sourceType ?? '') ?? []), ...(chargeListeners.get('*') ?? [])]) {
    await fn(tx, services, { charge, previousStatus });
  }
}

const TERMINAL: readonly ChargeStatus[] = ['canceled', 'expired', 'refunded'];

/** Applies the provider's truth to our charge (idempotent). Returns true when something changed. */
export async function applyChargeSnapshot(tx: Tx, services: Services, charge: ChargeRow, snap: ChargeSnapshot, extra: { providerCheckoutRef?: string | null } = {}): Promise<boolean> {
  const now = services.now();
  let status = snap.status;
  // A charge never goes back from paid to pending because of an out-of-order notification.
  const rank = (s: ChargeStatus) => (s === 'pending' ? 0 : s === 'requires_action' ? 1 : s === 'processing' ? 2 : 3);
  if (rank(status) < rank(charge.status) && !['failed', 'canceled', 'expired'].includes(status)) status = charge.status;
  if (TERMINAL.includes(charge.status) && charge.status !== 'refunded' && status === 'pending') status = charge.status;
  const patch: Partial<typeof paymentCharges.$inferInsert> = { lastSyncedAt: now };
  if (status !== charge.status) patch.status = status;
  if (snap.providerChargeRef && snap.providerChargeRef !== charge.providerChargeRef && !snap.providerChargeRef.startsWith('pref:')) patch.providerChargeRef = snap.providerChargeRef;
  if (extra.providerCheckoutRef && !charge.providerCheckoutRef) patch.providerCheckoutRef = extra.providerCheckoutRef;
  if (snap.refundedCents > charge.refundedCents) patch.refundedCents = Math.min(snap.refundedCents, charge.amountCents);
  if ((status === 'paid' || status === 'partially_refunded' || status === 'refunded' || status === 'disputed') && !charge.paidAt) patch.paidAt = snap.paidAt ?? now;
  if (snap.method && snap.method !== charge.method) patch.method = snap.method;
  if (snap.installments && snap.installments !== charge.installments) patch.installments = snap.installments;
  if (snap.feeCents !== undefined && snap.feeCents !== null && snap.feeCents !== charge.providerFeeCents) patch.providerFeeCents = snap.feeCents;
  if (status === 'canceled' && !charge.canceledAt) patch.canceledAt = now;
  const [updated] = await tx.update(paymentCharges).set(patch).where(eq(paymentCharges.id, charge.id)).returning();
  if (updated && updated.status !== charge.status) {
    await runChargeListeners(tx, services, updated, charge.status);
    await notifyChargeChange(tx, services, updated, charge.status);
    return true;
  }
  return Object.keys(patch).length > 1;
}

async function findCharge(tx: Tx, provider: ProviderId, ref: string | null, reference: string | null, checkoutRef?: string | null): Promise<ChargeRow | null> {
  const conds = [];
  if (ref) conds.push(and(eq(paymentCharges.provider, provider), eq(paymentCharges.providerChargeRef, ref)));
  if (checkoutRef) conds.push(and(eq(paymentCharges.provider, provider), eq(paymentCharges.providerCheckoutRef, checkoutRef)));
  if (reference && /^[0-9a-f-]{36}$/i.test(reference)) conds.push(and(eq(paymentCharges.provider, provider), eq(paymentCharges.id, reference)));
  if (!conds.length) return null;
  const [row] = await tx.select().from(paymentCharges).where(or(...conds)).limit(1).for('update');
  return row ?? null;
}

async function accountByRef(tx: Tx, provider: ProviderId, ref: string | null): Promise<AccountRow | null> {
  if (!ref) return null;
  const [row] = await tx
    .select()
    .from(paymentAccounts)
    .where(and(eq(paymentAccounts.provider, provider), eq(paymentAccounts.providerAccountRef, ref), isNull(paymentAccounts.deletedAt)))
    .orderBy(asc(paymentAccounts.createdAt))
    .limit(1);
  return row ?? null;
}

async function accountById(tx: Tx, id: string | null): Promise<AccountRow | null> {
  if (!id) return null;
  const [row] = await tx.select().from(paymentAccounts).where(eq(paymentAccounts.id, id));
  return row ?? null;
}

/** Re-reads a charge at its provider and applies it (reconciliation, manual refresh). */
export async function refreshCharge(tx: Tx, services: Services, charge: ChargeRow): Promise<boolean> {
  if (!charge.providerChargeRef) return false;
  const gateway = gatewayOf(services, charge.provider);
  const account = await accountContext(services.crypto, await accountById(tx, charge.accountId));
  const snap = await gateway.getCharge(account, charge.providerChargeRef);
  return applyChargeSnapshot(tx, services, charge, snap);
}

/** Applies one normalized event. 'unknown' means none of our records matches it (yet). */
export async function applyEvent(tx: Tx, services: Services, provider: ProviderId, event: NormalizedEvent, verified: VerifiedEvent): Promise<'applied' | 'unknown' | 'ignored'> {
  const now = services.now();
  switch (event.kind) {
    case 'ignored':
      return 'ignored';
    case 'charge': {
      let charge = await findCharge(tx, provider, event.providerChargeRef, event.reference, event.providerCheckoutRef);
      let snap = event.snapshot;
      if (!snap) {
        // Confirm against the provider (Pagar.me, Mercado Pago): never trust the notification alone.
        const account = charge ? await accountById(tx, charge.accountId) : await accountByRef(tx, provider, verified.accountRef);
        const ctx = await accountContext(services.crypto, account);
        snap = await gatewayOf(services, provider).getCharge(ctx, event.providerChargeRef);
        charge ??= await findCharge(tx, provider, snap.providerChargeRef, snap.reference ?? null);
      }
      if (!charge) return 'unknown';
      await applyChargeSnapshot(tx, services, charge, snap, { providerCheckoutRef: event.providerCheckoutRef ?? null });
      return 'applied';
    }
    case 'refund': {
      const charge = await findCharge(tx, provider, event.providerChargeRef, null);
      if (!charge) return 'unknown';
      const pending = await tx
        .select()
        .from(paymentRefunds)
        .where(and(eq(paymentRefunds.chargeId, charge.id), event.providerRefundRef ? or(eq(paymentRefunds.providerRefundRef, event.providerRefundRef), eq(paymentRefunds.status, 'pending')) : eq(paymentRefunds.status, 'pending')));
      for (const r of pending) {
        if (event.providerRefundRef && r.providerRefundRef && r.providerRefundRef !== event.providerRefundRef) continue;
        await tx.update(paymentRefunds).set({ status: event.status, providerRefundRef: r.providerRefundRef ?? event.providerRefundRef }).where(eq(paymentRefunds.id, r.id));
      }
      return 'applied';
    }
    case 'dispute': {
      const charge = await findCharge(tx, provider, event.providerChargeRef, null);
      if (!charge) return 'unknown';
      const closed = event.status === 'won' || event.status === 'lost' || event.status === 'closed';
      await tx
        .insert(paymentDisputes)
        .values({
          id: newId(),
          organizationId: charge.organizationId,
          chargeId: charge.id,
          provider,
          providerDisputeRef: event.providerDisputeRef,
          amountCents: event.amountCents,
          currency: event.currency,
          reason: event.reason,
          status: event.status,
          evidenceDueBy: event.evidenceDueBy,
          openedAt: now,
          closedAt: closed ? now : null,
        })
        .onConflictDoUpdate({
          target: [paymentDisputes.provider, paymentDisputes.providerDisputeRef],
          set: { status: event.status, evidenceDueBy: event.evidenceDueBy, ...(closed ? { closedAt: now } : {}) },
        });
      const next: ChargeStatus = event.status === 'won' ? (charge.refundedCents > 0 ? 'partially_refunded' : 'paid') : event.status === 'lost' ? 'refunded' : 'disputed';
      await applyChargeSnapshot(tx, services, charge, {
        providerChargeRef: charge.providerChargeRef ?? '',
        status: next,
        amountCents: charge.amountCents,
        refundedCents: event.status === 'lost' ? charge.amountCents : charge.refundedCents,
        currency: charge.currency,
      });
      return 'applied';
    }
    case 'account': {
      const account = await accountByRef(tx, provider, event.accountRef);
      if (!account) return 'unknown';
      const snap = await gatewayOf(services, provider).getConnectedAccount?.(await accountContext(services.crypto, account));
      if (snap) {
        await tx.update(paymentAccounts).set(snapshotAccountPatch(snap, now)).where(eq(paymentAccounts.id, account.id));
        await notifyAccountChange(tx, services, account, snap);
      }
      return 'applied';
    }
    case 'payout': {
      if (!event.incoming) {
        const [p] = await tx.select().from(paymentPayouts).where(and(eq(paymentPayouts.provider, provider), eq(paymentPayouts.providerPayoutRef, event.providerPayoutRef)));
        if (!p) return 'unknown';
        await tx
          .update(paymentPayouts)
          .set({ status: event.status, ...(event.status === 'paid' && !p.paidAt ? { paidAt: now } : {}), failureReason: event.failureReason })
          .where(eq(paymentPayouts.id, p.id));
        if (event.status === 'failed' && p.status !== 'failed') await notifyPayoutFailed(tx, services, p, event.failureReason ?? null);
        return 'applied';
      }
      const account = await accountByRef(tx, provider, verified.accountRef);
      if (!account?.organizationId || !event.amountCents || !event.currency) return 'unknown';
      const [incoming] = await tx
        .insert(paymentPayouts)
        .values({
          id: newId(),
          direction: 'incoming',
          beneficiaryType: 'organization',
          organizationId: account.organizationId,
          accountId: account.id,
          provider,
          providerPayoutRef: event.providerPayoutRef,
          amountCents: event.amountCents,
          currency: event.currency,
          method: 'provider',
          status: event.status,
          description: 'provider payout',
          paidAt: event.status === 'paid' ? now : null,
          failureReason: event.failureReason,
          idempotencyKey: `incoming:${provider}:${event.providerPayoutRef}`,
        })
        .onConflictDoUpdate({ target: paymentPayouts.idempotencyKey, set: { status: event.status, failureReason: event.failureReason } })
        .returning();
      if (event.status === 'failed' && incoming) await notifyPayoutFailed(tx, services, incoming, event.failureReason ?? null);
      return 'applied';
    }
    case 'subscription_invoice':
    case 'subscription':
    case 'checkout_completed': {
      // Charges of the platform's checkout (patient payment links) complete through 'charge'; the rest is billing's.
      for (const fn of subscriptionListeners) {
        if ((await fn(tx, services, provider, event)) === 'applied') return 'applied';
      }
      return 'unknown';
    }
  }
}

// ── The webhook inbox ──────────────────────────────────────────────────────────────
const payloadAad = (provider: string, ref: string) => aadFor('payment_events', 'payload', `${provider}:${ref}`);

/**
 * Verifies a delivery (signature/token) and stores it once. Returns the inbox id and whether it
 * was a duplicate. Processing happens right after, and again from the worker on failure.
 */
export async function receiveWebhook(services: Services, provider: string, rawBody: Buffer, headers: Readonly<Record<string, string | undefined>>): Promise<{ eventId: string; duplicate: boolean }> {
  if (!isProviderId(provider)) throw new AppError('not_found', { details: { provider } });
  const gateway = paymentsRouter(services).gateway(provider);
  if (!gateway?.configured()) throw new AppError('payment_provider_not_connected', { details: { provider } });
  const verified = gateway.verifyWebhook(rawBody, headers, services.now());
  return withContext(services.db, { scope: 'system' }, async (tx) => {
    const id = newId();
    const inserted = await tx
      .insert(paymentEvents)
      .values({
        id,
        provider,
        eventRef: verified.eventRef,
        eventType: verified.type,
        accountRef: verified.accountRef,
        payloadCiphertext: services.crypto.encrypt(rawBody.toString('utf8'), payloadAad(provider, verified.eventRef)),
      })
      .onConflictDoNothing()
      .returning({ id: paymentEvents.id });
    if (inserted[0]) return { eventId: inserted[0].id, duplicate: false };
    const [existing] = await tx.select({ id: paymentEvents.id }).from(paymentEvents).where(and(eq(paymentEvents.provider, provider), eq(paymentEvents.eventRef, verified.eventRef)));
    return { eventId: existing!.id, duplicate: true };
  });
}

/** Processes one stored event (idempotent: each normalized change is applied as a state, not a delta). */
export async function processPaymentEvent(services: Services, eventId: string): Promise<'processed' | 'ignored' | 'failed' | 'skipped'> {
  return withContext(services.db, { scope: 'system' }, async (tx) => {
    const [ev] = await tx.select().from(paymentEvents).where(eq(paymentEvents.id, eventId)).for('update');
    if (!ev || ev.status === 'processed' || ev.status === 'ignored') return 'skipped';
    const provider = ev.provider;
    const gateway = gatewayOf(services, provider);
    const raw = await services.crypto.decrypt(ev.payloadCiphertext, payloadAad(provider, ev.eventRef));
    const verified: VerifiedEvent = { provider, eventRef: ev.eventRef, type: ev.eventType, accountRef: ev.accountRef, payload: JSON.parse(raw) as unknown };
    const now = services.now();
    try {
      const results: string[] = [];
      await tx.transaction(async (sp) => {
        for (const n of gateway.normalizeEvent(verified)) results.push(await applyEvent(sp, services, provider, n, verified));
      });
      // A notification about something we do not know yet (it may arrive before our own write commits) is retried.
      const unknownOnly = results.length > 0 && results.every((r) => r === 'unknown' || r === 'ignored') && results.includes('unknown');
      const status = results.every((r) => r === 'ignored') ? 'ignored' : unknownOnly ? (ev.attempts < 5 ? 'failed' : 'ignored') : 'processed';
      await tx
        .update(paymentEvents)
        .set({ status, attempts: ev.attempts + 1, processedAt: status === 'failed' ? null : now, lastError: unknownOnly ? 'no matching record' : null })
        .where(eq(paymentEvents.id, ev.id));
      return status;
    } catch (error) {
      await tx
        .update(paymentEvents)
        .set({ status: 'failed', attempts: ev.attempts + 1, lastError: String(error instanceof Error ? error.message : error).slice(0, 500) })
        .where(eq(paymentEvents.id, ev.id));
      return 'failed';
    }
  });
}

/** Retries stored events that failed or were never processed (worker, every few minutes). */
export async function retryPaymentEvents(services: Services, limit = 200): Promise<{ processed: number; failed: number }> {
  const rows = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx
      .select({ id: paymentEvents.id })
      .from(paymentEvents)
      .where(and(inArray(paymentEvents.status, ['received', 'failed']), lt(paymentEvents.attempts, 20), lt(paymentEvents.receivedAt, new Date(services.now().getTime() - 30_000))))
      .orderBy(asc(paymentEvents.receivedAt))
      .limit(limit),
  );
  let processed = 0;
  let failed = 0;
  for (const r of rows) {
    const s = await processPaymentEvent(services, r.id);
    if (s === 'failed') failed++;
    else processed++;
  }
  return { processed, failed };
}

// ── Reconciliation and account sync (worker jobs) ──────────────────────────────────
/**
 * Compares open charges with the provider's truth and expires charges past their expiry. Every
 * correction is recorded in a reconciliation run (and audited by the job runtime).
 */
export async function reconcileCharges(services: Services, opts: { limit?: number; staleMinutes?: number } = {}): Promise<{ runId: string; checked: number; corrected: number; failed: number }> {
  const now = services.now();
  const runId = newId();
  await withContext(services.db, { scope: 'system' }, (tx) => tx.insert(paymentReconciliationRuns).values({ id: runId, startedAt: now }));
  const stale = new Date(now.getTime() - (opts.staleMinutes ?? 10) * 60_000);
  const open = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx
      .select()
      .from(paymentCharges)
      .where(
        and(
          isNull(paymentCharges.deletedAt),
          or(
            and(inArray(paymentCharges.status, ['pending', 'processing', 'requires_action']), or(isNull(paymentCharges.lastSyncedAt), lt(paymentCharges.lastSyncedAt, stale))),
            and(eq(paymentCharges.status, 'paid'), sql`${paymentCharges.paidAt} > ${new Date(now.getTime() - 3 * 86_400_000)}`, or(isNull(paymentCharges.lastSyncedAt), lt(paymentCharges.lastSyncedAt, new Date(now.getTime() - 6 * 3_600_000)))),
          ),
        ),
      )
      .orderBy(asc(paymentCharges.lastSyncedAt))
      .limit(opts.limit ?? 500),
  );
  let corrected = 0;
  let failed = 0;
  const corrections: unknown[] = [];
  for (const charge of open) {
    try {
      await withContext(services.db, { scope: 'system' }, async (tx) => {
        const [locked] = await tx.select().from(paymentCharges).where(eq(paymentCharges.id, charge.id)).for('update');
        if (!locked) return;
        const before = locked.status;
        if (paymentsRouter(services).gateway(locked.provider)?.configured() && locked.providerChargeRef) await refreshCharge(tx, services, locked);
        const [after] = await tx.select().from(paymentCharges).where(eq(paymentCharges.id, charge.id));
        if (after && ['pending', 'requires_action'].includes(after.status) && after.expiresAt <= now) {
          // Past its expiry and still unpaid: closed at the provider and here.
          try {
            if (after.providerChargeRef) await gatewayOf(services, after.provider).cancelCharge(await accountContext(services.crypto, await accountById(tx, after.accountId)), after.providerChargeRef);
          } catch {
            // The provider may have expired it already; our record still closes.
          }
          await applyChargeSnapshot(tx, services, after, { providerChargeRef: after.providerChargeRef ?? '', status: 'expired', amountCents: after.amountCents, refundedCents: after.refundedCents, currency: after.currency });
        }
        const [final] = await tx.select({ status: paymentCharges.status }).from(paymentCharges).where(eq(paymentCharges.id, charge.id));
        if (final && final.status !== before) {
          corrected++;
          corrections.push({ chargeId: charge.id, from: before, to: final.status });
        }
      });
    } catch (error) {
      failed++;
      corrections.push({ chargeId: charge.id, error: String(error instanceof Error ? error.message : error).slice(0, 200) });
    }
  }
  await withContext(services.db, { scope: 'system' }, (tx) =>
    tx
      .update(paymentReconciliationRuns)
      .set({ finishedAt: services.now(), checked: open.length, corrected, failed, corrections: corrections.slice(0, 500), status: 'completed' })
      .where(eq(paymentReconciliationRuns.id, runId)),
  );
  return { runId, checked: open.length, corrected, failed };
}

/** Syncs onboarding accounts and refreshes OAuth tokens that expire within a week. */
export async function syncPaymentAccounts(services: Services, limit = 200): Promise<{ synced: number; refreshed: number; failed: number }> {
  const now = services.now();
  const rows = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx
      .select()
      .from(paymentAccounts)
      .where(
        and(
          isNull(paymentAccounts.deletedAt),
          or(
            inArray(paymentAccounts.status, ['pending', 'onboarding', 'restricted']),
            and(eq(paymentAccounts.status, 'active'), lt(paymentAccounts.credentialsExpiresAt, new Date(now.getTime() + 7 * 86_400_000))),
            and(eq(paymentAccounts.status, 'active'), or(isNull(paymentAccounts.lastSyncedAt), lt(paymentAccounts.lastSyncedAt, new Date(now.getTime() - 86_400_000)))),
          ),
        ),
      )
      .limit(limit),
  );
  let synced = 0;
  let refreshed = 0;
  let failed = 0;
  for (const row of rows) {
    try {
      const gateway = paymentsRouter(services).gateway(row.provider);
      if (!gateway?.configured()) continue;
      await withContext(services.db, { scope: 'system' }, async (tx) => {
        let ctx = await accountContext(services.crypto, row);
        if (row.credentialsExpiresAt && row.credentialsExpiresAt.getTime() < now.getTime() + 7 * 86_400_000 && gateway.refreshCredentials) {
          const r = await gateway.refreshCredentials(ctx);
          await tx
            .update(paymentAccounts)
            .set({ credentialsCiphertext: encryptCredentials(services.crypto, row.id, r.credentials), credentialsExpiresAt: r.credentialsExpiresAt ?? null })
            .where(eq(paymentAccounts.id, row.id));
          ctx = { ...ctx, credentials: r.credentials ?? null };
          refreshed++;
        }
        if (gateway.getConnectedAccount) {
          const snap = await gateway.getConnectedAccount(ctx);
          await tx.update(paymentAccounts).set(snapshotAccountPatch(snap, now)).where(eq(paymentAccounts.id, row.id));
          await notifyAccountChange(tx, services, row, snap);
          synced++;
        }
      });
    } catch {
      failed++;
    }
  }
  return { synced, refreshed, failed };
}

/** Sends an approved outgoing payout through the provider (worker or the approving action). */
export async function sendPayout(services: Services, payoutId: string, destination: { kind: 'pix'; key: string; keyType: 'cpf' | 'cnpj' | 'email' | 'phone' | 'random' } | { kind: 'connected_account'; accountRef: string }): Promise<'processing' | 'paid' | 'failed' | 'skipped'> {
  return withContext(services.db, { scope: 'system' }, async (tx) => {
    const [p] = await tx.select().from(paymentPayouts).where(eq(paymentPayouts.id, payoutId)).for('update');
    if (!p || p.status !== 'approved') return 'skipped';
    const gateway = gatewayOf(services, p.provider);
    if (!gateway.createPayout) throw new AppError('provider_unavailable', { details: { provider: p.provider, capability: 'payouts' } });
    await tx.update(paymentPayouts).set({ status: 'processing' }).where(eq(paymentPayouts.id, p.id));
    try {
      const r = await gateway.createPayout({
        account: { kind: 'platform' },
        destination,
        amountCents: p.amountCents,
        currency: p.currency,
        description: p.description,
        reference: p.id,
        idempotencyKey: `payout:${p.id}`,
      });
      await tx
        .update(paymentPayouts)
        .set({ providerPayoutRef: r.providerPayoutRef, status: r.status, failureReason: r.failureReason ?? null, ...(r.status === 'paid' ? { paidAt: services.now() } : {}) })
        .where(eq(paymentPayouts.id, p.id));
      if (r.status === 'failed' || r.status === 'canceled') await notifyPayoutFailed(tx, services, p, r.failureReason ?? null);
      return r.status === 'canceled' ? 'failed' : r.status;
    } catch (error) {
      const failureReason = String(error instanceof AppError ? error.code : error instanceof Error ? error.message : error).slice(0, 300);
      await tx.update(paymentPayouts).set({ status: 'failed', failureReason }).where(eq(paymentPayouts.id, p.id));
      await notifyPayoutFailed(tx, services, p, failureReason);
      return 'failed';
    }
  });
}
