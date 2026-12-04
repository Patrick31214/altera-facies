import { createHash } from 'node:crypto';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { newId, patients, paymentCharges, paymentReceipts, paymentRefunds, storedObjects } from '@af/db';
import { defineAction } from '../actions/define';
import type { ActionContext } from '../actions/types';
import { AppError } from '../errors';
import { L, type Locale, type LocalizedText } from '../i18n/index';
import { formatMoney } from '../money/index';
import { newObjectKey, sealBuffer } from '../platform/envelope';
import { signFileUrl } from '../platform/signed-urls';
import { openText } from './clinical/crypto';
import { partyOf } from './documents/model';
import { renderDocumentPdf } from './documents/pdfa';
import { fmt, formatDate, formatDateTime } from './documents/texts';
import { PORTAL_PERMS } from './portal/permissions';
import { enterRecord, mergePages, recordsOf } from './portal/records';
import { S, iso, isoOrNull, pageLimit, readCursor, zId, zIso, zPageInput } from './shared';

/**
 * The patient's own payments in the portal ("Pagamentos"): the charges their clinics opened for
 * them (payer = the patient record), across every linked clinic. Open ones link to the public
 * payment page; paid ones have a receipt (PDF/A, generated once and kept). Nothing of the
 * provider (references, fees, accounts) is ever shown.
 */
const TAGS = ['portal', 'payments'];
const base = { tags: TAGS, auth: 'patient', tenant: 'none', permission: PORTAL_PERMS.SELF, ai: 'never' } as const;

type ChargeRow = typeof paymentCharges.$inferSelect;
export const zPatientChargeStatus = z.enum(['open', 'processing', 'paid', 'partially_refunded', 'refunded', 'expired', 'canceled', 'disputed']);

/** What a charge's status means to the patient. */
export function patientChargeStatus(s: ChargeRow['status']): z.infer<typeof zPatientChargeStatus> {
  switch (s) {
    case 'pending':
    case 'requires_action':
    case 'failed':
      return 'open';
    case 'processing':
      return 'processing';
    case 'paid':
      return 'paid';
    case 'partially_refunded':
      return 'partially_refunded';
    case 'refunded':
      return 'refunded';
    case 'expired':
      return 'expired';
    case 'canceled':
      return 'canceled';
    case 'disputed':
      return 'disputed';
  }
}

const zPortalCharge = z.object({
  id: zId(),
  patientId: zId(),
  clinicName: z.string(),
  description: z.string(),
  amount: z.object({ amountCents: z.number().int(), currency: z.string() }),
  refunded: z.object({ amountCents: z.number().int(), currency: z.string() }),
  status: zPatientChargeStatus,
  /** The last attempt was not approved (the patient can try again on the same page). */
  lastAttemptFailed: z.boolean(),
  method: z.string().nullable(),
  installments: z.number().int().nullable(),
  maxInstallments: z.number().int(),
  /** The public payment page, only while the charge can be paid. */
  payUrl: z.string().nullable(),
  receiptAvailable: z.boolean(),
  sourceType: z.string().nullable(),
  sourceId: zId().nullable(),
  expiresAt: zIso(),
  paidAt: zIso().nullable(),
  createdAt: zIso(),
});

export function portalChargeOut(ctx: Pick<ActionContext, 'services'>, c: ChargeRow, clinicName: string): z.input<typeof zPortalCharge> {
  const status = patientChargeStatus(c.status);
  const open = status === 'open' && c.expiresAt > ctx.services.now();
  return {
    id: c.id,
    patientId: c.payerPartyId!,
    clinicName,
    description: c.description,
    amount: { amountCents: c.amountCents, currency: c.currency },
    refunded: { amountCents: c.refundedCents, currency: c.currency },
    status: status === 'open' && !open ? 'expired' : status,
    lastAttemptFailed: c.status === 'failed',
    method: c.method,
    installments: c.installments,
    maxInstallments: c.maxInstallments,
    payUrl: open ? `${ctx.services.config.appUrl}/pagar/${c.linkToken}` : null,
    receiptAvailable: c.paidAt !== null,
    sourceType: c.sourceType,
    sourceId: c.sourceId,
    expiresAt: iso(c.expiresAt),
    paidAt: isoOrNull(c.paidAt),
    createdAt: iso(c.createdAt),
  };
}

const patientCharges = (patientId: string) => and(eq(paymentCharges.payerPartyType, 'patient'), eq(paymentCharges.payerPartyId, patientId), eq(paymentCharges.purpose, 'patient'), isNull(paymentCharges.deletedAt));

