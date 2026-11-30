import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { newId, paymentAccounts, paymentCharges, paymentDisputes, paymentEvents, paymentPayouts, paymentRefunds, withContext, type Tx } from '@af/db';
import { AppError, NotConnectedPaymentProvider, PaymentsRouter, onChargeStatus, onSubscriptionEvent, type ChargeChange, type NormalizedEvent, type PaymentGateway, type VerifiedEvent } from '../src/index';
import { accountContext, applyChargeSnapshot, applyEvent, chargeMethods, paymentsRouter, processPaymentEvent, receiveWebhook, reconcileCharges, refreshCharge, retryPaymentEvents, sendPayout, syncPaymentAccounts } from '../src/payments/service';
import { FakeProviders, SECRETS } from './fake-providers';
import { STRONG_PASSWORD, call, createHarness, expectCode, makeFounder, signIn, stepUp, type Harness, type Session } from './harness';

/**
 * Build 4 — the payments service and the payments actions, path by path: every state a charge,
 * refund, dispute, payout, account or stored notification can reach, the provider capabilities a
 * gateway may lack, and the refusals (permissions, tenants, invalid input). Providers are the
 * simulated ones of fake-providers.ts; nothing leaves the process.
 */
let h: Harness;
let founder: Session;
let owner: Session;
let orgId: string;
const fake = new FakeProviders();
let router: PaymentsRouter;
const changes: ChargeChange[] = [];

type ChargeRow = typeof paymentCharges.$inferSelect;

const sys = <T>(fn: (tx: Tx) => Promise<T>) => withContext(h.services.db, { scope: 'system' }, fn);
const tenant = (extra: { clinicId?: string } = {}) => ({ session: owner, tenant: { orgId, ...extra } });
const gw = (id: string): PaymentGateway => router.gateway(id)!;

/** Runs `fn` with one optional capability of a gateway removed (a provider that lacks it). */
async function without<T>(gateway: PaymentGateway, key: keyof PaymentGateway, fn: () => Promise<T>): Promise<T> {
  const g = gateway as unknown as Record<string, unknown>;
  const own = Object.prototype.hasOwnProperty.call(g, key);
  const prev = g[key];
  g[key] = undefined;
  try {
    return await fn();
  } finally {
    if (own) g[key] = prev;
    else delete g[key];
  }
}

/** Runs `fn` with another payments provider behind services.payments. */
async function withPayments<T>(payments: unknown, fn: () => Promise<T>): Promise<T> {
  const prev = h.services.payments;
  Object.assign(h.services, { payments });
  try {
    return await fn();
  } finally {
    Object.assign(h.services, { payments: prev });
  }
}

async function insertCharge(values: Partial<typeof paymentCharges.$inferInsert> = {}): Promise<ChargeRow> {
  const id = values.id ?? newId();
  const [row] = await sys((tx) =>
    tx
      .insert(paymentCharges)
      .values({
        id,
        organizationId: orgId,
        purpose: 'patient',
        provider: 'asaas',
        amountCents: 10_000,
        currency: 'BRL',
        methods: ['pix'],
        status: 'pending',
        description: 'Cobrança de teste',
        linkToken: `tok_${id.replace(/-/g, '')}`,
        expiresAt: new Date(h.services.now().getTime() + 86_400_000),
        idempotencyKey: `test:${id}`,
        ...values,
      })
      .returning(),
  );
  return row!;
}

async function insertAccount(values: Partial<typeof paymentAccounts.$inferInsert> = {}) {
  const [row] = await sys((tx) =>
    tx
      .insert(paymentAccounts)
      .values({ id: newId(), ownerType: 'organization', organizationId: orgId, provider: 'stripe', countryCode: 'BR', currency: 'BRL', status: 'active', chargesEnabled: true, ...values })
      .returning(),
  );
  return row!;
}

let orgSeq = 0;
/** Another organization (one account per provider and organization). */
async function newOrg(): Promise<string> {
  const o = await call<{ organizationId: string }>(h, 'platform.organization.create', { name: `Clínica Extra ${++orgSeq}`, clinics: [{ name: `Extra ${orgSeq}` }], owner: { email: `extra${orgSeq}@cov.test`, displayName: 'Dono' } }, { session: founder });
  return o.organizationId;
}

async function insertPayout(values: Partial<typeof paymentPayouts.$inferInsert> = {}) {
  const id = newId();
  const [row] = await sys((tx) =>
    tx
      .insert(paymentPayouts)
      .values({ id, direction: 'outgoing', beneficiaryType: 'partner', beneficiaryUserId: founder.userId, provider: 'asaas', amountCents: 5_000, currency: 'BRL', method: 'pix', status: 'approved', description: 'Repasse de teste', idempotencyKey: `test:${id}`, ...values })
      .returning(),
  );
  return row!;
}

