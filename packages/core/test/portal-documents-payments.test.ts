import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId, paymentCharges, paymentReceipts, withContext, type Tx } from '@af/db';
import { applyChargeSnapshot, PaymentsRouter, PORTAL_POLICY } from '../src/index';
import { configureDocuments } from '../src/domain/documents/config';
import { clinicFixture, type ClinicFixture } from './clinic-fixture';
import { sealP12 } from './documents-pki';
import { FakeProviders, SECRETS } from './fake-providers';
import { call, createHarness, expectCode, makeFounder, type Harness } from './harness';
import { asPatient, invitedAndSignedIn, portalCall, portalPatient, type PortalClient, type PortalPatient } from './portal-fixture';

/**
 * The portal's "Documentos" and "Pagamentos": the patient's documents to sign and signed ones
 * (short-lived downloads) and their charges and receipts, across every clinic they are linked to,
 * never another patient's, never provider internals.
 */
let h: Harness;
let a: ClinicFixture;
let b: ClinicFixture;
let helenaA: PortalPatient;
let helenaB: PortalPatient;
let iris: PortalPatient;
let hc: PortalClient & { accountId: string };
let ic: PortalClient;
const fake = new FakeProviders();
const SEAL = sealP12('selo-portal');

type PortalDoc = { id: string; patientId: string; clinicName: string; title: string; status: string; awaitingSignature: boolean; patientSignedAt: string | null; linkExpiresAt: string | null };
type PortalCharge = { id: string; patientId: string; clinicName: string; status: string; payUrl: string | null; receiptAvailable: boolean; lastAttemptFailed: boolean; amount: { amountCents: number } };

const sys = <R>(fn: (tx: Tx) => Promise<R>) => withContext(h.services.db, { scope: 'system' }, fn);
const mailedCode = () => {
  for (let i = h.mailer.sent.length - 1; i >= 0; i--) {
    const m = / (\d{6})\. /.exec(h.mailer.sent[i]!.text);
    if (m) return m[1]!;
  }
  throw new Error('no code mailed');
};

const templates = new Map<string, string>();

async function issue(c: ClinicFixture, patientId: string) {
  let templateId = templates.get(c.orgId);
  if (!templateId) {
    const t = await call<{ id: string; draft: { contentHash: string } }>(h, 'documents.templates.create', { name: 'Termo de uso de imagem', kind: 'image_use', consentPurposes: ['treatment'], title: 'Uso de imagem — {{patient.name}}', blocks: [{ kind: 'paragraph', text: 'Autorizo {{clinic.name}} a usar as minhas imagens.' }] }, { session: c.owner, tenant: c.tenant });
    await call(h, 'documents.templates.publish', { templateId: t.id, contentHash: t.draft.contentHash }, { session: c.owner, tenant: c.tenant });
    templateId = t.id;
    templates.set(c.orgId, templateId);
  }
  return call<{ id: string; title: string }>(h, 'documents.issue', { patientId, templateId }, { session: c.owner, tenant: c.tenant });
}

async function charge(c: ClinicFixture, patientId: string, amountCents: number, description: string) {
  return call<{ id: string }>(h, 'payments.charge.create', { amountCents, description, payer: { name: 'Helena Prado', partyType: 'patient', partyId: patientId } }, { session: c.owner, tenant: c.tenant });
}

async function settle(chargeId: string, status: 'paid' | 'failed' | 'expired' | 'refunded', refundedCents = 0, method: 'pix' | 'card' = 'pix', installments: number | null = null) {
  const row = (await sys((tx) => tx.select().from(paymentCharges).where(eq(paymentCharges.id, chargeId))))[0]!;
  await sys((tx) => applyChargeSnapshot(tx, h.services, row, { providerChargeRef: row.providerChargeRef ?? 'x', status, amountCents: row.amountCents, refundedCents, currency: row.currency, paidAt: status === 'paid' || status === 'refunded' ? h.services.now() : null, method, installments }));
}

