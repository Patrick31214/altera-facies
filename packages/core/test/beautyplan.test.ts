import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { beautyPlans, clinics, documents, documentSigningRequests, notifications, paymentCharges, withContext, type Tx } from '@af/db';
import { applyChargeSnapshot, expireBeautyPlans, PaymentsRouter, registerPatientMessenger, type PatientMessage } from '../src/index';
import { configureDocuments } from '../src/domain/documents/config';
import { clinicFixture, type ClinicFixture } from './clinic-fixture';
import { sealP12 } from './documents-pki';
import { FakeProviders, SECRETS } from './fake-providers';
import { auditCount, call, createHarness, expectCode, type Harness, type Session } from './harness';
import { asPatient, invitedAndSignedIn, portalPatient, type PortalClient } from './portal-fixture';

/**
 * Beauty Plan end to end: drafting, sending (WhatsApp, e-mail, portal), the patient's link with
 * the one-time code, acceptance by e-signature, payment options and charges (idempotent, credit
 * across versions), status sync from the payment provider, versioning, progress through sessions,
 * expiry, permissions and isolation between clinics and patients.
 */
let h: Harness;
let c: ClinicFixture;
let other: ClinicFixture;
let pro: Session;
let pro2: Session;
let rec: Session;
let fin: Session;
let patientId: string;
let toxin: string;
const fake = new FakeProviders();
const sent: PatientMessage[] = [];
const SEAL = sealP12('selo-plano');

type Money = { amountCents: number; currency: string };
type Plan = { id: string; status: string; version: number; acceptedVersion: number | null; items: { id: string; title: string }[]; payment: { status: string; option: string | null; paid: Money; refunded: Money; target: Money | null; maxInstallments: number; methods: string[]; cashDiscountBps: number; allowPerStep: boolean }; archived: boolean; validUntil: string | null };
type Charge = { id: string; amount: Money; status: string; payUrl: string | null; stepId: string | null; option: string | null };
type PatientPlan = {
  status: string;
  version: number;
  title: string;
  patientFirstName: string;
  underRevision: boolean;
  expired: boolean;
  branding: { clinicName: string; logoUrl: string | null; accentColor: string | null };
  steps: { id: string; title: string; regions: { id: string; label: string }[]; sessionsDone: number }[];
  regions: { id: string; label: string }[];
  investment: Money;
  options: { cash: { price: Money } | null; card: { maxInstallments: number; installment: Money } | null; perStep: { amount: Money }[] | null };
  acceptance: { accepted: boolean; canAccept: boolean };
  payment: { status: string; canPay: boolean; credit: Money; charges: Charge[] };
};
type PublicStatus = { linkStatus: string; planStatus: string; accepted: boolean; patientFirstName: string; pay: null | { canPay: boolean; status: string; option: string | null; charges: Charge[]; options: { cash: { price: Money } | null } } };