export const portalPayments = defineAction({
  ...base,
  id: 'portal.payments.list',
  method: 'GET',
  path: '/portal/payments',
  summary: S('Meus pagamentos (todas as clínicas)', 'My payments (every clinic)', 'Mis pagos (todas las clínicas)'),
  audit: 'read',
  input: z.object({ patientId: zId().optional(), ...zPageInput }),
  output: z.object({ items: z.array(zPortalCharge), nextCursor: z.string().nullable(), openCount: z.number().int() }),
  handler: async (ctx, input) => {
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const lists: z.input<typeof zPortalCharge>[][] = [];
    let openCount = 0;
    for (const patientId of recordsOf(ctx, input.patientId)) {
      const rec = await enterRecord(ctx, patientId);
      const rows = await ctx.tx
        .select()
        .from(paymentCharges)
        .where(and(patientCharges(patientId), eq(paymentCharges.organizationId, rec.orgId), cursor ? sql`(${paymentCharges.createdAt}, ${paymentCharges.id}) < (${cursor[0] as string}::timestamptz, ${cursor[1] as string}::uuid)` : undefined))
        .orderBy(desc(paymentCharges.createdAt), desc(paymentCharges.id))
        .limit(limit + 1);
      const [{ n } = { n: 0 }] = await ctx.tx
        .select({ n: sql<number>`count(*)::int` })
        .from(paymentCharges)
        .where(and(patientCharges(patientId), eq(paymentCharges.organizationId, rec.orgId), sql`${paymentCharges.status} in ('pending', 'requires_action', 'failed')`, sql`${paymentCharges.expiresAt} > ${ctx.services.now()}`));
      openCount += n;
      lists.push(rows.map((c) => portalChargeOut(ctx, c, rec.clinicName)));
    }
    return { ...mergePages(lists, (c) => [new Date(c.createdAt), c.id], limit), openCount };
  },
});

const RX = {
  title: L('Recibo de pagamento', 'Payment receipt', 'Recibo de pago'),
  payer: L('Recebemos de', 'Received from', 'Recibimos de'),
  amount: L('Valor', 'Amount', 'Importe'),
  regarding: L('Referente a', 'Regarding', 'Referente a'),
  method: L('Forma de pagamento', 'Payment method', 'Forma de pago'),
  paidAt: L('Pago em', 'Paid on', 'Pagado el'),
  refunded: L('Estornado', 'Refunded', 'Reembolsado'),
  reference: L('Identificador', 'Reference', 'Identificador'),
  statement: L(
    'Declaramos ter recebido de {payer} a importância de {amount}, referente a: {description}.',
    'We declare that we received from {payer} the amount of {amount}, regarding: {description}.',
    'Declaramos haber recibido de {payer} el importe de {amount}, referente a: {description}.',
  ),
  provider: L(
    'Pagamento processado pela plataforma de pagamentos da clínica. Este recibo foi gerado eletronicamente.',
    'Payment processed by the clinic’s payment platform. This receipt was generated electronically.',
    'Pago procesado por la plataforma de pagos de la clínica. Este recibo fue generado electrónicamente.',
  ),
  footer: L('Recibo · página {page} de {pages}', 'Receipt · page {page} of {pages}', 'Recibo · página {page} de {pages}'),
  signers: L('Assinaturas', 'Signatures', 'Firmas'),
  pix: L('Pix', 'Pix', 'Pix'),
  boleto: L('Boleto', 'Boleto', 'Boleto'),
  card: L('Cartão de crédito', 'Credit card', 'Tarjeta de crédito'),
  debit: L('Cartão de débito', 'Debit card', 'Tarjeta de débito'),
  bank_transfer: L('Transferência', 'Bank transfer', 'Transferencia'),
  installments: L('{n}×', '{n}×', '{n}×'),
};

const METHOD_TEXT: Record<string, LocalizedText> = { pix: RX.pix, boleto: RX.boleto, card: RX.card, debit: RX.debit, bank_transfer: RX.bank_transfer };

/** How it was paid ("Cartão de crédito · 3×"); an unknown method shows as the provider named it. */
export function methodText(method: string | null, installments: number | null, locale: Locale): string {
  const m = METHOD_TEXT[method ?? '']?.[locale] ?? method ?? '—';
  return (installments ?? 1) > 1 ? `${m} · ${fmt(RX.installments, locale, { n: installments! })}` : m;
}

