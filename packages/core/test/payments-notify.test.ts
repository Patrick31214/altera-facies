import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { newId, paymentAccounts, paymentCharges, paymentPayouts, withContext, type Tx } from '@af/db';
import { AppError, PaymentsRouter, bindNetworkNotifier, type NetworkNotification, type NormalizedEvent, type VerifiedEvent } from '../src/index';
import { chargeNotice } from '../src/payments/notify';
import { applyChargeSnapshot, applyEvent, sendPayout, syncPaymentAccounts } from '../src/payments/service';
import { FakeProviders, SECRETS } from './fake-providers';
import { STRONG_PASSWORD, call, createHarness, makeFounder, signIn, type Harness, type Session } from './harness';

/**
 * Payment notifications: every charge outcome the clinic must hear about (paid, failed, refunded,
 * disputed, dispute won or lost), the receiving account changing status, and failed payouts (the
 * clinic's incoming ones, the platform's outgoing ones to the Founder), each with its deep link.
 */
let h: Harness;
let founder: Session;
let owner: Session;
let orgId: string;
const fake = new FakeProviders();
const sent: NetworkNotification[] = [];

const sys = <T>(fn: (tx: Tx) => Promise<T>) => withContext(h.services.db, { scope: 'system' }, fn);
const verified = (accountRef: string | null = null): VerifiedEvent => ({ provider: 'stripe', eventRef: newId(), type: 'TEST', accountRef, payload: {} });
const apply = (event: NormalizedEvent, v: VerifiedEvent = verified()) => sys((tx) => applyEvent(tx, h.services, 'stripe', event, v));
const kinds = (link: string) => sent.filter((n) => n.link === link).map((n) => n.kind);

async function insertCharge(values: Partial<typeof paymentCharges.$inferInsert> = {}) {
  const id = newId();
  const [row] = await sys((tx) =>
    tx
      .insert(paymentCharges)
      .values({ id, organizationId: orgId, purpose: 'patient', provider: 'stripe', amountCents: 25_000, currency: 'BRL', methods: ['card'], status: 'pending', description: 'Toxina botulínica', linkToken: `tok_${id.replace(/-/g, '')}`, expiresAt: new Date(Date.now() + 86_400_000), idempotencyKey: `n:${id}`, ...values })
      .returning(),
  );
  return row!;
}

const snap = (c: typeof paymentCharges.$inferSelect, status: typeof c.status, refundedCents = 0) => sys((tx) => applyChargeSnapshot(tx, h.services, c, { providerChargeRef: c.providerChargeRef ?? `pi_${c.id}`, status, amountCents: c.amountCents, refundedCents, currency: c.currency }));
const fresh = async (id: string) => (await sys((tx) => tx.select().from(paymentCharges).where(eq(paymentCharges.id, id))))[0]!;

beforeAll(async () => {
  h = await createHarness('paynotify');
  Object.assign(h.services, { payments: new PaymentsRouter({ ...SECRETS, publicUrl: 'https://app.test' }, fake.fetch) });
  bindNetworkNotifier((_tx, _s, n) => Promise.resolve(void sent.push(n)));
  founder = await makeFounder(h);
  const o = await call<{ organizationId: string; ownerInvitationLink: string }>(h, 'platform.organization.create', { name: 'Clínica Aviso', clinics: [{ name: 'Aviso Centro' }], owner: { email: 'owner@aviso.test', displayName: 'Owner' } }, { session: founder });
  orgId = o.organizationId;
  await call(h, 'auth.invitation.accept', { token: /convite\/([\w-]+)/.exec(o.ownerInvitationLink)![1]!, displayName: 'Owner Aviso', password: STRONG_PASSWORD });
  owner = await signIn(h, 'owner@aviso.test');
});
afterAll(() => h.close());

