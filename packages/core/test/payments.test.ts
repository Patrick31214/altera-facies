import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId, paymentPayouts, withContext } from '@af/db';
import { PaymentsRouter, onChargeStatus, processPaymentEvent, receiveWebhook, reconcileCharges, retryPaymentEvents, sendPayout, syncPaymentAccounts, type ChargeChange } from '../src/index';
import { FakeProviders, SECRETS, mercadoPagoSignature, pagarmeSignature, stripeEvent, stripeSignature } from './fake-providers';
import { STRONG_PASSWORD, call, createHarness, expectCode, makeFounder, signIn, stepUp, type Harness, type Session } from './harness';

let h: Harness;
let founder: Session;
let owner: Session;
let orgId: string;
let clinicId: string;
const fake = new FakeProviders();
const changes: ChargeChange[] = [];

type Account = { id: string; provider: string; status: string; chargesEnabled: boolean; isDefault: boolean };
type Charge = { id: string; status: string; provider: string; amountCents: number; refundedCents: number; paymentUrl: string; checkoutUrl: string | null; pix: { copyPaste: string } | null; boleto: { url: string } | null; disputes: { id: string; status: string }[]; methods: string[] };

const tenant = () => ({ session: owner, tenant: { orgId } });
const webhook = async (provider: string, body: string, headers: Record<string, string>) => {
  const r = await receiveWebhook(h.services, provider, Buffer.from(body), headers);
  if (!r.duplicate) await processPaymentEvent(h.services, r.eventId);
  return r;
};

beforeAll(async () => {
  h = await createHarness('payments');
  Object.assign(h.services, { payments: new PaymentsRouter({ ...SECRETS, publicUrl: 'https://app.test' }, fake.fetch) });
  onChargeStatus('beauty_plan', (_tx, _s, change) => Promise.resolve(void changes.push(change)));
  founder = await makeFounder(h);
  const o = await call<{ organizationId: string; clinicIds: string[]; ownerInvitationLink: string }>(
    h,
    'platform.organization.create',
    { name: 'Clínica Aurora', cnpj: '11.222.333/0001-81', clinics: [{ name: 'Centro', city: 'São Paulo', region: 'SP' }], owner: { email: 'owner@aurora.com.br', displayName: 'Owner' } },
    { session: founder },
  );
  orgId = o.organizationId;
  clinicId = o.clinicIds[0]!;
  await call(h, 'auth.invitation.accept', { token: /convite\/([\w-]+)/.exec(o.ownerInvitationLink)![1]!, displayName: 'Owner Aurora', password: STRONG_PASSWORD });
  owner = await signIn(h, 'owner@aurora.com.br');
  await stepUp(h, owner);
});
afterAll(() => h.close());

describe('clinic receiving accounts', () => {
  it('lists the providers of the clinic’s country and requires an active account to charge', async () => {
    const r = await call<{ countryCode: string; available: { provider: string; configured: boolean }[]; accounts: Account[] }>(h, 'payments.account.list', {}, tenant());
    expect(r.countryCode).toBe('BR');
    expect(r.available.map((a) => a.provider)).toEqual(['asaas', 'pagarme', 'mercadopago', 'stripe']);
    expect(r.available.every((a) => a.configured)).toBe(true);
    await expectCode(call(h, 'payments.charge.create', { amountCents: 1000, description: 'Consulta', payer: { name: 'Ana' } }, tenant()), 'receiving_account_required');
  });

  it('onboards an Asaas sub-account (KYC at the provider) and activates it when verified', async () => {
    const r = await call<{ account: Account; nextUrl: string }>(h, 'payments.account.connect', { provider: 'asaas', email: 'financeiro@aurora.com.br' }, tenant());
    expect(r.account).toMatchObject({ provider: 'asaas', status: 'onboarding', isDefault: true, chargesEnabled: false });
    expect(r.nextUrl).toBe('https://sandbox.asaas.com/onboarding/doc1');
    const created = JSON.parse(fake.last('POST', /asaas\.com\/v3\/accounts$/)!.body!) as { cpfCnpj: string; webhooks: { url: string; authToken: string }[] };
    expect(created.cpfCnpj).toBe('11222333000181');
    expect(created.webhooks[0]).toMatchObject({ url: 'https://app.test/v1/webhooks/payments/asaas', authToken: SECRETS.asaas.webhookToken });
    // The sub-account API key is stored encrypted and never returned.
    const stored = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ c: string }>(sql`select credentials_ciphertext as c from payment_accounts where id = ${r.account.id}`));
    expect(stored.rows[0]?.c).toMatch(/^v1\./);
    expect(JSON.stringify(r)).not.toContain('$aact_sub_secret_key');
    await expectCode(call(h, 'payments.account.connect', { provider: 'asaas' }, tenant()), 'conflict');
    await expectCode(call(h, 'payments.charge.create', { amountCents: 1000, description: 'Consulta', payer: { name: 'Ana' } }, tenant()), 'receiving_account_required');
    fake.state.asaasAccountStatus = 'APPROVED';
    const refreshed = await call<Account>(h, 'payments.account.refresh', { accountId: r.account.id }, tenant());
    expect(refreshed).toMatchObject({ status: 'active', chargesEnabled: true });
    const link = await call<{ url: string }>(h, 'payments.account.onboarding_link', { accountId: r.account.id }, tenant());
    expect(link.url).toContain('onboarding');
  });
});