const chargeRow = async (id: string) => (await sys((tx) => tx.select().from(paymentCharges).where(eq(paymentCharges.id, id))))[0]!;
const payoutRow = async (id: string) => (await sys((tx) => tx.select().from(paymentPayouts).where(eq(paymentPayouts.id, id))))[0]!;
const eventRow = async (id: string) => (await sys((tx) => tx.select().from(paymentEvents).where(eq(paymentEvents.id, id))))[0]!;

const verified = (accountRef: string | null = null): VerifiedEvent => ({ provider: 'asaas', eventRef: newId(), type: 'TEST', accountRef, payload: {} });
const apply = (event: NormalizedEvent, provider: 'asaas' | 'stripe' | 'pagarme' | 'mercadopago' = 'asaas', v: VerifiedEvent = verified()) => sys((tx) => applyEvent(tx, h.services, provider, event, v));

/** Stores an Asaas delivery whose normalized events are `events` (or whose normalization throws `error`). */
async function deliver(events: NormalizedEvent[] | { throws: unknown }): Promise<string> {
  const body = JSON.stringify({ id: `evt_cov_${newId()}`, event: 'PAYMENT_UPDATED', payment: {} });
  const r = await receiveWebhook(h.services, 'asaas', Buffer.from(body), { 'asaas-access-token': SECRETS.asaas.webhookToken });
  const spy = vi.spyOn(gw('asaas'), 'normalizeEvent').mockImplementation(() => {
    if (!Array.isArray(events)) throw events.throws;
    return events;
  });
  try {
    await processPaymentEvent(h.services, r.eventId);
  } finally {
    spy.mockRestore();
  }
  return r.eventId;
}

beforeAll(async () => {
  h = await createHarness('paysvc');
  router = new PaymentsRouter({ ...SECRETS, publicUrl: 'https://app.test' }, fake.fetch);
  Object.assign(h.services, { payments: router });
  onChargeStatus('cov_source', (_tx, _s, change) => Promise.resolve(void changes.push(change)));
  onChargeStatus('*', (_tx, _s, change) => Promise.resolve(void changes.push(change)));
  onSubscriptionEvent((_tx, _s, _p, e) => Promise.resolve(e.kind === 'subscription' && e.providerSubscriptionRef === 'sub_cov' ? 'applied' : 'unknown'));
  founder = await makeFounder(h);
  const o = await call<{ organizationId: string; clinicIds: string[]; ownerInvitationLink: string }>(
    h,
    'platform.organization.create',
    { name: 'Clínica Serena', cnpj: '11.222.333/0001-81', clinics: [{ name: 'Serena Jardins' }, { name: 'Serena Moema' }], owner: { email: 'owner@serena.com.br', displayName: 'Owner' } },
    { session: founder },
  );
  orgId = o.organizationId;
  await call(h, 'auth.invitation.accept', { token: /convite\/([\w-]+)/.exec(o.ownerInvitationLink)![1]!, displayName: 'Owner Serena', password: STRONG_PASSWORD });
  owner = await signIn(h, 'owner@serena.com.br');
  await stepUp(h, owner);
});
afterAll(() => h.close());

describe('the Founder’s payments console before any activity', () => {
  it('reports no reconciliation yet and, without a payments router, no configured provider', async () => {
    const o = await withPayments(new NotConnectedPaymentProvider(), () =>
      call<{ lastReconciliation: unknown; providers: { configured: boolean }[]; openDisputes: number; failedEvents: number }>(h, 'platform.payment.overview', {}, { session: founder }),
    );
    expect(o).toMatchObject({ lastReconciliation: null, openDisputes: 0, failedEvents: 0 });
    expect(o.providers.every((p) => !p.configured)).toBe(true);
    const accounts = await withPayments(new NotConnectedPaymentProvider(), () => call<{ available: { configured: boolean }[] }>(h, 'payments.account.list', {}, tenant()));
    expect(accounts.available.every((a) => !a.configured)).toBe(true);
  });
});

describe('the service’s building blocks', () => {
  it('needs a payments router, and reads platform and connected account contexts', async () => {
    expect(() => paymentsRouter({ payments: new NotConnectedPaymentProvider() })).toThrow(AppError);
    expect(await accountContext(h.services.crypto, null)).toEqual({ kind: 'platform' });
  });

  it('offers the intersection of the country’s, the provider’s and the request’s methods', () => {
    expect(() => chargeMethods('asaas', 'BR', ['pix', 'boleto', 'card'], ['debit'], 12, undefined)).toThrow(AppError);
    expect(chargeMethods('asaas', 'BR', ['pix', 'boleto'], undefined, 12, undefined)).toEqual({ methods: ['pix', 'boleto'], maxInstallments: 1 });
    expect(chargeMethods('asaas', 'BR', ['pix', 'card'], ['card'], 12, undefined)).toEqual({ methods: ['card'], maxInstallments: 12 });
    expect(chargeMethods('pagarme', 'BR', ['card'], undefined, 18, 6)).toEqual({ methods: ['card'], maxInstallments: 6 });
  });
});