describe('charge notifications', () => {
  it('tells the clinic when a patient pays, a payment fails or is refunded, with the charge link', async () => {
    const paid = await insertCharge();
    await snap(paid, 'paid');
    const link = `/financeiro/recebimentos/cobrancas/${paid.id}`;
    expect(kinds(link)).toEqual(['payment.paid']);
    const n = sent.find((x) => x.link === link)!;
    expect(n).toMatchObject({ category: 'payments', organizationId: orgId });
    expect(n.userIds).toContain(owner.userId);
    expect(n.body['pt-BR']).toContain('R$');
    await snap(await fresh(paid.id), 'partially_refunded', 5_000);
    await snap(await fresh(paid.id), 'refunded', 25_000);
    expect(kinds(link)).toEqual(['payment.paid', 'payment.partially_refunded', 'payment.refunded']);

    const failed = await insertCharge();
    await snap(failed, 'failed');
    expect(kinds(`/financeiro/recebimentos/cobrancas/${failed.id}`)).toEqual(['payment.failed']);

    // A move nobody acts on (processing) and the subscription's own charges notify nothing here.
    const quiet = await insertCharge();
    await snap(quiet, 'processing');
    const sub = await insertCharge({ purpose: 'subscription' });
    await snap(sub, 'paid');
    expect(kinds(`/financeiro/recebimentos/cobrancas/${quiet.id}`)).toEqual([]);
    expect(kinds(`/financeiro/recebimentos/cobrancas/${sub.id}`)).toEqual([]);
  });

  it('disputes: opened for those who answer them, then won or lost', async () => {
    const dispute = (ref: string, status: 'needs_response' | 'won' | 'lost', charge: string): NormalizedEvent => ({ kind: 'dispute', providerChargeRef: charge, providerDisputeRef: ref, status, amountCents: 25_000, currency: 'BRL', reason: 'fraudulent', evidenceDueBy: null });
    const a = await insertCharge({ status: 'paid', providerChargeRef: 'pi_n_a', paidAt: new Date() });
    await apply(dispute('dp_n_a', 'needs_response', 'pi_n_a'));
    await apply(dispute('dp_n_a', 'won', 'pi_n_a'));
    expect(kinds(`/financeiro/recebimentos/cobrancas/${a.id}`)).toEqual(['payment.disputed', 'payment.dispute_won']);
    const b = await insertCharge({ status: 'paid', providerChargeRef: 'pi_n_b', paidAt: new Date() });
    await apply(dispute('dp_n_b', 'needs_response', 'pi_n_b'));
    await apply(dispute('dp_n_b', 'lost', 'pi_n_b'));
    expect(kinds(`/financeiro/recebimentos/cobrancas/${b.id}`)).toEqual(['payment.disputed', 'payment.dispute_lost']);
  });

  it('decides the notice from the purpose, organization and status alone', () => {
    const base = { purpose: 'patient', organizationId: 'org', amountCents: 100, refundedCents: 0, currency: 'BRL', description: 'x' } as typeof paymentCharges.$inferSelect;
    expect(chargeNotice({ ...base, status: 'canceled' }, 'pending')).toBeNull();
    expect(chargeNotice({ ...base, status: 'paid' }, 'disputed')?.kind).toBe('payment.dispute_won');
    expect(chargeNotice({ ...base, status: 'partially_refunded' }, 'disputed')?.kind).toBe('payment.dispute_lost');
    expect(chargeNotice({ ...base, status: 'disputed' }, 'paid')?.permission).toBe('payments.dispute.manage');
  });
});