describe('patient charges, payment links, webhooks and refunds (Asaas)', () => {
  let charge: Charge;

  it('creates a charge with Pix and boleto for a patient, idempotently', async () => {
    const input = {
      amountCents: 50_000,
      description: 'Beauty Plan · etapa 1',
      payer: { partyType: 'patient', partyId: newId(), name: 'Ana Souza', email: 'ana@example.com', taxId: { type: 'br.cpf', value: '529.982.247-25' }, phone: '(11) 91234-5678' },
      methods: ['pix', 'boleto', 'card'],
      maxInstallments: 6,
      sourceType: 'beauty_plan',
      sourceId: newId(),
      idempotencyKey: 'plan-step-1',
    };
    charge = await call<Charge>(h, 'payments.charge.create', input, { session: owner, tenant: { orgId, clinicId } });
    expect(charge).toMatchObject({ provider: 'asaas', status: 'pending', amountCents: 50_000, methods: ['pix', 'boleto', 'card'] });
    expect(charge.paymentUrl).toMatch(/^http:\/\/localhost:3000\/pagar\/[\w-]{20,}$/);
    expect(charge.pix?.copyPaste).toContain('br.gov.bcb.pix');
    expect(charge.boleto?.url).toContain('asaas.com/b/pdf');
    const sent = JSON.parse(fake.last('POST', /asaas\.com\/v3\/payments$/)!.body!) as { value: number; externalReference: string; billingType: string };
    expect(sent).toMatchObject({ value: 500, externalReference: charge.id, billingType: 'UNDEFINED' });
    // The charge runs with the clinic sub-account's own key: patients pay the clinic directly.
    expect(fake.last('POST', /asaas\.com\/v3\/payments$/)!.headers.access_token).toBe('$aact_sub_secret_key');
    const again = await call<Charge>(h, 'payments.charge.create', input, { session: owner, tenant: { orgId, clinicId } });
    expect(again.id).toBe(charge.id);
    await expectCode(call(h, 'payments.charge.create', { ...input, idempotencyKey: undefined, payer: { ...input.payer, taxId: { type: 'br.cpf', value: '1' } } }, tenant()), 'validation_failed');
  });

  it('a payer without a tax ID gets an Asaas payment link that collects their data', async () => {
    const c = await call<Charge>(h, 'payments.charge.create', { amountCents: 12_345, description: 'Avaliação', payer: { name: 'Bia' } }, tenant());
    expect(c.checkoutUrl).toMatch(/asaas\.com\/c\//);
    expect(JSON.parse(fake.last('POST', /paymentLinks$/)!.body!)).toMatchObject({ value: 123.45, externalReference: c.id });
  });

  it('shows the public payment page without personal data', async () => {
    const token = charge.paymentUrl.split('/').pop()!;
    const page = await call<{ clinicName: string; amountCents: number; status: string; pix: unknown }>(h, 'public.payment_link.get', { token });
    expect(page).toMatchObject({ clinicName: 'Centro', amountCents: 50_000, status: 'pending' });
    expect(JSON.stringify(page)).not.toContain('Ana');
    await expectCode(call(h, 'public.payment_link.get', { token: 'x'.repeat(24) }), 'not_found');
  });

  it('applies verified webhooks once; forged ones are refused', async () => {
    const providerRef = [...fake.state.asaasPayments.values()].find((p) => p.externalReference === charge.id)!.id as string;
    fake.state.asaasPayments.get(providerRef)!.status = 'RECEIVED';
    const body = JSON.stringify({ id: 'evt_asaas_1', event: 'PAYMENT_RECEIVED', payment: { ...fake.state.asaasPayments.get(providerRef), paymentDate: '2026-11-30', billingType: 'PIX' } });
    await expectCode(receiveWebhook(h.services, 'asaas', Buffer.from(body), { 'asaas-access-token': 'wrong' }), 'webhook_invalid');
    const first = await webhook('asaas', body, { 'asaas-access-token': SECRETS.asaas.webhookToken });
    expect(first.duplicate).toBe(false);
    const paid = await call<Charge & { method: string; paidAt: string }>(h, 'payments.charge.get', { chargeId: charge.id }, tenant());
    expect(paid).toMatchObject({ status: 'paid', method: 'pix' });
    expect(changes.find((c) => c.charge.id === charge.id && c.charge.status === 'paid')?.previousStatus).toBe('pending');
    const again = await webhook('asaas', body, { 'asaas-access-token': SECRETS.asaas.webhookToken });
    expect(again).toEqual({ eventId: first.eventId, duplicate: true });
    // The payload is stored encrypted.
    const ev = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ p: string; status: string }>(sql`select payload_ciphertext as p, status from payment_events where id = ${first.eventId}`));
    expect(ev.rows[0]).toMatchObject({ status: 'processed' });
    expect(ev.rows[0]!.p).not.toContain('PAYMENT_RECEIVED');
  });

  it('refunds partially, then fully; never more than was paid', async () => {
    await expectCode(call(h, 'payments.charge.refund', { chargeId: charge.id, amountCents: 60_000, reason: 'erro de valor' }, tenant()), 'refund_not_allowed');
    const part = await call<Charge>(h, 'payments.charge.refund', { chargeId: charge.id, amountCents: 10_000, reason: 'desconto combinado' }, tenant());
    expect(part).toMatchObject({ status: 'partially_refunded', refundedCents: 10_000 });
    const rest = await call<Charge>(h, 'payments.charge.refund', { chargeId: charge.id, reason: 'procedimento cancelado' }, tenant());
    expect(rest).toMatchObject({ status: 'refunded', refundedCents: 50_000 });
    await expectCode(call(h, 'payments.charge.refund', { chargeId: charge.id, reason: 'de novo' }, tenant()), 'refund_not_allowed');
  });

  it('cancels unpaid charges and refuses to disconnect an account with open charges', async () => {
    const c = await call<Charge>(h, 'payments.charge.create', { amountCents: 9_900, description: 'Retorno', payer: { name: 'Caio', taxId: { type: 'br.cpf', value: '52998224725' } } }, tenant());
    const accounts = await call<{ accounts: Account[] }>(h, 'payments.account.list', {}, tenant());
    const asaas = accounts.accounts.find((a) => a.provider === 'asaas')!;
    await expectCode(call(h, 'payments.account.disconnect', { accountId: asaas.id, reason: 'trocar de banco' }, tenant()), 'conflict');
    const canceled = await call<Charge>(h, 'payments.charge.cancel', { chargeId: c.id, reason: 'paciente desistiu' }, tenant());
    expect(canceled.status).toBe('canceled');
    expect(fake.last('DELETE', /asaas\.com\/v3\/payments\//)).toBeTruthy();
    await expectCode(call(h, 'payments.charge.cancel', { chargeId: c.id, reason: 'de novo' }, tenant()), 'invalid_state');
  });

  it('turns a provider outage into a retryable error', async () => {
    fake.failNext = 503;
    await expectCode(call(h, 'payments.charge.create', { amountCents: 1_000, description: 'Teste', payer: { name: 'Davi', taxId: { type: 'br.cpf', value: '52998224725' } } }, tenant()), 'payment_provider_error');
  });
});

describe('Stripe Connect: charges, disputes and payouts', () => {
  let account: Account;
  let charge: Charge;

  it('onboards through Stripe’s hosted KYC and charges on the connected account with the platform fee', async () => {
    const r = await call<{ account: Account; nextUrl: string }>(h, 'payments.account.connect', { provider: 'stripe' }, tenant());
    account = r.account;
    expect(r.nextUrl).toMatch(/^https:\/\/connect\.stripe\.com\//);
    const acct = [...fake.state.stripeAccounts.values()][0]!;
    Object.assign(acct, { charges_enabled: true, payouts_enabled: true, details_submitted: true, requirements: { currently_due: [], past_due: [] } });
    // account.updated arrives on the Connect endpoint (signed with its own secret).
    const body = stripeEvent('account.updated', acct, { account: acct.id });
    await webhook('stripe', body, { 'stripe-signature': stripeSignature(body, SECRETS.stripe.connectWebhookSecret) });
    const list = await call<{ accounts: Account[] }>(h, 'payments.account.list', {}, tenant());
    expect(list.accounts.find((a) => a.id === account.id)).toMatchObject({ status: 'active', chargesEnabled: true, isDefault: false });
    await call(h, 'payments.account.set_default', { accountId: account.id }, tenant());
    charge = await call<Charge>(h, 'payments.charge.create', { amountCents: 80_000, description: 'Toxina', payer: { name: 'Eva', email: 'eva@example.com' }, methods: ['card', 'pix'] }, tenant());
    expect(charge).toMatchObject({ provider: 'stripe', status: 'pending' });
    const req = fake.last('POST', /checkout\/sessions$/)!;
    expect(req.headers['stripe-account']).toBe(acct.id);
    expect(req.headers['idempotency-key']).toBe(`charge:${charge.id}`);
    expect(decodeURIComponent(req.body!)).toContain('payment_method_types[1]=pix');
  });

  it('completes the checkout from the signed event; rejects bad signatures and stale timestamps', async () => {
    const session = [...fake.state.stripeSessions.values()].find((s) => s.client_reference_id === charge.id)!;
    fake.state.stripeIntents.set('pi_test_1', { id: 'pi_test_1', status: 'succeeded', amount: 80_000, currency: 'brl', metadata: { af_reference: charge.id }, latest_charge: { amount_refunded: 0, created: 1_800_000_000, payment_method_details: { type: 'card' } } });
    const body = stripeEvent('checkout.session.completed', { ...session, payment_intent: 'pi_test_1', payment_status: 'paid', status: 'complete' });
    await expectCode(receiveWebhook(h.services, 'stripe', Buffer.from(body), { 'stripe-signature': stripeSignature(body, 'whsec_wrong') }), 'webhook_invalid');
    await expectCode(receiveWebhook(h.services, 'stripe', Buffer.from(body), { 'stripe-signature': stripeSignature(body, undefined, 1_000_000) }), 'webhook_invalid');
    await webhook('stripe', body, { 'stripe-signature': stripeSignature(body) });
    const paid = await call<Charge>(h, 'payments.charge.refresh', { chargeId: charge.id }, tenant());
    expect(paid.status).toBe('paid');
  });

  it('records a dispute, sends the clinic’s evidence and closes it', async () => {
    const dispute = { id: 'dp_1', object: 'dispute', payment_intent: 'pi_test_1', amount: 80_000, currency: 'brl', reason: 'fraudulent', status: 'needs_response', evidence_details: { due_by: 1_900_000_000 } };
    const opened = stripeEvent('charge.dispute.created', dispute);
    await webhook('stripe', opened, { 'stripe-signature': stripeSignature(opened) });
    const disputed = await call<Charge>(h, 'payments.charge.get', { chargeId: charge.id }, tenant());
    expect(disputed.status).toBe('disputed');
    const d = disputed.disputes[0]!;
    expect(d.status).toBe('needs_response');
    await call(h, 'payments.dispute.respond', { disputeId: d.id, evidence: 'Procedimento realizado em 20/11, termo assinado pela paciente.' }, tenant());
    expect(decodeURIComponent(fake.last('POST', /disputes\/dp_1$/)!.body!)).toContain('evidence[uncategorized_text]=Procedimento');
    const won = stripeEvent('charge.dispute.closed', { ...dispute, status: 'won' });
    await webhook('stripe', won, { 'stripe-signature': stripeSignature(won) });
    const back = await call<Charge>(h, 'payments.charge.get', { chargeId: charge.id }, tenant());
    expect(back.status).toBe('paid');
    expect(back.disputes[0]!.status).toBe('won');
    const open = await call<{ items: unknown[] }>(h, 'payments.dispute.list', { open: true }, tenant());
    expect(open.items).toHaveLength(0);
  });

  it('records the clinic’s incoming payouts from the provider', async () => {
    const acct = [...fake.state.stripeAccounts.values()][0]!;
    const body = stripeEvent('payout.paid', { id: 'po_1', amount: 75_000, currency: 'brl' }, { account: acct.id });
    await webhook('stripe', body, { 'stripe-signature': stripeSignature(body, SECRETS.stripe.connectWebhookSecret) });
    const p = await call<{ items: { amountCents: number; status: string }[] }>(h, 'payments.payout.list', {}, tenant());
    expect(p.items[0]).toMatchObject({ amountCents: 75_000, status: 'paid' });
  });
});

describe('Pagar.me recipients and Mercado Pago sellers', () => {
  it('opens a Pagar.me recipient with KYC and charges with a split to the clinic', async () => {
    const extra = {
      bankAccount: { holderName: 'Clinica Aurora Ltda', holderDocument: '11222333000181', bank: '341', branchNumber: '1234', accountNumber: '12345', accountCheckDigit: '6', type: 'checking' },
      representative: { name: 'Marina Alves', document: '52998224725', email: 'marina@aurora.com.br', birthdate: '10/05/1985', monthlyIncome: 2_000_000, occupation: 'Dentista', phone: '+5511912345678' },
      annualRevenue: 120_000_000,
    };
    await expectCode(call(h, 'payments.account.connect', { provider: 'pagarme' }, tenant()), 'validation_failed');
    const r = await call<{ account: Account; nextUrl: string }>(h, 'payments.account.connect', { provider: 'pagarme', email: 'fin@aurora.com.br', pagarme: extra }, tenant());
    expect(r.nextUrl).toBe('https://pagar.me/kyc/abc');
    const recipient = [...fake.state.pagarmeRecipients.values()][0]!;
    recipient.status = 'active';
    recipient.kyc_details = { status: 'approved' };
    const body = JSON.stringify({ id: 'hook_r1', type: 'recipient.updated', data: { id: recipient.id } });
    await webhook('pagarme', body, { 'x-hub-signature': pagarmeSignature(body) });
    const c = await call<Charge>(h, 'payments.charge.create', { amountCents: 30_000, description: 'Preenchimento', payer: { name: 'Fabi', email: 'f@example.com' }, accountId: r.account.id }, tenant());
    expect(c.checkoutUrl).toContain('payment-link.pagar.me');
    const order = JSON.parse(fake.last('POST', /pagar\.me\/core\/v5\/orders$/)!.body!) as { payments: { split: { recipient_id: string; amount: number; type: string }[] }[] };
    expect(order.payments[0]!.split).toEqual([expect.objectContaining({ recipient_id: recipient.id, amount: 100, type: 'percentage' })]);
    // order.paid: the notification is confirmed by re-reading the order.
    const o = [...fake.state.pagarmeOrders.values()].find((x) => x.code === c.id)!;
    o.status = 'paid';
    (o.charges as Record<string, unknown>[])[0]!.status = 'paid';
    (o.charges as Record<string, unknown>[])[0]!.payment_method = 'pix';
    const paid = JSON.stringify({ id: 'hook_o1', type: 'order.paid', data: { id: o.id, code: c.id } });
    await expectCode(receiveWebhook(h.services, 'pagarme', Buffer.from(paid), { 'x-hub-signature': 'sha1=bad' }), 'webhook_invalid');
    await webhook('pagarme', paid, { 'x-hub-signature': pagarmeSignature(paid) });
    expect((await call<Charge>(h, 'payments.charge.get', { chargeId: c.id }, tenant())).status).toBe('paid');
  });

  it('connects a Mercado Pago seller by OAuth and confirms payments with the seller’s token', async () => {
    const r = await call<{ account: Account; nextUrl: string }>(h, 'payments.account.connect', { provider: 'mercadopago' }, tenant());
    expect(r.account.status).toBe('pending');
    const url = new URL(r.nextUrl);
    expect(url.host).toBe('auth.mercadopago.com.br');
    const state = url.searchParams.get('state')!;
    await expectCode(call(h, 'payments.account.oauth_complete', { code: 'TG-code', state: 'x'.repeat(32) }, tenant()), 'token_invalid');
    const active = await call<Account>(h, 'payments.account.oauth_complete', { code: 'TG-code', state }, tenant());
    expect(active).toMatchObject({ status: 'active', chargesEnabled: true });
    await expectCode(call(h, 'payments.account.oauth_complete', { code: 'TG-code', state }, tenant()), 'token_invalid');
    const c = await call<Charge>(h, 'payments.charge.create', { amountCents: 15_050, description: 'Sessão', payer: { name: 'Gil', email: 'g@example.com' }, accountId: active.id }, tenant());
    expect(fake.last('POST', /checkout\/preferences$/)!.headers.authorization).toBe('Bearer APP_USR-seller-token');
    expect(JSON.parse(fake.last('POST', /checkout\/preferences$/)!.body!).items[0].unit_price).toBe(150.5);
    fake.state.mpPayments.set('5550001', { id: 5550001, status: 'approved', transaction_amount: 150.5, currency_id: 'BRL', external_reference: c.id, payment_type_id: 'credit_card', installments: 3, date_approved: '2026-11-30T10:00:00.000-03:00' });
    const body = JSON.stringify({ id: 12345, type: 'payment', action: 'payment.updated', user_id: 987654321, data: { id: '5550001' } });
    await expectCode(receiveWebhook(h.services, 'mercadopago', Buffer.from(body), { 'x-signature': 'ts=1,v1=bad', 'x-request-id': 'req-1' }), 'webhook_invalid');
    await webhook('mercadopago', body, { 'x-signature': mercadoPagoSignature('5550001', 'req-1'), 'x-request-id': 'req-1' });
    const paid = await call<Charge & { installments: number }>(h, 'payments.charge.get', { chargeId: c.id }, tenant());
    expect(paid).toMatchObject({ status: 'paid', installments: 3 });
    const refunded = await call<Charge>(h, 'payments.charge.refund', { chargeId: c.id, amountCents: 5_050, reason: 'ajuste' }, tenant());
    expect(refunded.status).toBe('partially_refunded');
  });
});

describe('reconciliation, account sync, retries and payouts', () => {
  it('corrects charges the notifications missed and expires the stale ones', async () => {
    const accounts = await call<{ accounts: Account[] }>(h, 'payments.account.list', {}, tenant());
    const asaas = accounts.accounts.find((a) => a.provider === 'asaas')!;
    await call(h, 'payments.account.set_default', { accountId: asaas.id }, tenant());
    const missed = await call<Charge>(h, 'payments.charge.create', { amountCents: 7_700, description: 'Missed', payer: { name: 'Hugo', taxId: { type: 'br.cpf', value: '52998224725' } } }, tenant());
    const stale = await call<Charge>(h, 'payments.charge.create', { amountCents: 6_600, description: 'Stale', payer: { name: 'Iara', taxId: { type: 'br.cpf', value: '52998224725' } } }, tenant());
    [...fake.state.asaasPayments.values()].find((p) => p.externalReference === missed.id)!.status = 'CONFIRMED';
    await withContext(h.services.db, { scope: 'system' }, (tx) =>
      tx.execute(sql`update payment_charges set last_synced_at = now() - interval '1 hour', expires_at = case when id = ${stale.id} then now() - interval '1 minute' else expires_at end where id in (${missed.id}, ${stale.id})`),
    );
    const run = await reconcileCharges(h.services);
    expect(run.corrected).toBeGreaterThanOrEqual(2);
    expect((await call<Charge>(h, 'payments.charge.get', { chargeId: missed.id }, tenant())).status).toBe('paid');
    expect((await call<Charge>(h, 'payments.charge.get', { chargeId: stale.id }, tenant())).status).toBe('expired');
    const overview = await call<{ lastReconciliation: { corrected: number }; providers: { configured: boolean }[]; volume30d: { currency: string }[] }>(h, 'platform.payment.overview', {}, { session: founder });
    expect(overview.lastReconciliation.corrected).toBe(run.corrected);
    expect(overview.providers.every((p) => p.configured)).toBe(true);
    expect(overview.volume30d[0]!.currency).toBe('BRL');
  });

  it('retries notifications that arrived before our records, and the Founder can replay them', async () => {
    const body = JSON.stringify({ id: 'evt_asaas_unknown', event: 'PAYMENT_RECEIVED', payment: { id: 'pay_999999', status: 'RECEIVED', value: 10 } });
    const r = await receiveWebhook(h.services, 'asaas', Buffer.from(body), { 'asaas-access-token': SECRETS.asaas.webhookToken });
    expect(await processPaymentEvent(h.services, r.eventId)).toBe('failed');
    const events = await call<{ items: { id: string; status: string }[] }>(h, 'platform.payment.events', { status: 'failed' }, { session: founder });
    expect(events.items.map((e) => e.id)).toContain(r.eventId);
    h.advance(60_000);
    expect(await retryPaymentEvents(h.services)).toMatchObject({ failed: 1 });
    const replay = await call<{ status: string }>(h, 'platform.payment.event_replay', { eventId: r.eventId }, { session: founder });
    expect(replay.status).toBe('queued');
  });

  it('syncs accounts and refreshes OAuth tokens before they expire', async () => {
    await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute(sql`update payment_accounts set credentials_expires_at = now() + interval '1 day' where provider = 'mercadopago'`));
    const r = await syncPaymentAccounts(h.services);
    expect(r.refreshed).toBe(1);
    expect(r.synced).toBeGreaterThanOrEqual(1);
  });

  it('sends an approved Pix payout and settles it from the provider’s notification', async () => {
    const id = newId();
    await withContext(h.services.db, { scope: 'system' }, (tx) =>
      tx.insert(paymentPayouts).values({ id, direction: 'outgoing', beneficiaryType: 'partner', beneficiaryUserId: founder.userId, provider: 'asaas', amountCents: 25_000, currency: 'BRL', method: 'pix', status: 'approved', description: 'Comissões de novembro', idempotencyKey: `test:${id}` }),
    );
    expect(await sendPayout(h.services, id, { kind: 'pix', key: 'parceiro@example.com', keyType: 'email' })).toBe('processing');
    expect(JSON.parse(fake.last('POST', /transfers$/)!.body!)).toMatchObject({ value: 250, operationType: 'PIX', pixAddressKeyType: 'EMAIL' });
    expect(await sendPayout(h.services, id, { kind: 'pix', key: 'x', keyType: 'email' })).toBe('skipped');
    const [row] = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.select().from(paymentPayouts).where(sql`id = ${id}`));
    const body = JSON.stringify({ id: 'evt_tr_1', event: 'TRANSFER_DONE', transfer: { id: row!.providerPayoutRef, status: 'DONE', value: 250 } });
    await webhook('asaas', body, { 'asaas-access-token': SECRETS.asaas.webhookToken });
    const [paid] = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.select().from(paymentPayouts).where(sql`id = ${id}`));
    expect(paid).toMatchObject({ status: 'paid' });
  });

  it('is permission-gated and tenant-isolated', async () => {
    await expectCode(call(h, 'platform.payment.overview', {}, { session: owner }), 'permission_denied');
    const list = await call<{ items: Charge[] }>(h, 'platform.payment.charges', { organizationId: orgId, limit: 2 }, { session: founder });
    expect(list.items).toHaveLength(2);
    const other = await call<{ organizationId: string }>(h, 'platform.organization.create', { name: 'Outra', clinics: [{ name: 'Outra' }], owner: { email: 'o@outra.com', displayName: 'Outro' } }, { session: founder });
    const mine = list.items[0]!;
    // The founder holds everything; isolation is checked through the tenant context of another organization.
    await expectCode(call(h, 'payments.charge.get', { chargeId: mine.id }, { session: founder, tenant: { orgId: other.organizationId } }), 'not_found');
  });
});