beforeAll(async () => {
  h = await createHarness('portaldocpay');
  Object.assign(h.services, { payments: new PaymentsRouter({ ...SECRETS, publicUrl: 'https://app.test' }, fake.fetch) });
  const founder = await makeFounder(h);
  a = await clinicFixture(h, { founder, name: 'Clínica Aurora' });
  b = await clinicFixture(h, { founder, name: 'Clínica Boreal' });
  helenaA = await portalPatient(h, a, { name: 'Helena Prado', email: 'helena@docpay.test' });
  iris = await portalPatient(h, a, { name: 'Iris Lago', email: 'iris@docpay.test' });
  helenaB = await portalPatient(h, b, { name: 'Helena Prado', email: 'helena@docpay.test' });
  await invitedAndSignedIn(h, a, helenaA);
  // Past the resend pause for the same e-mail, then the second clinic's invitation links the same account.
  h.advance(PORTAL_POLICY.rate.perContact[0].windowMs / PORTAL_POLICY.rate.perContact[0].max + 1_000);
  hc = await invitedAndSignedIn(h, b, helenaB);
  ic = await invitedAndSignedIn(h, a, iris);
  configureDocuments({ seal: { p12Base64: SEAL.base64, password: 'selo-portal' }, pscs: [], icpRedirectUri: null, icpCertificates: [], requestTtlDays: 7 });
  for (const c of [a, b]) {
    fake.state.asaasAccountStatus = 'APPROVED';
    const acc = await call<{ account: { id: string } }>(h, 'payments.account.connect', { provider: 'asaas', email: `fin@${c.orgId.slice(0, 8)}.test` }, { session: c.owner, tenant: { orgId: c.orgId } });
    await call(h, 'payments.account.refresh', { accountId: acc.account.id }, { session: c.owner, tenant: { orgId: c.orgId } });
    await call(h, 'payments.account.set_default', { accountId: acc.account.id }, { session: c.owner, tenant: { orgId: c.orgId } });
  }
}, 240_000);

afterAll(async () => {
  configureDocuments({ seal: null });
  await h?.close();
});

describe('Documentos', () => {
  let docA: string;
  let docB: string;

  it('lists documents to sign and signed ones across linked clinics, with the clinic name', async () => {
    expect((await asPatient<{ items: unknown[]; awaitingCount: number }>(h, hc, 'portal.documents.list')).awaitingCount).toBe(0);
    docA = (await issue(a, helenaA.patientId)).id;
    docB = (await issue(b, helenaB.patientId)).id;
    await issue(a, iris.patientId);
    const all = await asPatient<{ items: PortalDoc[]; awaitingCount: number; nextCursor: string | null }>(h, hc, 'portal.documents.list');
    expect(all.awaitingCount).toBe(2);
    expect(all.items.map((d) => d.id).sort()).toEqual([docA, docB].sort());
    expect(all.items.find((d) => d.id === docA)).toMatchObject({ clinicName: 'Centro', awaitingSignature: true, status: 'issued', linkExpiresAt: null });
    // Pages and filters.
    const first = await asPatient<{ items: PortalDoc[]; nextCursor: string | null }>(h, hc, 'portal.documents.list', { limit: 1 });
    expect(first.items).toHaveLength(1);
    const second = await asPatient<{ items: PortalDoc[]; nextCursor: string | null }>(h, hc, 'portal.documents.list', { limit: 1, cursor: first.nextCursor! });
    expect(second.items).toHaveLength(1);
    expect(second.items[0]!.id).not.toBe(first.items[0]!.id);
    expect(second.nextCursor).toBeNull();
    const onlyA = await asPatient<{ items: PortalDoc[] }>(h, hc, 'portal.documents.list', { patientId: helenaA.patientId, awaiting: 'true' });
    expect(onlyA.items.map((d) => d.id)).toEqual([docA]);
    expect((await asPatient<{ items: PortalDoc[] }>(h, hc, 'portal.documents.list', { awaiting: 'false' })).items).toHaveLength(0);
  });

  it('signs in the portal with the one-time code, then downloads the signed copy', async () => {
    const start = await asPatient<{ token: string; expiresAt: string }>(h, hc, 'portal.documents.sign_start', { patientId: helenaA.patientId, documentId: docA });
    expect(start.token).toMatch(/^[\w-]{43}$/);
    const listed = await asPatient<{ items: PortalDoc[] }>(h, hc, 'portal.documents.list', { patientId: helenaA.patientId });
    expect(listed.items[0]!.linkExpiresAt).toBe(start.expiresAt);
    await call(h, 'documents.signing.send_code', { token: start.token, channel: 'email' });
    const { accessKey } = await call<{ accessKey: string }>(h, 'documents.signing.verify_code', { token: start.token, otp: mailedCode() });
    await call(h, 'documents.signing.sign', { token: start.token, accessKey, accepted: true });
    const after = await asPatient<{ items: PortalDoc[]; awaitingCount: number }>(h, hc, 'portal.documents.list');
    expect(after.awaitingCount).toBe(1);
    expect(after.items.find((d) => d.id === docA)).toMatchObject({ status: 'signed', awaitingSignature: false });
    const dl = await asPatient<{ url: string; signed: boolean; fileName: string }>(h, hc, 'portal.documents.download', { patientId: helenaA.patientId, documentId: docA });
    expect(dl).toMatchObject({ signed: true });
    expect(dl.url).toMatch(/^\/v1\/files\/[0-9a-f-]+\/content\?v=original&exp=\d+&sig=[0-9a-f]{64}$/);
    expect(dl.fileName).toMatch(/-assinado\.pdf$/);
    await expectCode(asPatient(h, hc, 'portal.documents.sign_start', { patientId: helenaA.patientId, documentId: docA }), 'invalid_state');
  });

  it('never reaches another patient’s documents', async () => {
    await expectCode(asPatient(h, ic, 'portal.documents.download', { patientId: iris.patientId, documentId: docA }), 'not_found');
    await expectCode(asPatient(h, ic, 'portal.documents.download', { patientId: helenaA.patientId, documentId: docA }), 'not_found');
    await expectCode(asPatient(h, ic, 'portal.documents.sign_start', { patientId: iris.patientId, documentId: docB }), 'not_found');
    await expectCode(asPatient(h, hc, 'portal.documents.list', { patientId: iris.patientId }), 'not_found');
    const irisDocs = await asPatient<{ items: PortalDoc[] }>(h, ic, 'portal.documents.list');
    expect(irisDocs.items.every((d) => d.patientId === iris.patientId)).toBe(true);
    // The record list of a principal is checked against the account's active links (never trusted as given).
    const forged = { accountId: hc.accountId, sessionId: newId(), patients: [{ orgId: a.orgId, patientId: iris.patientId }], locale: 'pt-BR' as const };
    await expectCode(portalCall(h, 'portal.documents.list', { patientId: iris.patientId }, { principal: forged }), 'not_found');
    await expectCode(portalCall(h, 'portal.payments.list', {}, { principal: forged }), 'not_found');
  });
});