describe('account and payout notifications', () => {
  it('the receiving account becoming active, then restricted, reaches its managers once per change', async () => {
    fake.state.stripeAccounts.set('acct_n_1', { id: 'acct_n_1', charges_enabled: true, payouts_enabled: true, details_submitted: true, requirements: { currently_due: [], past_due: [] } });
    await sys((tx) => tx.insert(paymentAccounts).values({ id: newId(), ownerType: 'organization', organizationId: orgId, provider: 'stripe', countryCode: 'BR', currency: 'BRL', status: 'onboarding', chargesEnabled: false, providerAccountRef: 'acct_n_1' }));
    await apply({ kind: 'account', accountRef: 'acct_n_1' });
    await apply({ kind: 'account', accountRef: 'acct_n_1' });
    expect(kinds('/financeiro/recebimentos').filter((k) => k.startsWith('payment_account'))).toEqual(['payment_account.active']);
    fake.state.stripeAccounts.set('acct_n_1', { id: 'acct_n_1', charges_enabled: false, payouts_enabled: false, details_submitted: true, requirements: { currently_due: ['external_account'], past_due: [] } });
    await syncPaymentAccounts(h.services);
    await apply({ kind: 'account', accountRef: 'acct_n_1' });
    expect(kinds('/financeiro/recebimentos').filter((k) => k.startsWith('payment_account'))).toEqual(['payment_account.active', 'payment_account.attention']);
    expect(sent.find((n) => n.kind === 'payment_account.attention')!.userIds).toContain(owner.userId);
  });

  it('a clinic’s incoming payout that fails reaches the clinic', async () => {
    await apply({ kind: 'payout', providerPayoutRef: 'po_n_1', status: 'failed', amountCents: 9_000, currency: 'BRL', failureReason: 'conta encerrada', incoming: true }, verified('acct_n_1'));
    const n = sent.find((x) => x.kind === 'payout.failed' && x.organizationId === orgId)!;
    // Law 13: the notification opens that payout.
    const [po] = await sys((tx) => tx.select().from(paymentPayouts).where(eq(paymentPayouts.providerPayoutRef, 'po_n_1')));
    expect(n.link).toBe(`/financeiro/recebimentos/repasses/${po!.id}`);
    expect(n.body['pt-BR']).toContain('conta encerrada');
  });

  it('the platform’s outgoing payouts that fail reach the Founder with the payout link', async () => {
    const payout = async (values: Partial<typeof paymentPayouts.$inferInsert> = {}) => {
      const id = newId();
      const [row] = await sys((tx) => tx.insert(paymentPayouts).values({ id, direction: 'outgoing', beneficiaryType: 'partner', beneficiaryUserId: founder.userId, provider: 'asaas', amountCents: 5_000, currency: 'BRL', method: 'pix', status: 'approved', description: 'Repasse', idempotencyKey: `n:${id}`, ...values }).returning());
      return row!;
    };
    const viaEvent = await payout({ status: 'processing', providerPayoutRef: 'tr_n_1', provider: 'stripe' });
    await apply({ kind: 'payout', providerPayoutRef: 'tr_n_1', status: 'failed', amountCents: null, currency: null, failureReason: 'chave pix inválida', incoming: false });
    await apply({ kind: 'payout', providerPayoutRef: 'tr_n_1', status: 'failed', amountCents: null, currency: null, failureReason: 'chave pix inválida', incoming: false });
    expect(kinds(`/founder/afiliados/repasses/${viaEvent.id}`)).toEqual(['payout.failed']);
    expect(sent.find((x) => x.link === `/founder/afiliados/repasses/${viaEvent.id}`)!.userIds).toContain(founder.userId);

    const router = h.services.payments as PaymentsRouter;
    const spy = vi.spyOn(router.gateway('asaas')!, 'createPayout');
    try {
      const refused = await payout();
      spy.mockResolvedValueOnce({ providerPayoutRef: 'tra_n', status: 'canceled', failureReason: 'recusado' });
      await sendPayout(h.services, refused.id, { kind: 'pix', key: 'a@b.com', keyType: 'email' });
      const thrown = await payout();
      spy.mockRejectedValueOnce(new AppError('payment_provider_error'));
      await sendPayout(h.services, thrown.id, { kind: 'pix', key: 'a@b.com', keyType: 'email' });
      expect(kinds(`/founder/afiliados/repasses/${refused.id}`)).toEqual(['payout.failed']);
      expect(kinds(`/founder/afiliados/repasses/${thrown.id}`)).toEqual(['payout.failed']);
    } finally {
      spy.mockRestore();
    }
  });
});