/** The receipt PDF of a paid charge (frozen at first generation, then served from storage). */
async function receiptOf(ctx: ActionContext, c: ChargeRow, payer: string, locale: Locale) {
  const [existing] = await ctx.tx.select().from(paymentReceipts).where(and(eq(paymentReceipts.chargeId, c.id), isNull(paymentReceipts.deletedAt)));
  if (existing) return existing;
  const party = await partyOf(ctx.tx, ctx.services, c.organizationId, c.clinicId);
  const now = ctx.services.now();
  const amount = formatMoney(c.amountCents, c.currency, locale);
  const refundRows = await ctx.tx.select().from(paymentRefunds).where(and(eq(paymentRefunds.chargeId, c.id), eq(paymentRefunds.status, 'succeeded')));
  const id = newId();
  const pdf = await renderDocumentPdf({
    meta: { title: RX.title[locale], author: party.clinicName, subject: 'receipt', documentId: id, createdAt: now, language: locale },
    header: { name: party.clinicName, lines: [...party.address, ...(party.taxId ? [party.taxId] : [])] },
    title: RX.title[locale],
    facts: [
      { label: RX.payer[locale], value: payer },
      { label: RX.amount[locale], value: amount },
      { label: RX.regarding[locale], value: c.description },
      { label: RX.method[locale], value: methodText(c.method, c.installments, locale) },
      { label: RX.paidAt[locale], value: formatDate(c.paidAt!, locale, party.timeZone) },
      ...(refundRows.length ? [{ label: RX.refunded[locale], value: formatMoney(c.refundedCents, c.currency, locale) }] : []),
      { label: RX.reference[locale], value: c.id },
    ],
    blocks: [
      { kind: 'paragraph', text: fmt(RX.statement, locale, { payer, amount, description: c.description }) },
      { kind: 'paragraph', text: `${RX.provider[locale]} ${formatDateTime(now, locale, party.timeZone)}` },
    ],
    closing: null,
    signers: [],
    signersTitle: RX.signers[locale],
    footer: RX.footer[locale],
  });
  const sha256 = createHash('sha256').update(pdf).digest('hex');
  const objectId = newId();
  const objectKey = `objects/${c.organizationId}/payment_receipt/${objectId}`;
  const key = newObjectKey(ctx.services.crypto, objectId);
  const sealed = sealBuffer(key.dek, objectId, 'original', pdf);
  await ctx.services.storage.put(objectKey, sealed.ciphertext, { contentType: 'application/octet-stream' });
  await ctx.tx.insert(storedObjects).values({
    id: objectId,
    organizationId: c.organizationId,
    clinicId: c.clinicId,
    kind: 'payment_receipt',
    clinical: true,
    status: 'available',
    objectKey,
    declaredContentType: 'application/pdf',
    contentType: 'application/pdf',
    byteSize: pdf.length,
    sha256,
    dekCiphertext: key.dekCiphertext,
    iv: sealed.iv,
    authTag: sealed.authTag,
    storedByteSize: sealed.ciphertext.length,
    metadataStripped: true,
    metadata: { chargeId: c.id },
    ownerType: 'payment_charge',
    ownerId: c.id,
    patientId: c.payerPartyId,
    createdBy: null,
  });
  const [row] = await ctx.tx.insert(paymentReceipts).values({ id, organizationId: c.organizationId, chargeId: c.id, objectId, sha256, issuedAt: now }).returning();
  return row!;
}

export const portalReceipt = defineAction({
  ...base,
  id: 'portal.payments.receipt',
  method: 'POST',
  path: '/portal/patients/{patientId}/payments/{chargeId}/receipt',
  summary: S('Recibo de um pagamento (PDF)', 'A payment’s receipt (PDF)', 'Recibo de un pago (PDF)'),
  audit: 'read',
  successStatus: 200,
  rateLimit: { max: 20, windowSeconds: 60, by: 'ip' },
  input: z.object({ patientId: zId(), chargeId: zId() }),
  output: z.object({ url: z.string(), expiresAt: zIso(), fileName: z.string(), sha256: z.string() }),
  handler: async (ctx, input) => {
    const rec = await enterRecord(ctx, input.patientId);
    const [c] = await ctx.tx.select().from(paymentCharges).where(and(eq(paymentCharges.id, input.chargeId), eq(paymentCharges.organizationId, rec.orgId), patientCharges(rec.patientId)));
    if (!c) throw new AppError('not_found', { details: { resource: 'charge' } });
    if (!c.paidAt) throw new AppError('invalid_state', { details: { reason: 'not_paid' } });
    const [p] = await ctx.tx.select({ locale: patients.preferredLocale, name: patients.fullNameCiphertext }).from(patients).where(eq(patients.id, rec.patientId));
    // The name the charge was made out to (the patient's own name for charges opened without one).
    const payer = c.payerName ?? (await openText(ctx.services.crypto, 'patients', 'full_name', rec.patientId, p!.name));
    const receipt = await receiptOf(ctx, c, payer, p!.locale);
    const link = signFileUrl(ctx.services.config.secretKey, receipt.objectId, 'original', ctx.services.now());
    await ctx.audit({ action: 'portal.payments.receipt', targetType: 'payment_charge', targetId: c.id, metadata: { patientId: rec.patientId, receiptId: receipt.id } });
    return { url: link.url, expiresAt: iso(link.expiresAt), fileName: `recibo-${c.id.slice(0, 8)}.pdf`, sha256: receipt.sha256 };
  },
});

export const patientPaymentActions = [portalPayments, portalReceipt];