describe('applying the provider’s truth to a charge', () => {
  it('moves forward, records method, installments, fees and refs, and tells the listeners', async () => {
    const c = await insertCharge({ sourceType: 'cov_source' });
    const changed = await sys((tx) =>
      applyChargeSnapshot(tx, h.services, c, { providerChargeRef: 'pay_cov_1', status: 'processing', amountCents: 10_000, refundedCents: 0, currency: 'BRL', method: 'card', installments: 3, feeCents: 120 }, { providerCheckoutRef: 'chk_cov_1' }),
    );
    expect(changed).toBe(true);
    const row = await chargeRow(c.id);
    expect(row).toMatchObject({ status: 'processing', providerChargeRef: 'pay_cov_1', providerCheckoutRef: 'chk_cov_1', method: 'card', installments: 3, providerFeeCents: 120, paidAt: null });
    // A listener of the source and the catch-all listener both heard it.
    expect(changes.filter((x) => x.charge.id === c.id && x.previousStatus === 'pending')).toHaveLength(2);
    // An older notification (requires_action) never moves it back; nothing else differs → no change.
    expect(await sys((tx) => applyChargeSnapshot(tx, h.services, row, { providerChargeRef: 'pay_cov_1', status: 'requires_action', amountCents: 10_000, refundedCents: 0, currency: 'BRL', method: 'card', installments: 3, feeCents: 120 }, { providerCheckoutRef: 'chk_other' }))).toBe(false);
    // A preference id (Mercado Pago) never replaces the payment ref; a new fee alone is a change.
    const again = await chargeRow(c.id);
    expect(await sys((tx) => applyChargeSnapshot(tx, h.services, again, { providerChargeRef: 'pref:123', status: 'processing', amountCents: 10_000, refundedCents: 0, currency: 'BRL', feeCents: 150 }))).toBe(true);
    expect(await chargeRow(c.id)).toMatchObject({ providerChargeRef: 'pay_cov_1', providerFeeCents: 150, status: 'processing' });
  });

  it('keeps paid charges paid, caps refunds at the amount and stamps the payment time', async () => {
    const paidAt = new Date('2026-11-20T12:00:00Z');
    const c = await insertCharge();
    await sys((tx) => applyChargeSnapshot(tx, h.services, c, { providerChargeRef: 'pay_cov_2', status: 'paid', amountCents: 10_000, refundedCents: 0, currency: 'BRL', paidAt }));
    const paid = await chargeRow(c.id);
    expect(paid.paidAt?.toISOString()).toBe(paidAt.toISOString());
    await sys((tx) => applyChargeSnapshot(tx, h.services, paid, { providerChargeRef: 'pay_cov_2', status: 'pending', amountCents: 10_000, refundedCents: 0, currency: 'BRL' }));
    expect((await chargeRow(c.id)).status).toBe('paid');
    await sys(async (tx) => applyChargeSnapshot(tx, h.services, await chargeRow(c.id), { providerChargeRef: 'pay_cov_2', status: 'refunded', amountCents: 10_000, refundedCents: 99_999, currency: 'BRL' }));
    expect(await chargeRow(c.id)).toMatchObject({ status: 'refunded', refundedCents: 10_000 });
    // Paid straight from a snapshot without a payment time: now.
    const d = await insertCharge();
    await sys((tx) => applyChargeSnapshot(tx, h.services, d, { providerChargeRef: 'pay_cov_3', status: 'disputed', amountCents: 10_000, refundedCents: 0, currency: 'BRL' }));
    expect((await chargeRow(d.id)).paidAt).not.toBeNull();
  });

  it('closed charges stay closed, and a cancellation is stamped once', async () => {
    const canceled = await insertCharge({ status: 'canceled', canceledAt: new Date('2026-11-01T00:00:00Z') });
    await sys((tx) => applyChargeSnapshot(tx, h.services, canceled, { providerChargeRef: 'pay_cov_4', status: 'pending', amountCents: 10_000, refundedCents: 0, currency: 'BRL' }));
    expect(await chargeRow(canceled.id)).toMatchObject({ status: 'canceled', canceledAt: new Date('2026-11-01T00:00:00Z') });
    const open = await insertCharge();
    await sys((tx) => applyChargeSnapshot(tx, h.services, open, { providerChargeRef: '', status: 'canceled', amountCents: 10_000, refundedCents: 0, currency: 'BRL' }));
    const row = await chargeRow(open.id);
    expect(row.status).toBe('canceled');
    expect(row.canceledAt).not.toBeNull();
    expect(row.providerChargeRef).toBeNull();
  });

  it('refreshes from the provider only when the charge has a provider ref', async () => {
    const c = await insertCharge();
    expect(await sys((tx) => refreshCharge(tx, h.services, c))).toBe(false);
  });
});