const T = () => c.tenant;
const as = <R>(s: Session, id: string, input: unknown) => call<R>(h, id, input, { session: s, tenant: T() });
const anon = <R>(id: string, input: unknown) => call<R>(h, id, input);
const sys = <R>(fn: (tx: Tx) => Promise<R>) => withContext(h.services.db, { scope: 'system' }, fn);
/** The clinic's calendar day `offset` days from now (the service counts validity in the clinic's time zone). */
let clinicTimeZone = 'UTC';
const day = (offset: number) => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: clinicTimeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(h.services.now());
  return new Date(Date.parse(`${today}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
};
const lastPlanToken = () => {
  for (let i = sent.length - 1; i >= 0; i--) {
    const m = /\/plano\/([\w-]{43})/.exec(sent[i]!.text);
    if (m) return m[1]!;
  }
  throw new Error('no plan link sent');
};
const mailedCode = () => {
  for (let i = h.mailer.sent.length - 1; i >= 0; i--) {
    const m = / (\d{6})\. /.exec(h.mailer.sent[i]!.text);
    if (m) return m[1]!;
  }
  throw new Error('no code mailed');
};

/** The patient unlocks the link with the e-mailed code. */
async function unlock(token: string): Promise<string> {
  h.advance(31_000);
  await anon('documents.signing.send_code', { token, channel: 'email' });
  return (await anon<{ accessKey: string }>('documents.signing.verify_code', { token, otp: mailedCode() })).accessKey;
}

async function signLink(token: string) {
  const accessKey = await unlock(token);
  await anon('documents.signing.sign', { token, accessKey, accepted: true });
}

const STEPS = (extra: Record<string, unknown> = {}) => [
  { title: 'Toxina botulínica — terço superior', procedureId: toxin, regionIds: ['forehead', 'glabella', 'crows_feet'], plannedFor: day(7), sessions: 1, priceCents: 300_000, ...extra },
  { title: 'Preenchimento labial', regionIds: ['lips'], plannedFor: day(21), sessions: 2, priceCents: 185_000 },
];

async function draft(title = 'Harmonização natural', opts: Record<string, unknown> = {}, by: Session = pro, patient = patientId) {
  return as<Plan>(by, 'beauty_plans.create', {
    patientId: patient,
    title,
    intro: 'Um plano gradual, respeitando a sua expressão.',
    goals: [{ title: 'Suavizar linhas de expressão' }, { title: 'Hidratar e contornar os lábios', description: 'Volume discreto' }],
    considerations: 'Evitar exercícios intensos por 24 horas.',
    items: STEPS(),
    validUntil: day(30),
    payment: { methods: ['pix', 'boleto', 'card'], maxInstallments: 10, cashDiscountBps: 500, allowPerStep: true },
    ...opts,
  });
}

async function chargeRow(id: string) {
  return sys(async (tx) => (await tx.select().from(paymentCharges).where(eq(paymentCharges.id, id)))[0]!);
}

async function settle(chargeId: string, status: 'paid' | 'failed' | 'expired' | 'refunded' | 'partially_refunded', refundedCents = 0) {
  const row = await chargeRow(chargeId);
  await sys((tx) => applyChargeSnapshot(tx, h.services, row, { providerChargeRef: row.providerChargeRef ?? 'x', status, amountCents: row.amountCents, refundedCents, currency: row.currency, paidAt: status === 'failed' || status === 'expired' ? null : h.services.now(), method: 'card', installments: row.maxInstallments }));
}

async function planRow(id: string) {
  return sys(async (tx) => (await tx.select().from(beautyPlans).where(eq(beautyPlans.id, id)))[0]!);
}

beforeAll(async () => {
  h = await createHarness('beautyplan');
  Object.assign(h.services, { payments: new PaymentsRouter({ ...SECRETS, publicUrl: 'https://app.test' }, fake.fetch) });
  c = await clinicFixture(h, { name: 'Clínica Aurora' });
  other = await clinicFixture(h, { founder: c.founder, name: 'Clínica Boreal' });
  const plan = await call<{ id: string }>(h, 'platform.plan.create', { code: 'plans-bp', name: 'Plans', priceMonthlyCents: 19_900, priceAnnualCents: 199_000, status: 'active', entitlements: [{ key: 'module.beauty_plan', enabled: true }] }, { session: c.founder });
  await call(h, 'platform.subscription.create', { organizationId: c.orgId, planId: plan.id, billingCycle: 'monthly' }, { session: c.founder });
  pro = await c.member('professional', 'pro@aurora.test', 'Dra. Paula Prof');
  pro2 = await c.member('professional', 'pro2@aurora.test', 'Dr. Rafael Outro');
  rec = await c.member('reception', 'rec@aurora.test', 'Rita Recepção');
  fin = await c.member('finance', 'fin@aurora.test', 'Fábio Financeiro');
  registerPatientMessenger({
    send: (_ctx, m) => {
      sent.push(m);
      return Promise.resolve({ channel: m.preferredChannel ?? 'whatsapp', messageId: `wamid.${sent.length}`, status: 'queued' });
    },
  });
  configureDocuments({ seal: { p12Base64: SEAL.base64, password: 'selo-plano' }, pscs: [], icpRedirectUri: null, icpCertificates: [], requestTtlDays: 7 });
  fake.state.asaasAccountStatus = 'APPROVED';
  const acc = await call<{ account: { id: string } }>(h, 'payments.account.connect', { provider: 'asaas', email: 'financeiro@aurora.com.br' }, { session: c.owner, tenant: { orgId: c.orgId } });
  await call(h, 'payments.account.refresh', { accountId: acc.account.id }, { session: c.owner, tenant: { orgId: c.orgId } });
  await call(h, 'payments.account.set_default', { accountId: acc.account.id }, { session: c.owner, tenant: { orgId: c.orgId } });
  clinicTimeZone = await sys(async (tx) => (await tx.select({ tz: clinics.timeZone }).from(clinics).where(eq(clinics.id, c.clinicId)))[0]!.tz);
  toxin = (await as<{ id: string }>(c.owner, 'procedures.create', { name: 'Toxina botulínica', category: 'toxin' })).id;
  patientId = (
    await as<{ id: string }>(c.owner, 'patients.create', {
      fullName: 'Helena Duarte',
      responsibleProfessionalId: pro.userId,
      contacts: [
        { kind: 'email', value: 'helena@example.com', isPrimary: true },
        { kind: 'phone', value: '+55 11 98888-7777', whatsapp: true },
      ],
      documents: [{ country: 'BR', type: 'br.cpf', value: '123.456.789-09' }],
    })
  ).id;
}, 240_000);

afterAll(async () => {
  configureDocuments({ seal: null });
  await h?.close();
});

describe('settings and defaults', () => {
  it('keeps payment defaults within the country limit, per unit or organization', async () => {
    const before = await as<{ saved: boolean; maxInstallments: number; country: { maxInstallments: number }; branding: { logoUrl: string | null } }>(rec, 'beauty_plans.settings.get', {});
    expect(before.saved).toBe(false);
    expect(before.branding.logoUrl).toBeNull();
    const max = before.country.maxInstallments;
    await expectCode(as(c.owner, 'beauty_plans.settings.update', { clinicId: c.clinicId, defaultValidityDays: 20, paymentMethods: ['pix', 'card'], maxInstallments: max + 1, cashDiscountBps: 300, allowPerStep: false }), 'validation_failed');
    await expectCode(as(rec, 'beauty_plans.settings.update', { clinicId: c.clinicId, defaultValidityDays: 20, paymentMethods: ['pix'], maxInstallments: 1, cashDiscountBps: 0, allowPerStep: false }), 'permission_denied');
    const saved = await as<{ saved: boolean; paymentMethods: string[]; maxInstallments: number; accentColor: string }>(c.owner, 'beauty_plans.settings.update', { clinicId: c.clinicId, accentColor: '#A1B2C3', defaultValidityDays: 20, paymentMethods: ['pix', 'card'], maxInstallments: 6, cashDiscountBps: 300, allowPerStep: false });
    expect(saved).toMatchObject({ saved: true, paymentMethods: ['pix', 'card'], maxInstallments: 6, accentColor: '#a1b2c3' });
    expect(await auditCount(h, { action: 'beauty_plans.settings.update', outcome: 'success' })).toBe(1);
    // A plan without its own payment options takes the unit's.
    const p = await draft('Com padrões', { payment: undefined, validUntil: null });
    expect(p.payment).toMatchObject({ methods: ['pix', 'card'], maxInstallments: 6, cashDiscountBps: 300, allowPerStep: false });
    await expectCode(draft('Demais parcelas', { payment: { methods: ['card'], maxInstallments: max + 1, cashDiscountBps: 0, allowPerStep: false } }), 'validation_failed');
    // The default validity applies when the plan is sent without one.
    const s = await as<{ plan: Plan }>(pro, 'beauty_plans.send', { planId: p.id, channel: 'whatsapp' });
    expect(s.plan.validUntil).toBe(day(20));
    await as(pro, 'beauty_plans.cancel', { planId: p.id, reason: 'teste de padrões' });
  });
});

describe('send, view, accept and pay (public link)', () => {
  let plan: Plan;
  let token: string;

  it('previews the plan exactly as the patient will see it', async () => {
    plan = await draft();
    const pv = await as<PatientPlan>(rec, 'beauty_plans.preview', { planId: plan.id });
    expect(pv).toMatchObject({ status: 'draft', title: 'Harmonização natural', patientFirstName: 'Helena', investment: { amountCents: 485_000 }, branding: { clinicName: 'Centro', accentColor: '#a1b2c3' } });
    expect(pv.options.card).toMatchObject({ maxInstallments: 10, installment: { amountCents: 48_500 } });
    expect(pv.options.cash!.price.amountCents).toBe(460_750);
    expect(pv.options.perStep!.map((s) => s.amount.amountCents)).toEqual([300_000, 185_000]);
    expect(pv.steps[0]!.regions.map((r) => r.label)).toEqual(['testa', 'glabela', 'pés de galinha']);
    expect(pv.regions.map((r) => r.id)).toEqual(['forehead', 'glabella', 'crows_feet', 'lips']);
    expect(pv.acceptance.canAccept).toBe(false);
  });

  it('sends by e-mail: a frozen version, its acceptance document and a personal link', async () => {
    await expectCode(as(fin, 'beauty_plans.send', { planId: plan.id, channel: 'email' }), 'permission_denied');
    const r = await as<{ plan: Plan; delivery: string; version: number }>(pro, 'beauty_plans.send', { planId: plan.id, channel: 'email' });
    expect(r).toMatchObject({ delivery: 'email', version: 1, plan: { status: 'sent' } });
    token = lastPlanToken();
    expect(sent.at(-1)).toMatchObject({ purpose: 'beauty_plan', preferredChannel: 'email', template: { key: 'beauty_plan_link' } });
    expect(sent.at(-1)!.text).toContain('Helena');
    const doc = await sys(async (tx) => (await tx.select().from(documents).where(and(eq(documents.patientId, patientId), eq(documents.kind, 'contract'), eq(documents.title, 'Beauty Plan: Harmonização natural'))))[0]!);
    expect(doc).toMatchObject({ requiresPatientSignature: true, title: 'Beauty Plan: Harmonização natural' });
    // A sent plan cannot be sent again as new; it can only be resent.
    const ov = await as<{ events: { kind: string }[]; versions: { number: number }[] }>(pro, 'beauty_plans.overview', { planId: plan.id });
    expect(ov.events.map((e) => e.kind)).toEqual(['created', 'sent']);
    expect(ov.versions.map((v) => v.number)).toEqual([1]);
  });

  it('shows nothing clinical before the code; reading marks it viewed', async () => {
    const st = await anon<PublicStatus>('public.beauty_plan.status', { token });
    expect(st).toMatchObject({ linkStatus: 'pending', planStatus: 'sent', accepted: false, pay: null, patientFirstName: 'Helena' });
    expect(JSON.stringify(st)).not.toContain('Toxina');
    await expectCode(anon('public.beauty_plan.read', { token, accessKey: 'x'.repeat(43) }), 'otp_invalid');
    await expectCode(anon('public.beauty_plan.status', { token: 'nope' }), 'not_found');
    await expectCode(anon('public.beauty_plan.pay', { token, option: 'cash' }), 'invalid_state');
    const accessKey = await unlock(token);
    const pv = await anon<PatientPlan>('public.beauty_plan.read', { token, accessKey });
    expect(pv).toMatchObject({ status: 'viewed', version: 1, acceptance: { canAccept: true, accepted: false } });
    expect(pv.steps).toHaveLength(2);
    // The signature accepts the plan.
    await anon('documents.signing.sign', { token, accessKey, accepted: true });
    const got = await as<Plan>(pro, 'beauty_plans.get', { planId: plan.id });
    expect(got).toMatchObject({ status: 'accepted', acceptedVersion: 1, payment: { status: 'none' } });
    expect(await auditCount(h, { action: 'beauty_plans.accepted' })).toBe(1);
    const notes = await sys((tx) => tx.select().from(notifications).where(and(eq(notifications.userId, pro.userId), eq(notifications.category, 'beauty_plans.updates'))));
    expect(notes.map((n) => n.title)).toContain('Helena Duarte aprovou e assinou o Beauty Plan');
    expect(notes[0]!.link).toBe(`/pacientes/${patientId}/planos/${plan.id}`);
  });

  it('opens charges idempotently, switches option, and follows the provider', async () => {
    const st = await anon<PublicStatus>('public.beauty_plan.status', { token });
    expect(st).toMatchObject({ linkStatus: 'signed', accepted: true, pay: { canPay: true, options: { cash: { price: { amountCents: 460_750 } } } } });
    await expectCode(anon('public.beauty_plan.pay', { token, option: 'card', installments: 11 }), 'validation_failed');
    await expectCode(anon('public.beauty_plan.pay', { token, option: 'cash', installments: 2 }), 'validation_failed');
    const cash = await anon<PublicStatus>('public.beauty_plan.pay', { token, option: 'cash' });
    expect(cash.pay!.charges).toHaveLength(1);
    const cashCharge = cash.pay!.charges[0]!;
    expect(cashCharge).toMatchObject({ amount: { amountCents: 460_750 }, status: 'open', option: 'cash' });
    expect(cashCharge.payUrl).toMatch(/^https?:\/\/.+\/pagar\/[\w-]+$/);
    const again = await anon<PublicStatus>('public.beauty_plan.pay', { token, option: 'cash' });
    expect(again.pay!.charges.map((x) => x.id)).toEqual([cashCharge.id]);
    const row = await chargeRow(cashCharge.id);
    expect(row).toMatchObject({ methods: ['pix', 'boleto'], sourceType: 'beauty_plan', sourceId: plan.id, payerPartyType: 'patient', payerPartyId: patientId });
    expect(row.description).not.toContain('Toxina');
    // Card in 10×: the unpaid cash charge is withdrawn.
    const card = await anon<PublicStatus>('public.beauty_plan.pay', { token, option: 'card', installments: 10 });
    expect(card.pay!.charges.map((x) => x.option)).toEqual(['card']);
    expect((await chargeRow(cashCharge.id)).status).toBe('canceled');
    const cardId = card.pay!.charges[0]!.id;
    expect(await chargeRow(cardId)).toMatchObject({ amountCents: 485_000, maxInstallments: 10, methods: ['card'] });
    expect((await planRow(plan.id))).toMatchObject({ paymentOption: 'card', targetCents: 485_000, paymentStatus: 'pending' });
    // A declined attempt, then the payment.
    await settle(cardId, 'failed');
    expect((await planRow(plan.id)).paymentStatus).toBe('pending');
    await settle(cardId, 'paid');
    expect(await planRow(plan.id)).toMatchObject({ paymentStatus: 'paid', paidCents: 485_000 });
    const paidView = await anon<PublicStatus>('public.beauty_plan.status', { token });
    expect(paidView.pay).toMatchObject({ status: 'paid', canPay: false });
    // Paying again returns what was paid; another option is refused once paid.
    expect((await anon<PublicStatus>('public.beauty_plan.pay', { token, option: 'card' })).pay!.charges.map((x) => x.id)).toEqual([cardId]);
    await expectCode(anon('public.beauty_plan.pay', { token, option: 'cash' }), 'conflict');
    // A refund through Build 4 updates the plan.
    await call(h, 'payments.charge.refund', { chargeId: cardId, amountCents: 85_000, reason: 'ajuste combinado com a paciente' }, { session: c.owner, tenant: T() });
    expect(await planRow(plan.id)).toMatchObject({ paymentStatus: 'partially_refunded', refundedCents: 85_000 });
    const ov = await as<{ events: { kind: string }[]; charges: { id: string; refunded: Money }[] }>(rec, 'beauty_plans.overview', { planId: plan.id });
    expect(ov.events.map((e) => e.kind)).toEqual(expect.arrayContaining(['viewed', 'accepted', 'charge_created', 'charge_canceled', 'payment_failed', 'payment_paid', 'payment_refunded']));
    expect(ov.charges.find((x) => x.id === cardId)!.refunded.amountCents).toBe(85_000);
    const notes = await sys((tx) => tx.select().from(notifications).where(and(eq(notifications.userId, pro.userId), eq(notifications.category, 'beauty_plans.updates'))));
    expect(notes.map((n) => n.title.replace(/\s/g, ' '))).toEqual(expect.arrayContaining(['Beauty Plan: pagamento de R$ 4.850,00 recebido', 'Beauty Plan: pagamento de R$ 4.850,00 não aprovado', 'Beauty Plan: R$ 850,00 estornados']));
  });

  it('the clinic opens payment links for the patient (permission-gated)', async () => {
    await expectCode(as(pro2, 'beauty_plans.charge', { planId: plan.id, option: 'card' }), 'permission_denied');
    const r = await as<{ charges: Charge[] }>(fin, 'beauty_plans.charge', { planId: plan.id, option: 'card' });
    expect(r.charges).toHaveLength(1);
  });

  it('progresses with the linked sessions and completes', async () => {
    const steps = (await as<Plan>(pro, 'beauty_plans.get', { planId: plan.id })).items;
    const s1 = (await as<{ id: string }>(pro, 'sessions.create', { patientId, procedureId: toxin, startsAt: new Date(h.services.now().getTime() - 9_000_000).toISOString(), professionalId: pro.userId })).id;
    const s2 = (await as<{ id: string }>(pro, 'sessions.create', { patientId, startsAt: new Date(h.services.now().getTime() - 7_200_000).toISOString(), professionalId: pro.userId })).id;
    const s3 = (await as<{ id: string }>(pro, 'sessions.create', { patientId, startsAt: new Date(h.services.now().getTime() - 3_600_000).toISOString(), professionalId: pro.userId })).id;
    await expectCode(as(fin, 'beauty_plans.steps.link_session', { planId: plan.id, itemId: steps[0]!.id, sessionId: s1 }), 'permission_denied');
    let p = await as<Plan>(pro, 'beauty_plans.steps.link_session', { planId: plan.id, itemId: steps[0]!.id, sessionId: s1 });
    expect(p.status).toBe('accepted');
    await expectCode(as(pro, 'beauty_plans.steps.link_session', { planId: plan.id, itemId: steps[0]!.id, sessionId: s1 }), 'conflict');
    await as(pro, 'beauty_plans.steps.link_session', { planId: plan.id, itemId: steps[1]!.id, sessionId: s2 });
    await as(pro, 'beauty_plans.steps.link_session', { planId: plan.id, itemId: steps[1]!.id, sessionId: s3 });
    const forSession = await as<{ items: { planId: string; stepTitle: string }[] }>(rec, 'beauty_plans.for_session', { sessionId: s1 });
    expect(forSession.items).toEqual([expect.objectContaining({ planId: plan.id, stepTitle: steps[0]!.title })]);
    await as(pro, 'sessions.status', { sessionId: s1, status: 'in_progress' });
    expect((await planRow(plan.id)).status).toBe('in_progress');
    await as(pro, 'sessions.status', { sessionId: s1, status: 'completed' });
    await as(pro, 'sessions.status', { sessionId: s2, status: 'in_progress' });
    await as(pro, 'sessions.status', { sessionId: s2, status: 'completed' });
    expect((await planRow(plan.id)).status).toBe('in_progress');
    // Unlink and link again (soft delete, recorded).
    await as(pro, 'beauty_plans.steps.unlink_session', { planId: plan.id, itemId: steps[1]!.id, sessionId: s3, reason: 'sessão remarcada' });
    await expectCode(as(pro, 'beauty_plans.steps.unlink_session', { planId: plan.id, itemId: steps[1]!.id, sessionId: s3, reason: 'sessão remarcada' }), 'not_found');
    await as(pro, 'beauty_plans.steps.link_session', { planId: plan.id, itemId: steps[1]!.id, sessionId: s3 });
    await as(pro, 'sessions.status', { sessionId: s3, status: 'in_progress' });
    await as(pro, 'sessions.status', { sessionId: s3, status: 'completed' });
    p = await as<Plan>(pro, 'beauty_plans.get', { planId: plan.id });
    expect(p.status).toBe('completed');
    const ov = await as<{ progress: { stepId: string; sessionsDone: number }[]; events: { kind: string }[] }>(pro, 'beauty_plans.overview', { planId: plan.id });
    expect(ov.progress.map((x) => x.sessionsDone)).toEqual([1, 2]);
    expect(ov.events.map((e) => e.kind)).toEqual(expect.arrayContaining(['step_linked', 'step_unlinked', 'started', 'completed']));
    // A completed plan no longer changes.
    await expectCode(as(pro, 'beauty_plans.update', { planId: plan.id, title: 'x', items: STEPS() }), 'invalid_state');
  });
});

describe('versioning', () => {
  it('a change to a sent plan is a new version; the old link stops working; resend replaces the link', async () => {
    const p = await draft('Rejuvenescimento');
    await as(rec, 'beauty_plans.send', { planId: p.id, channel: 'whatsapp' });
    const oldToken = lastPlanToken();
    // Resending the same version: a new link, the previous one is cancelled, the version stays.
    const re = await as<{ version: number; plan: Plan }>(pro, 'beauty_plans.send', { planId: p.id, channel: 'email' });
    expect(re.version).toBe(1);
    const resentToken = lastPlanToken();
    expect((await anon<{ status: string }>('documents.signing.view', { token: oldToken })).status).toBe('cancelled');
    const upd = await as<Plan>(pro, 'beauty_plans.update', { planId: p.id, title: 'Rejuvenescimento (ajustado)', items: [{ ...STEPS()[0]!, priceCents: 250_000 }], payment: { methods: ['pix', 'card'], maxInstallments: 5, cashDiscountBps: 0, allowPerStep: false } });
    expect(upd).toMatchObject({ status: 'draft', version: 2 });
    expect((await anon<PublicStatus>('public.beauty_plan.status', { token: resentToken })).linkStatus).toBe('cancelled');
    await expectCode(unlock(resentToken), 'link_revoked');
    const docs = await sys((tx) => tx.select().from(documents).where(and(eq(documents.patientId, patientId), eq(documents.title, 'Beauty Plan: Rejuvenescimento'))));
    expect(docs[0]!.deletedAt).not.toBeNull();
    // The patient-facing preview of version 1 is still readable by the clinic, marked as superseded.
    expect((await as<PatientPlan>(pro, 'beauty_plans.preview', { planId: p.id, version: 1 })).underRevision).toBe(true);
    await expectCode(as(pro, 'beauty_plans.preview', { planId: p.id, version: 9 }), 'not_found');
    const s = await as<{ version: number }>(pro, 'beauty_plans.send', { planId: p.id, channel: 'whatsapp' });
    expect(s.version).toBe(2);
    const t2 = lastPlanToken();
    await signLink(t2);
    expect(await planRow(p.id)).toMatchObject({ status: 'accepted', acceptedVersion: 2 });
    const ov = await as<{ events: { kind: string; version: number }[]; versions: { number: number; supersededReason: string | null; acceptedAt: string | null }[] }>(pro, 'beauty_plans.overview', { planId: p.id });
    expect(ov.events.map((e) => e.kind)).toEqual(['created', 'sent', 'resent', 'revised', 'sent', 'accepted']);
    expect(ov.versions).toMatchObject([{ number: 2, supersededReason: null }, { number: 1, supersededReason: 'revised', acceptedAt: null }]);
  });

  it('per step, then a revision: what was paid is credited to the new version', async () => {
    const p = await draft('Por etapas');
    await as(pro, 'beauty_plans.send', { planId: p.id, channel: 'email' });
    const t1 = lastPlanToken();
    await signLink(t1);
    const r = await anon<PublicStatus>('public.beauty_plan.pay', { token: t1, option: 'per_step' });
    const amounts = r.pay!.charges.map((x) => x.amount.amountCents);
    expect(amounts).toEqual([300_000, 185_000]);
    expect(r.pay!.charges.every((x) => x.stepId)).toBe(true);
    await settle(r.pay!.charges[0]!.id, 'paid');
    expect((await planRow(p.id)).paymentStatus).toBe('partially_paid');
    await expectCode(anon('public.beauty_plan.pay', { token: t1, option: 'cash' }), 'conflict');
    // A charge whose link expired is replaced by a new one on the next request.
    await settle(r.pay!.charges[1]!.id, 'expired');
    const again = await anon<PublicStatus>('public.beauty_plan.pay', { token: t1, option: 'per_step' });
    expect(again.pay!.charges.filter((x) => x.status === 'open')).toHaveLength(1);
    const reopened = again.pay!.charges.find((x) => x.status === 'open')!;
    expect(reopened.id).not.toBe(r.pay!.charges[1]!.id);
    // Revision: the unpaid step charge is cancelled; the paid one stays as credit.
    await as(pro, 'beauty_plans.update', { planId: p.id, title: 'Por etapas v2', items: STEPS(), discountCents: 85_000, payment: { methods: ['pix', 'boleto', 'card'], maxInstallments: 10, cashDiscountBps: 0, allowPerStep: true } });
    expect((await chargeRow(reopened.id)).status).toBe('canceled');
    expect(await planRow(p.id)).toMatchObject({ status: 'draft', paymentStatus: 'partially_paid', paidCents: 300_000, paymentOption: null });
    await as(pro, 'beauty_plans.send', { planId: p.id, channel: 'email' });
    const t2 = lastPlanToken();
    const accessKey = await unlock(t2);
    const view = await anon<PatientPlan>('public.beauty_plan.read', { token: t2, accessKey });
    expect(view.payment.credit.amountCents).toBe(300_000);
    await anon('documents.signing.sign', { token: t2, accessKey, accepted: true });
    const cash = await anon<PublicStatus>('public.beauty_plan.pay', { token: t2, option: 'cash' });
    const open = cash.pay!.charges.filter((x) => x.status === 'open');
    expect(open.map((x) => x.amount.amountCents)).toEqual([400_000 - 300_000]);
    await settle(open[0]!.id, 'paid');
    expect((await planRow(p.id)).paymentStatus).toBe('paid');
  });

  it('a plan fully covered by earlier payments is paid on acceptance', async () => {
    const p = await draft('Quitado');
    await as(pro, 'beauty_plans.send', { planId: p.id, channel: 'email' });
    const t1 = lastPlanToken();
    await signLink(t1);
    const r = await anon<PublicStatus>('public.beauty_plan.pay', { token: t1, option: 'card' });
    await settle(r.pay!.charges[0]!.id, 'paid');
    await as(pro, 'beauty_plans.update', { planId: p.id, title: 'Quitado (texto revisado)', items: STEPS(), payment: { methods: ['card'], maxInstallments: 10, cashDiscountBps: 0, allowPerStep: false } });
    await as(pro, 'beauty_plans.send', { planId: p.id, channel: 'email' });
    await signLink(lastPlanToken());
    expect(await planRow(p.id)).toMatchObject({ status: 'accepted', paymentStatus: 'paid', acceptedVersion: 2 });
  });
});

describe('cancel, archive, expiry', () => {
  it('cancelling withdraws the link and unpaid charges; only finished plans are archived, and restored', async () => {
    const p = await draft('Cancelável');
    await as(pro, 'beauty_plans.send', { planId: p.id, channel: 'email' });
    const t = lastPlanToken();
    await expectCode(as(c.owner, 'beauty_plans.archive', { planId: p.id, reason: 'não seguiremos' }), 'invalid_state');
    await expectCode(as(pro, 'beauty_plans.archive', { planId: p.id, reason: 'não seguiremos' }), 'permission_denied');
    await as(pro, 'beauty_plans.cancel', { planId: p.id, reason: 'paciente desistiu' });
    expect((await anon<PublicStatus>('public.beauty_plan.status', { token: t })).linkStatus).toBe('cancelled');
    const a = await as<Plan>(c.owner, 'beauty_plans.archive', { planId: p.id, reason: 'não seguiremos' });
    expect(a.archived).toBe(true);
    await expectCode(as(pro, 'beauty_plans.get', { planId: 'not-a-uuid' }), 'validation_failed');
    const archivedList = await as<{ items: { id: string }[] }>(c.owner, 'beauty_plans.list', { archived: 'true' });
    expect(archivedList.items.map((x) => x.id)).toContain(p.id);
    await expectCode(anon('public.beauty_plan.status', { token: t }), 'not_found');
    const r = await as<Plan>(c.owner, 'beauty_plans.restore', { planId: p.id });
    expect(r.archived).toBe(false);
    await expectCode(as(c.owner, 'beauty_plans.restore', { planId: p.id }), 'invalid_state');
    const ov = await as<{ events: { kind: string }[] }>(pro, 'beauty_plans.overview', { planId: p.id });
    expect(ov.events.map((e) => e.kind)).toEqual(['created', 'sent', 'cancelled', 'archived', 'restored']);
  });

});

describe('the portal', () => {
  let client: PortalClient;
  let portalPatientId: string;
  let planId: string;

  beforeAll(async () => {
    const pp = await portalPatient(h, c, { name: 'Iris Moura', email: 'iris@example.com', responsibleProfessionalId: pro.userId });
    portalPatientId = pp.patientId;
    client = await invitedAndSignedIn(h, c, pp);
  });

  it('lists the plans sent, signs in the portal and pays', async () => {
    const p = await draft('Plano da Iris', {}, pro, portalPatientId);
    planId = p.id;
    expect((await asPatient<{ items: unknown[] }>(h, client, 'portal.beauty_plans.list')).items).toHaveLength(0);
    await expectCode(asPatient(h, client, 'portal.beauty_plans.get', { patientId: portalPatientId, planId }), 'not_found');
    const r = await as<{ delivery: string }>(pro, 'beauty_plans.send', { planId, channel: 'portal' });
    expect(r.delivery).toBe('portal');
    expect(sent.at(-1)).toMatchObject({ preferredChannel: 'portal', portalLink: `/plano?plano=${planId}` });
    const list = await asPatient<{ items: { planId: string; awaitingAcceptance: boolean; clinicName: string }[] }>(h, client, 'portal.beauty_plans.list');
    expect(list.items).toMatchObject([{ planId, awaitingAcceptance: true, clinicName: 'Centro' }]);
    const view = await asPatient<PatientPlan>(h, client, 'portal.beauty_plans.get', { patientId: portalPatientId, planId });
    expect(view).toMatchObject({ status: 'viewed', patientFirstName: 'Iris', acceptance: { canAccept: true } });
    await expectCode(asPatient(h, client, 'portal.beauty_plans.pay', { patientId: portalPatientId, planId, option: 'cash' }), 'invalid_state');
    const start = await asPatient<{ token: string }>(h, client, 'portal.beauty_plans.sign_start', { patientId: portalPatientId, planId });
    await signLink(start.token);
    await expectCode(asPatient(h, client, 'portal.beauty_plans.sign_start', { patientId: portalPatientId, planId }), 'invalid_state');
    const paid = await asPatient<{ charges: Charge[] }>(h, client, 'portal.beauty_plans.pay', { patientId: portalPatientId, planId, option: 'card', installments: 3 });
    expect(paid.charges).toMatchObject([{ option: 'card', status: 'open' }]);
    expect((await chargeRow(paid.charges[0]!.id)).maxInstallments).toBe(3);
    const mine = await asPatient<{ items: { id: string; payUrl: string | null; status: string }[]; openCount: number }>(h, client, 'portal.payments.list');
    expect(mine.openCount).toBe(1);
    expect(mine.items[0]).toMatchObject({ id: paid.charges[0]!.id, status: 'open' });
    await settle(paid.charges[0]!.id, 'paid');
    const after = await asPatient<PatientPlan>(h, client, 'portal.beauty_plans.get', { patientId: portalPatientId, planId });
    expect(after.payment).toMatchObject({ status: 'paid', canPay: false });
    // The patient's portal inbox heard about it.
    const inbox = await asPatient<{ items: { category: string; link: string }[] }>(h, client, 'portal.notifications.list');
    expect(inbox.items.some((n) => n.category === 'portal.plan' && n.link === `/plano?plano=${planId}`)).toBe(true);
  });

  it('isolation: other clinics and other patients see nothing', async () => {
    await expectCode(call(h, 'beauty_plans.get', { planId }, { session: other.owner, tenant: other.tenant }), 'not_found');
    await expectCode(call(h, 'beauty_plans.overview', { planId }, { session: other.owner, tenant: other.tenant }), 'not_found');
    expect((await call<{ items: unknown[] }>(h, 'beauty_plans.list', {}, { session: other.owner, tenant: other.tenant })).items).toHaveLength(0);
    // Another professional of the unit reads the unit's plans but cannot open payment links on a colleague's plan.
    expect((await as<{ items: { id: string }[] }>(pro2, 'beauty_plans.list', {})).items.map((x) => x.id)).toContain(planId);
    await expectCode(as(pro2, 'beauty_plans.charge', { planId, option: 'card' }), 'permission_denied');
    // Helena's plans are not Iris's.
    await expectCode(asPatient(h, client, 'portal.beauty_plans.get', { patientId, planId }), 'not_found');
    const helenaPlan = (await as<{ items: { id: string; patientId: string }[] }>(c.owner, 'beauty_plans.list', {})).items.find((x) => x.patientId === patientId)!;
    await expectCode(asPatient(h, client, 'portal.beauty_plans.get', { patientId: portalPatientId, planId: helenaPlan.id }), 'not_found');
    await expectCode(asPatient(h, client, 'portal.beauty_plans.pay', { patientId: portalPatientId, planId: helenaPlan.id, option: 'card' }), 'not_found');
    const charges = await asPatient<{ items: { patientId: string }[] }>(h, client, 'portal.payments.list');
    expect(charges.items.every((x) => x.patientId === portalPatientId)).toBe(true);
  });

  it('sending needs the Beauty Plan entitlement', async () => {
    const p2 = await call<{ id: string }>(h, 'patients.create', { fullName: 'Paciente Boreal', contacts: [{ kind: 'email', value: 'boreal@example.com' }] }, { session: other.owner, tenant: other.tenant });
    const bp = await call<{ id: string }>(h, 'beauty_plans.create', { patientId: p2.id, title: 'Sem módulo', items: [{ title: 'Etapa', priceCents: 10_000 }] }, { session: other.owner, tenant: other.tenant });
    await expectCode(call(h, 'beauty_plans.send', { planId: bp.id, channel: 'email' }, { session: other.owner, tenant: other.tenant }), 'permission_denied');
  });
});

describe('expiry (moves the clock: last)', () => {
  it('plans not accepted in time expire and their link closes', async () => {
    // Sending needs steps and a validity in the future.
    const q = await draft('Antigo', { validUntil: day(-2) });
    await expectCode(as(pro, 'beauty_plans.send', { planId: q.id, channel: 'email' }), 'validation_failed');
    const empty = await draft('Vazio', { items: [] });
    await expectCode(as(pro, 'beauty_plans.send', { planId: empty.id, channel: 'email' }), 'validation_failed');
    const p = await draft('Expira', { validUntil: day(1) });
    await as(pro, 'beauty_plans.send', { planId: p.id, channel: 'email' });
    const t = lastPlanToken();
    h.advance(3 * 86_400_000);
    expect(await expireBeautyPlans(h.services)).toBeGreaterThanOrEqual(1);
    expect((await planRow(p.id)).status).toBe('expired');
    const req = await sys((tx) => tx.select().from(documentSigningRequests).where(eq(documentSigningRequests.patientId, patientId)));
    expect(req.filter((x) => x.status === 'pending' && x.expiresAt <= h.services.now())).toHaveLength(0);
    expect((await anon<PublicStatus>('public.beauty_plan.status', { token: t })).planStatus).toBe('expired');
    expect(await expireBeautyPlans(h.services)).toBe(0);
  });
});