describe('Pagamentos', () => {
  let open: string;
  let paid: string;
  let expired: string;
  let refunded: string;

  it('lists the patient’s charges in every clinic, with links only while payable', async () => {
    open = (await charge(a, helenaA.patientId, 15_000, 'Consulta de avaliação')).id;
    paid = (await charge(a, helenaA.patientId, 80_000, 'Sessão de bioestimulador')).id;
    expired = (await charge(b, helenaB.patientId, 20_000, 'Retorno')).id;
    refunded = (await charge(b, helenaB.patientId, 30_000, 'Peeling')).id;
    await charge(a, iris.patientId, 9_000, 'Outra paciente');
    await settle(paid, 'paid');
    await settle(expired, 'expired');
    await settle(refunded, 'refunded', 30_000);
    const list = await asPatient<{ items: PortalCharge[]; openCount: number; nextCursor: string | null }>(h, hc, 'portal.payments.list');
    expect(list.openCount).toBe(1);
    const by = new Map(list.items.map((c) => [c.id, c]));
    expect([...by.keys()].sort()).toEqual([open, paid, expired, refunded].sort());
    expect(by.get(open)).toMatchObject({ status: 'open', receiptAvailable: false, clinicName: 'Centro' });
    expect(by.get(open)!.payUrl).toMatch(/\/pagar\/[\w-]+$/);
    expect(by.get(paid)).toMatchObject({ status: 'paid', payUrl: null, receiptAvailable: true });
    expect(by.get(expired)).toMatchObject({ status: 'expired', payUrl: null });
    expect(by.get(refunded)).toMatchObject({ status: 'refunded', payUrl: null, receiptAvailable: true });
    // Nothing of the provider is exposed.
    const raw = JSON.stringify(list);
    for (const k of ['providerChargeRef', 'provider', 'accountId', 'pixCopyPaste', 'checkoutUrl', 'fee']) expect(raw).not.toContain(`"${k}`);
    // A failed attempt stays payable on the same page.
    await settle(open, 'failed');
    const again = await asPatient<{ items: PortalCharge[] }>(h, hc, 'portal.payments.list', { patientId: helenaA.patientId });
    expect(again.items.find((c) => c.id === open)).toMatchObject({ status: 'open', lastAttemptFailed: true });
    // Pages.
    const p1 = await asPatient<{ items: PortalCharge[]; nextCursor: string | null }>(h, hc, 'portal.payments.list', { limit: 3 });
    const p2 = await asPatient<{ items: PortalCharge[]; nextCursor: string | null }>(h, hc, 'portal.payments.list', { limit: 3, cursor: p1.nextCursor! });
    expect([...p1.items, ...p2.items].map((c) => c.id).sort()).toEqual([open, paid, expired, refunded].sort());
    expect(p2.nextCursor).toBeNull();
  });

  it('a past expiry shows as expired even before the provider says so', async () => {
    const c = (await charge(a, helenaA.patientId, 5_000, 'Taxa')).id;
    await sys((tx) => tx.update(paymentCharges).set({ expiresAt: new Date(h.services.now().getTime() - 1_000) }).where(eq(paymentCharges.id, c)));
    const list = await asPatient<{ items: PortalCharge[] }>(h, hc, 'portal.payments.list', { patientId: helenaA.patientId });
    expect(list.items.find((x) => x.id === c)).toMatchObject({ status: 'expired', payUrl: null });
  });

  it('issues the receipt of a paid charge once, and only for the payer', async () => {
    await expectCode(asPatient(h, hc, 'portal.payments.receipt', { patientId: helenaA.patientId, chargeId: open }), 'invalid_state');
    const r1 = await asPatient<{ url: string; sha256: string; fileName: string }>(h, hc, 'portal.payments.receipt', { patientId: helenaA.patientId, chargeId: paid });
    expect(r1.url).toMatch(/^\/v1\/files\/[0-9a-f-]+\/content\?/);
    expect(r1.fileName).toMatch(/^recibo-[0-9a-f]{8}\.pdf$/);
    const r2 = await asPatient<{ sha256: string }>(h, hc, 'portal.payments.receipt', { patientId: helenaA.patientId, chargeId: paid });
    expect(r2.sha256).toBe(r1.sha256);
    expect(await sys((tx) => tx.select().from(paymentReceipts).where(eq(paymentReceipts.chargeId, paid)))).toHaveLength(1);
    // A charge made out without a name carries the patient's own; the clinic's tax ID heads the receipt.
    await sys((tx) => tx.update(paymentCharges).set({ payerName: null }).where(eq(paymentCharges.id, refunded)));
    await call(h, 'org.clinic.update', { clinicId: b.clinicId, taxId: { type: 'br.cnpj', value: '11.222.333/0001-81' } }, { session: b.owner, tenant: { orgId: b.orgId } });
    const refundedReceipt = await asPatient<{ sha256: string }>(h, hc, 'portal.payments.receipt', { patientId: helenaB.patientId, chargeId: refunded });
    expect(refundedReceipt.sha256).toMatch(/^[0-9a-f]{64}$/);
    await expectCode(asPatient(h, hc, 'portal.payments.receipt', { patientId: helenaB.patientId, chargeId: paid }), 'not_found');
    await expectCode(asPatient(h, ic, 'portal.payments.receipt', { patientId: iris.patientId, chargeId: paid }), 'not_found');
    await expectCode(asPatient(h, ic, 'portal.payments.receipt', { patientId: helenaA.patientId, chargeId: paid }), 'not_found');
    // A card payment in instalments.
    const card = (await charge(a, helenaA.patientId, 90_000, 'Pacote de sessões')).id;
    await settle(card, 'paid', 0, 'card', 3);
    expect((await asPatient<{ sha256: string }>(h, hc, 'portal.payments.receipt', { patientId: helenaA.patientId, chargeId: card })).sha256).toMatch(/^[0-9a-f]{64}$/);
    const irisList = await asPatient<{ items: PortalCharge[] }>(h, ic, 'portal.payments.list');
    expect(irisList.items.map((c) => c.patientId)).toEqual([iris.patientId]);
  });
});