describe('normalized provider events', () => {
  it('ignored events, and charges matched by ref, checkout ref or our reference', async () => {
    expect(await apply({ kind: 'ignored', reason: 'test' })).toBe('ignored');
    const snap = { providerChargeRef: 'pay_ev_1', status: 'paid' as const, amountCents: 10_000, refundedCents: 0, currency: 'BRL' };
    // Nothing to match by: unknown without asking the provider.
    expect(await apply({ kind: 'charge', providerChargeRef: '', reference: null, snapshot: snap })).toBe('unknown');
    expect(await apply({ kind: 'charge', providerChargeRef: 'pay_nobody', reference: 'not-a-uuid', snapshot: snap })).toBe('unknown');
    const byCheckout = await insertCharge({ providerCheckoutRef: 'chk_ev_1' });
    expect(await apply({ kind: 'charge', providerChargeRef: 'pay_ev_1', reference: null, snapshot: snap, providerCheckoutRef: 'chk_ev_1' })).toBe('applied');
    expect(await chargeRow(byCheckout.id)).toMatchObject({ status: 'paid', providerChargeRef: 'pay_ev_1' });
    const byReference = await insertCharge();
    expect(await apply({ kind: 'charge', providerChargeRef: 'pay_ev_2', reference: byReference.id, snapshot: { ...snap, providerChargeRef: 'pay_ev_2' } })).toBe('applied');
    expect((await chargeRow(byReference.id)).status).toBe('paid');
  });

  it('confirms bare notifications with the provider before applying them', async () => {
    const c = await insertCharge();
    const spy = vi.spyOn(gw('asaas'), 'getCharge');
    try {
      // The provider's answer names our charge (its reference): found on the second look.
      spy.mockResolvedValueOnce({ providerChargeRef: 'pay_bare_1', status: 'paid', amountCents: 10_000, refundedCents: 0, currency: 'BRL', reference: c.id });
      expect(await apply({ kind: 'charge', providerChargeRef: 'pay_bare_1', reference: null, snapshot: null })).toBe('applied');
      expect(await chargeRow(c.id)).toMatchObject({ status: 'paid', providerChargeRef: 'pay_bare_1' });
      // A notification for a connected account we do not have, about a charge we do not know.
      spy.mockResolvedValueOnce({ providerChargeRef: 'pay_bare_2', status: 'paid', amountCents: 1, refundedCents: 0, currency: 'BRL' });
      expect(await apply({ kind: 'charge', providerChargeRef: 'pay_bare_2', reference: null, snapshot: null }, 'asaas', verified('acc_unknown'))).toBe('unknown');
      // A known charge without an account: confirmed with the platform's credentials.
      spy.mockResolvedValueOnce({ providerChargeRef: 'pay_bare_1', status: 'refunded', amountCents: 10_000, refundedCents: 10_000, currency: 'BRL' });
      expect(await apply({ kind: 'charge', providerChargeRef: 'pay_bare_1', reference: null, snapshot: null })).toBe('applied');
      expect(spy.mock.calls.at(-1)![0]).toEqual({ kind: 'platform' });
      expect((await chargeRow(c.id)).status).toBe('refunded');
    } finally {
      spy.mockRestore();
    }
  });

  it('refund notifications settle our pending refunds, matched by the provider’s refund ref', async () => {
    expect(await apply({ kind: 'refund', providerChargeRef: 'pay_none', providerRefundRef: null, status: 'succeeded', amountCents: 1 })).toBe('unknown');
    const c = await insertCharge({ status: 'paid', providerChargeRef: 'pay_rf_1', paidAt: new Date() });
    const r1 = newId();
    const r2 = newId();
    await sys((tx) =>
      tx.insert(paymentRefunds).values([
        { id: r1, organizationId: orgId, chargeId: c.id, amountCents: 1_000, currency: 'BRL', reason: 'pedido da paciente', status: 'pending', idempotencyKey: `t:${r1}` },
        { id: r2, organizationId: orgId, chargeId: c.id, amountCents: 2_000, currency: 'BRL', reason: 'ajuste de valor', status: 'pending', providerRefundRef: 'rf_other', idempotencyKey: `t:${r2}` },
      ]),
    );
    expect(await apply({ kind: 'refund', providerChargeRef: 'pay_rf_1', providerRefundRef: 'rf_1', status: 'succeeded', amountCents: 1_000 })).toBe('applied');
    const rows = async () => Object.fromEntries((await sys((tx) => tx.select().from(paymentRefunds).where(eq(paymentRefunds.chargeId, c.id)))).map((r) => [r.id, r]));
    let now = await rows();
    expect(now[r1]).toMatchObject({ status: 'succeeded', providerRefundRef: 'rf_1' });
    expect(now[r2]).toMatchObject({ status: 'pending', providerRefundRef: 'rf_other' });
    // Without a refund ref: every pending refund of the charge.
    expect(await apply({ kind: 'refund', providerChargeRef: 'pay_rf_1', providerRefundRef: null, status: 'failed', amountCents: null })).toBe('applied');
    now = await rows();
    expect(now[r2]).toMatchObject({ status: 'failed', providerRefundRef: 'rf_other' });
    expect(now[r1]!.status).toBe('succeeded');
  });

  it('disputes open, are won (paid or partially refunded), lost (refunded) or closed', async () => {
    const dispute = (ref: string, status: 'needs_response' | 'won' | 'lost' | 'closed', charge: string): NormalizedEvent => ({
      kind: 'dispute',
      providerChargeRef: charge,
      providerDisputeRef: ref,
      status,
      amountCents: 10_000,
      currency: 'BRL',
      reason: 'fraudulent',
      evidenceDueBy: new Date('2026-12-15T00:00:00Z'),
    });
    expect(await apply(dispute('dp_none', 'needs_response', 'pay_none'), 'stripe')).toBe('unknown');
    const a = await insertCharge({ provider: 'stripe', status: 'paid', providerChargeRef: 'pi_dp_a', paidAt: new Date() });
    expect(await apply(dispute('dp_a', 'needs_response', 'pi_dp_a'), 'stripe')).toBe('applied');
    expect((await chargeRow(a.id)).status).toBe('disputed');
    expect(await apply(dispute('dp_a', 'won', 'pi_dp_a'), 'stripe')).toBe('applied');
    expect((await chargeRow(a.id)).status).toBe('paid');
    const b = await insertCharge({ provider: 'stripe', status: 'partially_refunded', refundedCents: 1_000, providerChargeRef: 'pi_dp_b', paidAt: new Date() });
    await apply(dispute('dp_b', 'needs_response', 'pi_dp_b'), 'stripe');
    await apply(dispute('dp_b', 'won', 'pi_dp_b'), 'stripe');
    expect(await chargeRow(b.id)).toMatchObject({ status: 'partially_refunded', refundedCents: 1_000 });
    const c = await insertCharge({ provider: 'stripe', status: 'paid', providerChargeRef: 'pi_dp_c', paidAt: new Date() });
    await apply(dispute('dp_c', 'lost', 'pi_dp_c'), 'stripe');
    expect(await chargeRow(c.id)).toMatchObject({ status: 'refunded', refundedCents: 10_000 });
    const d = await insertCharge({ provider: 'stripe', status: 'paid', providerChargeRef: 'pi_dp_d', paidAt: new Date() });
    await apply(dispute('dp_d', 'closed', 'pi_dp_d'), 'stripe');
    const [row] = await sys((tx) => tx.select().from(paymentDisputes).where(eq(paymentDisputes.providerDisputeRef, 'dp_d')));
    expect(row!.closedAt).not.toBeNull();
    expect((await chargeRow(d.id)).status).toBe('disputed');
  });

  it('account notifications refresh the account; a provider without account reads changes nothing', async () => {
    expect(await apply({ kind: 'account', accountRef: 'acct_nobody' }, 'stripe')).toBe('unknown');
    fake.state.stripeAccounts.set('acct_cov_1', { id: 'acct_cov_1', charges_enabled: true, payouts_enabled: true, details_submitted: true, requirements: { currently_due: [], past_due: [] } });
    const a = await insertAccount({ providerAccountRef: 'acct_cov_1', status: 'onboarding', chargesEnabled: false });
    await without(gw('stripe'), 'getConnectedAccount', async () => {
      expect(await apply({ kind: 'account', accountRef: 'acct_cov_1' }, 'stripe')).toBe('applied');
    });
    expect((await sys((tx) => tx.select().from(paymentAccounts).where(eq(paymentAccounts.id, a.id))))[0]!.status).toBe('onboarding');
    expect(await apply({ kind: 'account', accountRef: 'acct_cov_1' }, 'stripe')).toBe('applied');
    expect((await sys((tx) => tx.select().from(paymentAccounts).where(eq(paymentAccounts.id, a.id))))[0]).toMatchObject({ status: 'active', chargesEnabled: true });
  });

  it('outgoing payouts settle from notifications; incoming ones are recorded for the clinic', async () => {
    const payout = (ref: string, status: 'paid' | 'failed' | 'processing', incoming: boolean, amountCents: number | null = 7_000): NormalizedEvent => ({ kind: 'payout', providerPayoutRef: ref, status, amountCents, currency: amountCents ? 'BRL' : null, failureReason: status === 'failed' ? 'conta inválida' : null, incoming });
    expect(await apply(payout('tr_none', 'paid', false))).toBe('unknown');
    const p = await insertPayout({ status: 'processing', providerPayoutRef: 'tr_cov_1' });
    expect(await apply(payout('tr_cov_1', 'paid', false))).toBe('applied');
    const paid = await payoutRow(p.id);
    expect(paid.status).toBe('paid');
    expect(paid.paidAt).not.toBeNull();
    await apply(payout('tr_cov_1', 'paid', false));
    expect((await payoutRow(p.id)).paidAt?.toISOString()).toBe(paid.paidAt!.toISOString());
    const q = await insertPayout({ status: 'processing', providerPayoutRef: 'tr_cov_2' });
    await apply(payout('tr_cov_2', 'failed', false));
    expect(await payoutRow(q.id)).toMatchObject({ status: 'failed', failureReason: 'conta inválida', paidAt: null });
    // Incoming: needs the connected account of a clinic, an amount and a currency.
    expect(await apply(payout('po_cov_1', 'paid', true), 'stripe', verified(null))).toBe('unknown');
    await insertAccount({ ownerType: 'partner', organizationId: null, ownerUserId: founder.userId, providerAccountRef: 'acct_partner_cov' });
    expect(await apply(payout('po_cov_1', 'paid', true), 'stripe', verified('acct_partner_cov'))).toBe('unknown');
    // The clinic's Stripe account of the previous test receives the payouts.
    expect(await apply(payout('po_cov_1', 'paid', true, null), 'stripe', verified('acct_cov_1'))).toBe('unknown');
    expect(await apply(payout('po_cov_2', 'processing', true), 'stripe', verified('acct_cov_1'))).toBe('applied');
    const list = await call<{ items: { amountCents: number; status: string; paidAt: string | null }[] }>(h, 'payments.payout.list', {}, tenant());
    expect(list.items[0]).toMatchObject({ amountCents: 7_000, status: 'processing', paidAt: null });
    await apply(payout('po_cov_2', 'paid', true), 'stripe', verified('acct_cov_1'));
    expect((await call<{ items: { status: string }[] }>(h, 'payments.payout.list', {}, tenant())).items[0]!.status).toBe('paid');
  });

  it('subscription events go to subscription billing’s listeners', async () => {
    expect(await apply({ kind: 'subscription', providerSubscriptionRef: 'sub_cov', status: 'active' })).toBe('applied');
    expect(await apply({ kind: 'subscription', providerSubscriptionRef: 'sub_nobody', status: 'active' })).toBe('unknown');
  });
});

describe('the webhook inbox', () => {
  it('refuses unknown providers, providers without credentials and a platform without a router', async () => {
    const body = Buffer.from('{"id":"evt_x","event":"PAYMENT_RECEIVED"}');
    await expectCode(receiveWebhook(h.services, 'paypal', body, {}), 'not_found');
    await withPayments(new PaymentsRouter({ publicUrl: 'https://app.test', asaas: SECRETS.asaas }, fake.fetch), () => expectCode(receiveWebhook(h.services, 'stripe', body, {}), 'payment_provider_not_connected'));
    await withPayments(new NotConnectedPaymentProvider(), () => expectCode(receiveWebhook(h.services, 'asaas', body, { 'asaas-access-token': SECRETS.asaas.webhookToken }), 'payment_provider_not_connected'));
  });

  it('marks ignored deliveries, skips finished ones and retries unknown ones a bounded number of times', async () => {
    expect(await processPaymentEvent(h.services, newId())).toBe('skipped');
    const ignored = await deliver([{ kind: 'ignored', reason: 'not ours' }]);
    expect(await eventRow(ignored)).toMatchObject({ status: 'ignored', attempts: 1 });
    expect(await processPaymentEvent(h.services, ignored)).toBe('skipped');
    const done = await deliver([{ kind: 'subscription', providerSubscriptionRef: 'sub_cov', status: 'active' }]);
    expect((await eventRow(done)).status).toBe('processed');
    expect(await processPaymentEvent(h.services, done)).toBe('skipped');
    // Unknown after five attempts: given up (ignored), with the reason kept.
    const unknown = await deliver([{ kind: 'subscription', providerSubscriptionRef: 'sub_nobody', status: 'active' }]);
    expect(await eventRow(unknown)).toMatchObject({ status: 'failed', lastError: 'no matching record' });
    await sys((tx) => tx.update(paymentEvents).set({ attempts: 5 }).where(eq(paymentEvents.id, unknown)));
    const spy = vi.spyOn(gw('asaas'), 'normalizeEvent').mockReturnValue([{ kind: 'subscription', providerSubscriptionRef: 'sub_nobody', status: 'active' }]);
    try {
      expect(await processPaymentEvent(h.services, unknown)).toBe('ignored');
    } finally {
      spy.mockRestore();
    }
    expect(await eventRow(unknown)).toMatchObject({ status: 'ignored', attempts: 6 });
  });

  it('a delivery that cannot be processed is kept as failed with the error', async () => {
    const thrown = await deliver({ throws: new Error('provider payload changed') });
    expect(await eventRow(thrown)).toMatchObject({ status: 'failed', lastError: 'provider payload changed', attempts: 1 });
    const odd = await deliver({ throws: 'plain failure' });
    expect(await eventRow(odd)).toMatchObject({ status: 'failed', lastError: 'plain failure' });
    // The retry job picks both up once they are old enough; now they process.
    await sys((tx) => tx.update(paymentEvents).set({ receivedAt: sql`now() - interval '5 minutes'` }).where(sql`${paymentEvents.id} in (${thrown}, ${odd})`));
    const spy = vi.spyOn(gw('asaas'), 'normalizeEvent').mockReturnValue([{ kind: 'ignored', reason: 'fixed' }]);
    try {
      const r = await retryPaymentEvents(h.services);
      expect(r.processed).toBeGreaterThanOrEqual(2);
    } finally {
      spy.mockRestore();
    }
    expect((await eventRow(thrown)).status).toBe('ignored');
    expect((await eventRow(odd)).status).toBe('ignored');
  });
});

describe('reconciliation, account sync and payouts (worker jobs)', () => {
  it('expires stale charges even when the provider is unreachable, and records failures', async () => {
    const past = new Date(h.services.now().getTime() - 60_000);
    const stale = { lastSyncedAt: new Date(h.services.now().getTime() - 3_600_000) };
    // A provider without credentials here: not refreshed, and the cancellation fails, but our record closes.
    const offline = await insertCharge({ provider: 'pagarme', providerChargeRef: 'or_offline', expiresAt: past, ...stale });
    // No provider ref at all: closed here only.
    const local = await insertCharge({ expiresAt: past, ...stale });
    // Nothing to change.
    const quiet = await insertCharge(stale);
    const boom = await insertCharge({ providerChargeRef: 'pay_boom', ...stale });
    const odd = await insertCharge({ providerChargeRef: 'pay_odd', ...stale });
    const original = gw('asaas').getCharge.bind(gw('asaas'));
    const spy = vi.spyOn(gw('asaas'), 'getCharge').mockImplementation((account, ref) => {
      if (ref === 'pay_boom') return Promise.reject(new Error('timeout'));
      // A client library that rejects with a bare string (not an Error) must still be recorded.
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      if (ref === 'pay_odd') return Promise.reject('connection reset');
      return original(account, ref);
    });
    const offlineSpy = vi.spyOn(gw('pagarme'), 'configured').mockReturnValue(false);
    let run: Awaited<ReturnType<typeof reconcileCharges>>;
    try {
      run = await reconcileCharges(h.services);
    } finally {
      spy.mockRestore();
      offlineSpy.mockRestore();
    }
    expect((await chargeRow(offline.id)).status).toBe('expired');
    expect((await chargeRow(local.id)).status).toBe('expired');
    expect((await chargeRow(quiet.id)).status).toBe('pending');
    expect(run.failed).toBeGreaterThanOrEqual(2);
    const [rec] = await sys((tx) => tx.execute<{ corrections: { chargeId: string; error?: string; to?: string }[] }>(sql`select corrections from payment_reconciliation_runs where id = ${run.runId}`)).then((r) => r.rows);
    expect(rec!.corrections).toEqual(
      expect.arrayContaining([
        { chargeId: boom.id, error: 'timeout' },
        { chargeId: odd.id, error: 'connection reset' },
        { chargeId: offline.id, from: 'pending', to: 'expired' },
        { chargeId: local.id, from: 'pending', to: 'expired' },
      ]),
    );
  });

  it('syncs accounts: skips providers without credentials, refreshes tokens, survives failures', async () => {
    fake.state.stripeAccounts.set('acct_sync_ok', { id: 'acct_sync_ok', charges_enabled: true, payouts_enabled: false, details_submitted: true, requirements: { currently_due: ['external_account'], past_due: [] } });
    const stripeAcc = await insertAccount({ organizationId: await newOrg(), providerAccountRef: 'acct_sync_ok', status: 'onboarding', chargesEnabled: false });
    const pagarmeAcc = await insertAccount({ organizationId: await newOrg(), provider: 'pagarme', providerAccountRef: 're_sync', status: 'onboarding' });
    const mpAcc = await insertAccount({ organizationId: await newOrg(), provider: 'mercadopago', providerAccountRef: '987654321', status: 'active', credentialsExpiresAt: new Date(h.services.now().getTime() + 86_400_000) });
    const failing = await insertAccount({ organizationId: await newOrg(), providerAccountRef: 'acct_sync_fail', status: 'restricted' });
    const realGet = gw('stripe').getConnectedAccount!.bind(gw('stripe'));
    const get = vi.spyOn(gw('stripe'), 'getConnectedAccount').mockImplementation((ctx) => (ctx.kind === 'connected' && ctx.accountRef === 'acct_sync_fail' ? Promise.reject(new Error('gone')) : realGet(ctx)));
    const refresh = vi.spyOn(gw('mercadopago'), 'refreshCredentials').mockResolvedValue({ accountRef: '987654321', status: 'active' });
    const offline = vi.spyOn(gw('pagarme'), 'configured').mockReturnValue(false);
    let r: Awaited<ReturnType<typeof syncPaymentAccounts>>;
    try {
      r = await without(gw('mercadopago'), 'getConnectedAccount', () => syncPaymentAccounts(h.services));
    } finally {
      get.mockRestore();
      refresh.mockRestore();
      offline.mockRestore();
    }
    expect(r.failed).toBeGreaterThanOrEqual(1);
    expect(r.refreshed).toBeGreaterThanOrEqual(1);
    const rows = Object.fromEntries((await sys((tx) => tx.select().from(paymentAccounts))).map((a) => [a.id, a]));
    expect(rows[stripeAcc.id]).toMatchObject({ status: 'restricted', chargesEnabled: true, requirements: ['external_account'] });
    expect(rows[pagarmeAcc.id]!.lastSyncedAt).toBeNull();
    expect(rows[mpAcc.id]).toMatchObject({ credentialsCiphertext: null, credentialsExpiresAt: null });
    expect(rows[failing.id]!.status).toBe('restricted');
  });

  it('sends payouts through the provider, and records what the provider says', async () => {
    const stripe = await insertPayout({ provider: 'stripe', method: 'connected_account', currency: 'BRL' });
    expect(await sendPayout(h.services, stripe.id, { kind: 'connected_account', accountRef: 'acct_partner' })).toBe('paid');
    const sent = await payoutRow(stripe.id);
    expect(sent.status).toBe('paid');
    expect(sent.paidAt).not.toBeNull();
    // Pagar.me cannot send payouts: refused, nothing changes.
    const pg = await insertPayout({ provider: 'pagarme' });
    await expectCode(sendPayout(h.services, pg.id, { kind: 'pix', key: 'a@b.com', keyType: 'email' }), 'provider_unavailable');
    expect((await payoutRow(pg.id)).status).toBe('approved');
    const spy = vi.spyOn(gw('asaas'), 'createPayout');
    try {
      const canceled = await insertPayout();
      spy.mockResolvedValueOnce({ providerPayoutRef: 'tra_cancel', status: 'canceled', failureReason: 'recusado pelo banco' });
      expect(await sendPayout(h.services, canceled.id, { kind: 'pix', key: 'a@b.com', keyType: 'email' })).toBe('failed');
      expect(await payoutRow(canceled.id)).toMatchObject({ status: 'canceled', failureReason: 'recusado pelo banco', paidAt: null });
      const coded = await insertPayout();
      spy.mockRejectedValueOnce(new AppError('payment_provider_error'));
      expect(await sendPayout(h.services, coded.id, { kind: 'pix', key: 'a@b.com', keyType: 'email' })).toBe('failed');
      expect(await payoutRow(coded.id)).toMatchObject({ status: 'failed', failureReason: 'payment_provider_error' });
      const plain = await insertPayout();
      spy.mockRejectedValueOnce(new Error('socket hang up'));
      expect(await sendPayout(h.services, plain.id, { kind: 'pix', key: 'a@b.com', keyType: 'email' })).toBe('failed');
      expect((await payoutRow(plain.id)).failureReason).toBe('socket hang up');
      const weird = await insertPayout();
      spy.mockRejectedValueOnce('bank offline');
      expect(await sendPayout(h.services, weird.id, { kind: 'pix', key: 'a@b.com', keyType: 'email' })).toBe('failed');
      expect((await payoutRow(weird.id)).failureReason).toBe('bank offline');
    } finally {
      spy.mockRestore();
    }
  });
});
