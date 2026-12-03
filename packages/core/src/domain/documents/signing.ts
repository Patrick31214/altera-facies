import { randomBytes, randomInt } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { BRAND_NAME } from '@af/config/brand';
import {
  applyContext,
  documentEvidence,
  documents,
  documentSignatures,
  documentSigningRequests,
  newId,
  patientConsents,
  patients,
  withContext,
  type Tx,
} from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext, Services } from '../../actions/types';
import { writeAudit, type AuditEventInput } from '../../audit/writer';
import { hmacSha256, safeEqual, sha256 } from '../../crypto/primitives';
import { AppError } from '../../errors';
import { L, type Locale } from '../../i18n/index';
import { defineNotificationCategory, notify } from '../../platform/notifications';
import { patientMessenger } from '../../platform/patient-messenger';
import { signFileUrl } from '../../platform/signed-urls';
import { hintOf, sealJson, sha256Hex } from '../clinical/crypto';
import { ownScope } from '../clinical/shared';
import { patientEmail, patientWhatsApp } from '../messaging/store';
import { iso, isoOrNull, requireActor, S, zId, zIso, zReason } from '../shared';
import { documentsConfig, sealCredentials, sealUnavailableReason } from './config';
import { documentDetail, namesOf, patientBlock, requestOut, zDocument, zRequest } from './documents';
import { readPdf, storePdf } from './files';
import { documentPatient, firstName, loadDocument, openContent, partyOf, pdfMeta, statusOf, type DocumentContent, type DocumentRow } from './model';
import { signPdf } from './pades';
import { appendEvidencePage } from './pdfa';
import { DOCUMENTS_PERMISSIONS as PERM } from './permissions';
import { sealProducer } from './seal';
import { TAGS } from './template-actions';
import { fmt, formatDateTime, TX } from './texts';

/**
 * The patient's advanced electronic signature. The clinic sends a personal link (WhatsApp or
 * e-mail); on the public page the patient asks for a one-time code sent to their registered
 * contact, confirms it (which unlocks reading the document for a short while) and signs. The
 * evidence (identity shown, contact, times, IP, device, document hash, attempts) becomes a last
 * page and the platform seal (PAdES) covers the document and that page. Links expire, codes are
 * single-use with attempt limits, too many wrong codes lock the request, and the clinic can
 * cancel a pending request at any time.
 */
export const LIMITS = {
  codeDigits: 6,
  codeMinutes: 10,
  attemptsPerCode: 5,
  codesPerRequest: 5,
  resendSeconds: 30,
  failedAttemptsToLock: 10,
  accessMinutes: 30,
} as const;

export const SIGNATURE_CATEGORY = defineNotificationCategory({
  key: 'documents.signature',
  label: L('Assinaturas de documentos', 'Document signatures', 'Firmas de documentos'),
  description: L(
    'Quando um paciente assina um documento que você enviou, ou quando a assinatura é bloqueada.',
    'When a patient signs a document you sent, or when the signature gets locked.',
    'Cuando un paciente firma un documento que usted envió, o cuando la firma se bloquea.',
  ),
  audience: 'staff',
  defaults: { inApp: true, push: true, email: false },
  pushPrivacy: 'generic',
});

type RequestRow = typeof documentSigningRequests.$inferSelect;

const hashToken = (token: string) => sha256(token);
const codeHash = (services: Services, requestId: string, code: string) => hmacSha256(services.config.secretKey, `af/document-otp/v1\n${requestId}\n${code}`);
export const signingUrl = (appUrl: string, token: string) => new URL(`/assinar/${token}`, appUrl).toString();
const documentLink = (d: Pick<DocumentRow, 'id' | 'patientId'>) => `/pacientes/${d.patientId}/documentos/${d.id}`;

async function insertSigningRequest(tx: Tx, d: DocumentRow, o: { channel: RequestRow['channel']; expiresAt: Date; sentBy: string | null; now: Date }) {
  const token = randomBytes(32).toString('base64url');
  const id = newId();
  await tx.insert(documentSigningRequests).values({ id, organizationId: d.organizationId, clinicId: d.clinicId, documentId: d.id, patientId: d.patientId, channel: o.channel, tokenHash: hashToken(token), expiresAt: o.expiresAt, sentBy: o.sentBy, sentAt: o.now });
  return { id, token };
}

/**
 * Opens a signing request for a document that needs the patient's signature, for another module
 * that delivers the link itself (the Beauty Plan's link, or the patient portal where the patient
 * asked for it). A pending request is replaced: only one link works at a time. The caller checks
 * its own permissions; the document must be signable (not archived, not yet signed by the patient).
 */
export async function openSigningRequest(
  ctx: Pick<ActionContext, 'tx' | 'services'>,
  d: DocumentRow,
  o: { channel: RequestRow['channel']; expiresAt: Date; sentBy: string | null; deliveryChannel?: RequestRow['deliveryChannel']; cancelledBy?: string | null },
): Promise<{ id: string; token: string; expiresAt: Date }> {
  sealCredentials();
  const block = patientBlock(d);
  if (block) throw new AppError('invalid_state', { details: { reason: block } });
  const now = ctx.services.now();
  if (o.expiresAt <= now) throw new AppError('validation_failed', { details: { fields: { expiresAt: 'in_the_past' } } });
  await closePendingRequests(ctx, d.id, { reason: 'replaced', by: o.cancelledBy ?? o.sentBy });
  const r = await insertSigningRequest(ctx.tx, d, { channel: o.channel, expiresAt: o.expiresAt, sentBy: o.sentBy, now });
  if (o.deliveryChannel) await ctx.tx.update(documentSigningRequests).set({ deliveryChannel: o.deliveryChannel }).where(eq(documentSigningRequests.id, r.id));
  return { ...r, expiresAt: o.expiresAt };
}

/** Cancels the document's pending request (expired ones become expired); its secrets are erased. */
export async function closePendingRequests(ctx: Pick<ActionContext, 'tx' | 'services'>, documentId: string, o: { reason: string; by: string | null }): Promise<string[]> {
  const now = ctx.services.now();
  const t = documentSigningRequests;
  const rows = await ctx.tx
    .update(t)
    .set({
      status: sql`case when ${t.expiresAt} > ${now} then 'cancelled' else 'expired' end`,
      cancelledAt: sql`case when ${t.expiresAt} > ${now} then ${now}::timestamptz else null end`,
      cancelledBy: sql`case when ${t.expiresAt} > ${now} then ${o.by}::uuid else null end`,
      cancellationReason: sql`case when ${t.expiresAt} > ${now} then ${o.reason} else null end`,
      codeHash: null,
      accessKeyHash: null,
    })
    .where(and(eq(t.documentId, documentId), eq(t.status, 'pending'), isNull(t.deletedAt)))
    .returning({ id: t.id });
  return rows.map((r) => r.id);
}

/** What another module learns when a patient signs a document (inside the signing transaction). */
export interface PatientSignedEvent {
  readonly document: DocumentRow;
  readonly requestId: string;
  readonly signedAt: Date;
  readonly sha256: string;
}
type SignedListener = (ctx: ActionContext, e: PatientSignedEvent) => Promise<void>;
const signedListeners: SignedListener[] = [];
/** Runs `fn` in the same transaction whenever a patient signs a document (e.g. a Beauty Plan's acceptance). */
export function onPatientDocumentSigned(fn: SignedListener): void {
  signedListeners.push(fn);
}

// ── Staff: send and cancel ───────────────────────────────────────────────────────────
export const sendForSignature = defineAction({
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  id: 'documents.signing.send',
  method: 'POST',
  path: '/documents/{documentId}/signing-requests',
  summary: S('Enviar documento para o paciente assinar', 'Send the document for the patient to sign', 'Enviar el documento para que el paciente firme'),
  permission: PERM.SIGNATURE_REQUEST,
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 201,
  input: z.object({
    documentId: zId(),
    channel: z.enum(['whatsapp', 'email']),
    expiresInDays: z.number().int().min(1).max(30).optional(),
    replacePending: z.boolean().default(false),
  }),
  output: z.object({ request: zRequest, signingUrl: z.string(), document: zDocument }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    // Refused up front when the platform seal is missing: a signature could never be completed.
    sealCredentials();
    const d = await loadDocument(ctx, input.documentId, { lock: true });
    const patient = await documentPatient(ctx, PERM.SIGNATURE_REQUEST, d);
    if (patient.deletedAt) throw new AppError('invalid_state', { details: { reason: 'patient_archived' } });
    const block = patientBlock(d);
    if (block) throw new AppError('invalid_state', { details: { reason: block } });
    const now = ctx.services.now();
    const [pending] = await ctx.tx.select().from(documentSigningRequests).where(and(eq(documentSigningRequests.documentId, d.id), eq(documentSigningRequests.status, 'pending'), isNull(documentSigningRequests.deletedAt))).for('update');
    if (pending) {
      if (!input.replacePending && pending.expiresAt > now) throw new AppError('conflict', { details: { reason: 'pending_request', requestId: pending.id } });
      await ctx.tx
        .update(documentSigningRequests)
        .set(pending.expiresAt > now ? { status: 'cancelled', cancelledAt: now, cancelledBy: actor.userId, cancellationReason: 'replaced', codeHash: null, accessKeyHash: null } : { status: 'expired', codeHash: null, accessKeyHash: null })
        .where(eq(documentSigningRequests.id, pending.id));
    }
    const c = { tx: ctx.tx, services: ctx.services };
    const email = input.channel === 'email' ? await patientEmail(c, patient.id) : null;
    if (input.channel === 'email' && !email) throw new AppError('validation_failed', { details: { fields: { channel: 'no_email' } } });
    if (input.channel === 'whatsapp' && !(await patientWhatsApp(c, patient.id))) throw new AppError('validation_failed', { details: { fields: { channel: 'no_whatsapp' } } });
    const expiresAt = new Date(now.getTime() + (input.expiresInDays ?? documentsConfig().requestTtlDays) * 86_400_000);
    const { id, token } = await insertSigningRequest(ctx.tx, d, { channel: input.channel, expiresAt, sentBy: actor.userId, now });
    const url = signingUrl(ctx.services.config.appUrl, token);
    const party = await partyOf(ctx.tx, ctx.services, d.organizationId, d.clinicId);
    const content = await openContent(ctx.services, d);
    const locale = patient.preferredLocale;
    const params = { firstName: firstName(content.patientName), clinic: party.clinicName, title: d.title, url, expires: formatDateTime(expiresAt, locale, party.timeZone) };
    const text = fmt(TX.linkMessage, locale, params);
    let delivery: 'whatsapp' | 'email' | 'portal';
    if (email) {
      // Transactional: the document the patient is asked to sign (no marketing consent involved).
      ctx.afterCommit(() => ctx.services.mailer.send({ to: email, subject: fmt(TX.linkSubject, locale, params), text, kind: 'notification' }));
      delivery = 'email';
    } else {
      const sent = await patientMessenger().send(ctx, {
        orgId: d.organizationId,
        clinicId: d.clinicId,
        patientId: patient.id,
        purpose: 'document',
        text,
        template: { key: 'document_signature_link', params: [params.firstName, params.clinic, params.title, url] },
        preferredChannel: 'whatsapp',
        source: { type: 'document_signing_request', id },
        actorUserId: actor.userId,
      });
      delivery = sent.channel;
    }
    const [row] = await ctx.tx.update(documentSigningRequests).set({ deliveryChannel: delivery }).where(eq(documentSigningRequests.id, id)).returning();
    await ctx.audit({ action: 'documents.signing.send', targetType: 'document', targetId: d.id, after: { requestId: id, channel: input.channel, deliveryChannel: delivery, expiresAt: iso(expiresAt), replaced: pending?.id ?? null } });
    return { request: requestOut(row!, await namesOf(ctx, [actor.userId])), signingUrl: url, document: await documentDetail(ctx, await loadDocument(ctx, d.id)) };
  },
});

export const cancelSigningRequest = defineAction({
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  id: 'documents.signing.cancel',
  method: 'POST',
  path: '/documents/{documentId}/signing-requests/{requestId}/cancel',
  summary: S('Cancelar pedido de assinatura', 'Cancel a signing request', 'Cancelar la solicitud de firma'),
  permission: PERM.SIGNATURE_REQUEST,
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ documentId: zId(), requestId: zId(), reason: zReason() }),
  output: zDocument,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const d = await loadDocument(ctx, input.documentId);
    await documentPatient(ctx, PERM.SIGNATURE_REQUEST, d);
    const [r] = await ctx.tx.select().from(documentSigningRequests).where(and(eq(documentSigningRequests.id, input.requestId), eq(documentSigningRequests.documentId, d.id))).for('update');
    if (!r) throw new AppError('not_found', { details: { resource: 'signing_request' } });
    if (r.status !== 'pending') throw new AppError('invalid_state', { details: { reason: `request_${r.status}` } });
    await ctx.tx
      .update(documentSigningRequests)
      .set({ status: 'cancelled', cancelledAt: ctx.services.now(), cancelledBy: actor.userId, cancellationReason: input.reason, codeHash: null, accessKeyHash: null })
      .where(eq(documentSigningRequests.id, r.id));
    await ctx.audit({ action: 'documents.signing.cancel', targetType: 'document', targetId: d.id, reason: input.reason, metadata: { requestId: r.id } });
    return documentDetail(ctx, d);
  },
});

// ── Public: the patient's page ───────────────────────────────────────────────────────
interface Loaded {
  readonly req: RequestRow;
  readonly doc: DocumentRow;
  readonly locale: Locale;
}

async function byToken(ctx: ActionContext, token: string, lock = false): Promise<Loaded> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new AppError('not_found', { details: { resource: 'signing_request' } });
  const q = ctx.tx.select().from(documentSigningRequests).where(and(eq(documentSigningRequests.tokenHash, hashToken(token)), isNull(documentSigningRequests.deletedAt)));
  const [req] = lock ? await q.for('update') : await q;
  if (!req) throw new AppError('not_found', { details: { resource: 'signing_request' } });
  // From here on, row-level security shows only this organization.
  await applyContext(ctx.tx, { scope: 'tenant', userId: null, orgId: req.organizationId });
  const [doc] = await ctx.tx.select().from(documents).where(eq(documents.id, req.documentId));
  const [p] = await ctx.tx.select({ locale: patients.preferredLocale }).from(patients).where(eq(patients.id, req.patientId));
  return { req, doc: doc!, locale: p?.locale ?? doc!.locale };
}

const effectiveStatus = (r: RequestRow, now: Date): RequestRow['status'] => (r.status === 'pending' && r.expiresAt <= now ? 'expired' : r.status);

function assertOpen(r: RequestRow, now: Date) {
  const s = effectiveStatus(r, now);
  if (s === 'expired') throw new AppError('link_expired');
  if (s === 'cancelled' || s === 'locked') throw new AppError('link_revoked', { details: { reason: s } });
  if (s === 'signed') throw new AppError('invalid_state', { details: { reason: 'already_signed' } });
}

/** Audit for the public steps: the actor is the patient behind the link. */
async function patientAudit(ctx: ActionContext, l: Loaded, action: string, outcome: AuditEventInput['outcome'], extra: Partial<AuditEventInput> = {}, tx: Tx = ctx.tx) {
  await writeAudit(tx, {
    action,
    outcome,
    actorType: 'patient',
    organizationId: l.req.organizationId,
    clinicId: l.req.clinicId,
    targetType: 'document',
    targetId: l.req.documentId,
    ip: ctx.request.ip,
    userAgent: ctx.request.userAgent,
    requestId: ctx.request.requestId,
    ...extra,
    metadata: { signingRequestId: l.req.id, patientId: l.req.patientId, ...(extra.metadata ?? {}) },
  });
}

/** Writes that must survive the caller's rollback (attempt counters, lockout); hooks run after its commit. */
async function detached(services: Services, orgId: string, fn: (tx: Tx, afterCommit: (f: () => Promise<void>) => void) => Promise<void>) {
  const after: (() => Promise<void>)[] = [];
  await withContext(services.db, { scope: 'tenant', userId: null, orgId }, (tx) => fn(tx, (f) => after.push(f)));
  for (const f of after) {
    try {
      await f();
    } catch (error) {
      console.error('[documents] after-commit hook failed', error);
    }
  }
}

async function channelsOf(ctx: ActionContext, patientId: string) {
  const c = { tx: ctx.tx, services: ctx.services };
  const [phone, email] = await Promise.all([patientWhatsApp(c, patientId), patientEmail(c, patientId)]);
  return [...(phone ? [{ channel: 'whatsapp' as const, hint: hintOf(phone) }] : []), ...(email ? [{ channel: 'email' as const, hint: hintOf(email) }] : [])];
}

const zPublicView = z.object({
  status: z.enum(['pending', 'signed', 'cancelled', 'expired', 'locked']),
  clinicName: z.string(),
  documentTitle: z.string(),
  patientFirstName: z.string(),
  locale: z.enum(['pt-BR', 'en', 'es']),
  expiresAt: zIso(),
  channels: z.array(z.object({ channel: z.enum(['whatsapp', 'email']), hint: z.string() })),
  code: z
    .object({ sentAt: zIso(), expiresAt: zIso(), channel: z.enum(['whatsapp', 'email', 'portal']), hint: z.string().nullable(), resendAt: zIso(), attemptsLeft: z.number().int(), codesLeft: z.number().int() })
    .nullable(),
  signedAt: zIso().nullable(),
  sealAvailable: z.boolean(),
});

async function publicView(ctx: ActionContext, l: Loaded) {
  const now = ctx.services.now();
  const status = effectiveStatus(l.req, now);
  const party = await partyOf(ctx.tx, ctx.services, l.doc.organizationId, l.doc.clinicId);
  const content = await openContent(ctx.services, l.doc);
  const r = l.req;
  return {
    status,
    clinicName: party.clinicName,
    documentTitle: l.doc.title,
    patientFirstName: firstName(content.patientName),
    locale: l.locale,
    expiresAt: iso(r.expiresAt),
    channels: status === 'pending' ? await channelsOf(ctx, r.patientId) : [],
    code:
      status === 'pending' && r.codeSentAt && r.codeExpiresAt && r.codeChannel
        ? {
            sentAt: iso(r.codeSentAt),
            expiresAt: iso(r.codeExpiresAt),
            channel: r.codeChannel,
            hint: r.codeDestinationHint,
            resendAt: iso(new Date(r.codeSentAt.getTime() + LIMITS.resendSeconds * 1000)),
            attemptsLeft: r.codeHash ? Math.max(0, LIMITS.attemptsPerCode - r.codeAttempts) : 0,
            codesLeft: Math.max(0, LIMITS.codesPerRequest - r.codesSent),
          }
        : null,
    signedAt: isoOrNull(r.signedAt),
    sealAvailable: sealUnavailableReason() === null,
  };
}

const publicBase = {
  tags: TAGS,
  auth: 'public' as const,
  tenant: 'none' as const,
  permission: null,
  dbScope: 'system' as const,
  audit: 'none' as const,
  ai: 'never' as const,
};
const zToken = z.string().max(64);

export const viewSigning = defineAction({
  ...publicBase,
  id: 'documents.signing.view',
  method: 'GET',
  path: '/documents/signing/{token}',
  summary: S('Ver o pedido de assinatura (link do paciente)', 'View a signing request (patient link)', 'Ver la solicitud de firma (enlace del paciente)'),
  rateLimit: { max: 30, windowSeconds: 60, by: 'ip' },
  input: z.object({ token: zToken }),
  output: zPublicView,
  handler: async (ctx, input) => {
    const l = await byToken(ctx, input.token, true);
    if (!l.req.openedAt && effectiveStatus(l.req, ctx.services.now()) === 'pending') {
      const [req] = await ctx.tx.update(documentSigningRequests).set({ openedAt: ctx.services.now() }).where(eq(documentSigningRequests.id, l.req.id)).returning();
      await patientAudit(ctx, l, 'documents.signing.opened', 'success');
      return publicView(ctx, { ...l, req: req! });
    }
    return publicView(ctx, l);
  },
});

export const sendSigningCode = defineAction({
  ...publicBase,
  id: 'documents.signing.send_code',
  method: 'POST',
  path: '/documents/signing/{token}/code',
  summary: S('Enviar o código de assinatura (link do paciente)', 'Send the signing code (patient link)', 'Enviar el código de firma (enlace del paciente)'),
  successStatus: 200,
  rateLimit: { max: 6, windowSeconds: 60, by: 'ip' },
  input: z.object({ token: zToken, channel: z.enum(['whatsapp', 'email']) }),
  output: zPublicView,
  handler: async (ctx, input) => {
    const l = await byToken(ctx, input.token, true);
    const now = ctx.services.now();
    assertOpen(l.req, now);
    const r = l.req;
    if (r.codesSent >= LIMITS.codesPerRequest) throw new AppError('rate_limited', { details: { reason: 'too_many_codes' } });
    if (r.codeSentAt && now.getTime() - r.codeSentAt.getTime() < LIMITS.resendSeconds * 1000) {
      throw new AppError('rate_limited', { details: { retryAfterSeconds: Math.ceil((r.codeSentAt.getTime() + LIMITS.resendSeconds * 1000 - now.getTime()) / 1000) } });
    }
    const c = { tx: ctx.tx, services: ctx.services };
    const destination = input.channel === 'email' ? await patientEmail(c, r.patientId) : await patientWhatsApp(c, r.patientId);
    if (!destination) throw new AppError('validation_failed', { details: { fields: { channel: input.channel === 'email' ? 'no_email' : 'no_whatsapp' } } });
    const code = String(randomInt(0, 10 ** LIMITS.codeDigits)).padStart(LIMITS.codeDigits, '0');
    const party = await partyOf(ctx.tx, ctx.services, l.doc.organizationId, l.doc.clinicId);
    const params = { title: l.doc.title, code, minutes: LIMITS.codeMinutes, clinic: party.clinicName };
    const text = fmt(TX.codeMessage, l.locale, params);
    let delivered: 'whatsapp' | 'email' | 'portal';
    if (input.channel === 'email') {
      ctx.afterCommit(() => ctx.services.mailer.send({ to: destination, subject: fmt(TX.codeSubject, l.locale, params), text, kind: 'security_notice' }));
      delivered = 'email';
    } else {
      const sent = await patientMessenger().send(ctx, {
        orgId: r.organizationId,
        clinicId: r.clinicId,
        patientId: r.patientId,
        purpose: 'otp',
        text,
        template: { key: 'document_signature_code', params: [code] },
        preferredChannel: 'whatsapp',
        source: { type: 'document_signing_request', id: r.id },
        actorUserId: null,
      });
      // A code left in the portal inbox cannot be read on this page: refused (nothing is stored).
      if (sent.channel === 'portal') throw new AppError('channel_not_connected', { details: { reason: 'whatsapp_unavailable' } });
      delivered = sent.channel;
    }
    const [req] = await ctx.tx
      .update(documentSigningRequests)
      .set({
        codeHash: codeHash(ctx.services, r.id, code),
        codeExpiresAt: new Date(now.getTime() + LIMITS.codeMinutes * 60_000),
        codeSentAt: now,
        codeChannel: delivered,
        codeDestinationHint: hintOf(destination),
        codeAttempts: 0,
        codesSent: r.codesSent + 1,
      })
      .where(eq(documentSigningRequests.id, r.id))
      .returning();
    await patientAudit(ctx, l, 'documents.signing.send_code', 'success', { metadata: { channel: delivered, codesSent: r.codesSent + 1 } });
    return publicView(ctx, { ...l, req: req! });
  },
});

function contentView(content: DocumentContent) {
  return { header: content.header, facts: content.facts, blocks: content.blocks, closing: content.closing, signers: content.signers };
}

const zReading = z.object({
  accessKey: z.string(),
  accessExpiresAt: zIso(),
  title: z.string(),
  content: zDocument.shape.content,
  pdfUrl: z.string(),
  pageCount: z.number().int(),
  sha256: z.string(),
});

async function reading(ctx: ActionContext, l: Loaded, accessKey: string, accessExpiresAt: Date) {
  const content = await openContent(ctx.services, l.doc);
  return {
    accessKey,
    accessExpiresAt: iso(accessExpiresAt),
    title: l.doc.title,
    content: contentView(content),
    pdfUrl: signFileUrl(ctx.services.config.secretKey, l.doc.currentObjectId, 'original', ctx.services.now()).url,
    pageCount: l.doc.pageCount,
    sha256: l.doc.currentSha256,
  };
}

export const verifySigningCode = defineAction({
  ...publicBase,
  id: 'documents.signing.verify_code',
  method: 'POST',
  path: '/documents/signing/{token}/verify',
  summary: S('Confirmar o código de assinatura (link do paciente)', 'Confirm the signing code (patient link)', 'Confirmar el código de firma (enlace del paciente)'),
  successStatus: 200,
  rateLimit: { max: 10, windowSeconds: 60, by: 'ip' },
  input: z.object({ token: zToken, otp: z.string().regex(/^\d{6}$/) }),
  output: zReading,
  handler: async (ctx, input) => {
    // No row lock here: a wrong attempt is counted in its own transaction (this one rolls back).
    const l = await byToken(ctx, input.token);
    const now = ctx.services.now();
    assertOpen(l.req, now);
    const r = l.req;
    if (!r.codeHash || !r.codeExpiresAt) throw new AppError('otp_invalid', { details: { reason: 'no_code' } });
    if (r.codeExpiresAt <= now) throw new AppError('otp_invalid', { details: { reason: 'code_expired' } });
    if (!safeEqual(codeHash(ctx.services, r.id, input.otp), r.codeHash)) {
      let state = { attempts: r.codeAttempts + 1, locked: false };
      await detached(ctx.services, r.organizationId, async (tx, afterCommit) => {
        const t = documentSigningRequests;
        const [row] = await tx
          .update(t)
          .set({
            codeAttempts: sql`${t.codeAttempts} + 1`,
            failedAttempts: sql`${t.failedAttempts} + 1`,
            codeHash: sql`case when ${t.codeAttempts} + 1 >= ${LIMITS.attemptsPerCode} or ${t.failedAttempts} + 1 >= ${LIMITS.failedAttemptsToLock} then null else ${t.codeHash} end`,
            status: sql`case when ${t.failedAttempts} + 1 >= ${LIMITS.failedAttemptsToLock} then 'locked' else ${t.status} end`,
            accessKeyHash: sql`case when ${t.failedAttempts} + 1 >= ${LIMITS.failedAttemptsToLock} then null else ${t.accessKeyHash} end`,
          })
          .where(and(eq(t.id, r.id), eq(t.status, 'pending')))
          .returning({ attempts: t.codeAttempts, failed: t.failedAttempts, status: t.status });
        if (!row) return;
        state = { attempts: row.attempts, locked: row.status === 'locked' };
        await patientAudit(ctx, l, 'documents.signing.verify_code', 'failure', { reason: state.locked ? 'locked' : 'otp_invalid', metadata: { failedAttempts: row.failed } }, tx);
        if (state.locked && r.sentBy) {
          await notify({ tx, services: ctx.services, afterCommit }, {
            userIds: [r.sentBy],
            category: SIGNATURE_CATEGORY.key,
            orgId: r.organizationId,
            clinicId: r.clinicId,
            title: TX.lockedTitle,
            body: TX.lockedBody,
            params: { title: l.doc.title },
            link: documentLink(l.doc),
            priority: 'high',
            source: { type: 'document_signing_locked', id: r.id },
          });
        }
      });
      if (state.locked) throw new AppError('link_revoked', { details: { reason: 'locked' } });
      throw new AppError('otp_invalid', { details: { reason: 'wrong_code', attemptsLeft: Math.max(0, LIMITS.attemptsPerCode - state.attempts) } });
    }
    const accessKey = randomBytes(32).toString('base64url');
    const accessExpiresAt = new Date(now.getTime() + LIMITS.accessMinutes * 60_000);
    // Single use: only the request still holding this very code is unlocked.
    const [ok] = await ctx.tx
      .update(documentSigningRequests)
      .set({ codeHash: null, codeVerifiedAt: now, accessKeyHash: sha256(accessKey), accessExpiresAt })
      .where(and(eq(documentSigningRequests.id, r.id), eq(documentSigningRequests.status, 'pending'), eq(documentSigningRequests.codeHash, r.codeHash)))
      .returning({ id: documentSigningRequests.id });
    if (!ok) throw new AppError('otp_invalid', { details: { reason: 'no_code' } });
    await patientAudit(ctx, l, 'documents.signing.verify_code', 'success', { metadata: { channel: r.codeChannel } });
    return reading(ctx, l, accessKey, accessExpiresAt);
  },
});

function assertAccess(r: RequestRow, accessKey: string, now: Date) {
  if (!r.accessKeyHash || !r.accessExpiresAt || !/^[A-Za-z0-9_-]{43}$/.test(accessKey) || !safeEqual(sha256(accessKey), r.accessKeyHash)) throw new AppError('otp_invalid', { details: { reason: 'access_invalid' } });
  if (r.accessExpiresAt <= now) throw new AppError('otp_invalid', { details: { reason: 'access_expired' } });
}

/**
 * A patient's signing link for another module's public page (the Beauty Plan's): row-level
 * security switches to its organization. With `accessKey`, the link must still be open and the
 * patient must have confirmed the one-time code (the same gate as reading the document).
 */
export async function signingLinkOf(ctx: ActionContext, token: string, accessKey?: string): Promise<{ request: RequestRow; document: DocumentRow; locale: Locale; status: RequestRow['status'] }> {
  const l = await byToken(ctx, token);
  const now = ctx.services.now();
  if (accessKey !== undefined) {
    assertOpen(l.req, now);
    assertAccess(l.req, accessKey, now);
  }
  return { request: l.req, document: l.doc, locale: l.locale, status: effectiveStatus(l.req, now) };
}

export const readSigningDocument = defineAction({
  ...publicBase,
  id: 'documents.signing.read',
  method: 'POST',
  path: '/documents/signing/{token}/read',
  summary: S('Ler o documento a assinar (link do paciente)', 'Read the document to sign (patient link)', 'Leer el documento a firmar (enlace del paciente)'),
  successStatus: 200,
  rateLimit: { max: 30, windowSeconds: 60, by: 'ip' },
  input: z.object({ token: zToken, accessKey: z.string().max(64) }),
  output: zReading,
  handler: async (ctx, input) => {
    const l = await byToken(ctx, input.token);
    const now = ctx.services.now();
    assertOpen(l.req, now);
    assertAccess(l.req, input.accessKey, now);
    return reading(ctx, l, input.accessKey, l.req.accessExpiresAt!);
  },
});

const zSigned = z.object({ status: z.literal('signed'), signedAt: zIso(), downloadUrl: z.string(), fileName: z.string(), sha256: z.string() });

export const signAsPatient = defineAction({
  ...publicBase,
  id: 'documents.signing.sign',
  method: 'POST',
  path: '/documents/signing/{token}/sign',
  summary: S('Assinar o documento (link do paciente)', 'Sign the document (patient link)', 'Firmar el documento (enlace del paciente)'),
  successStatus: 200,
  rateLimit: { max: 10, windowSeconds: 60, by: 'ip' },
  input: z.object({ token: zToken, accessKey: z.string().max(64), accepted: z.literal(true) }),
  output: zSigned,
  handler: async (ctx, input) => {
    const l = await byToken(ctx, input.token, true);
    const now = ctx.services.now();
    assertOpen(l.req, now);
    assertAccess(l.req, input.accessKey, now);
    const creds = sealCredentials();
    const [doc] = await ctx.tx.select().from(documents).where(eq(documents.id, l.doc.id)).for('update');
    const d = doc!;
    if (d.deletedAt) throw new AppError('link_revoked', { details: { reason: 'cancelled' } });
    if (d.patientSignedAt || !d.requiresPatientSignature) throw new AppError('invalid_state', { details: { reason: 'already_signed' } });
    // The patient signs the original (professionals sign afterwards, over the sealed file).
    if (d.currentObjectId !== d.originalObjectId) throw new AppError('invalid_state', { details: { reason: 'document_already_signed' } });
    const r = l.req;
    const content = await openContent(ctx.services, d);
    const party = await partyOf(ctx.tx, ctx.services, d.organizationId, d.clinicId);
    const loc = d.locale;
    const tz = party.timeZone;
    const evidenceId = newId();
    const evidence = {
      v: 1,
      kind: 'patient_otp',
      requestId: r.id,
      documentId: d.id,
      documentTitle: d.title,
      documentSha256: d.originalSha256,
      signer: { name: content.patientName, document: content.patientDocument },
      link: { channel: r.channel, deliveryChannel: r.deliveryChannel, sentAt: iso(r.sentAt), sentBy: r.sentBy, expiresAt: iso(r.expiresAt), openedAt: isoOrNull(r.openedAt) },
      code: { channel: r.codeChannel, destination: r.codeDestinationHint, sentAt: isoOrNull(r.codeSentAt), verifiedAt: isoOrNull(r.codeVerifiedAt), codesSent: r.codesSent, failedAttempts: r.failedAttempts },
      signedAt: iso(now),
      ip: ctx.request.ip,
      userAgent: ctx.request.userAgent,
      accepted: true,
    };
    const evidenceSha256 = sha256Hex(JSON.stringify(evidence));
    const dt = (x: Date | null) => (x ? formatDateTime(x, loc, tz) : '—');
    const channel = (x: string | null) => (x ? TX[`channel_${x}` as 'channel_email'][loc] : '—');
    const withEvidence = await appendEvidencePage(await readPdf(ctx.tx, ctx.services, d.originalObjectId, d.originalSha256), {
      meta: pdfMeta(d, party),
      modifiedAt: now,
      title: TX.evidenceTitle[loc],
      intro: TX.evidenceIntro[loc],
      rows: [
        { label: TX.evSigner[loc], value: content.patientName },
        ...(content.patientDocument ? [{ label: TX.evSignerDocument[loc], value: content.patientDocument }] : []),
        { label: TX.evDocument[loc], value: `${d.title} · ${d.id}` },
        { label: TX.evDocumentHash[loc], value: d.originalSha256 },
        { label: TX.evLinkSent[loc], value: `${dt(r.sentAt)} · ${channel(r.deliveryChannel ?? r.channel)}` },
        { label: TX.evOpened[loc], value: dt(r.openedAt) },
        { label: TX.evCodeSent[loc], value: dt(r.codeSentAt) },
        { label: TX.evCodeDestination[loc], value: `${channel(r.codeChannel)} · ${r.codeDestinationHint ?? '—'}` },
        { label: TX.evCodeVerified[loc], value: dt(r.codeVerifiedAt) },
        { label: TX.evSigned[loc], value: dt(now) },
        { label: TX.evAttempts[loc], value: `${r.codesSent} · ${r.failedAttempts}` },
        { label: TX.evIp[loc], value: ctx.request.ip ?? '—' },
        { label: TX.evDevice[loc], value: (ctx.request.userAgent ?? '—').slice(0, 300) },
        { label: TX.evRequest[loc], value: `${r.id} · ${evidenceSha256}` },
      ],
      note: fmt(TX.evNote, loc, { brand: BRAND_NAME }),
      footer: fmt(TX.footer, loc, { title: d.title }),
    });
    const sealed = await signPdf(withEvidence, { name: creds.cert.subject, reason: TX.sealReason[loc], location: party.city ?? party.clinicName, contactInfo: party.clinicName, signingTime: now }, sealProducer(creds));
    const stored = await storePdf(ctx.tx, ctx.services, { orgId: d.organizationId, clinicId: d.clinicId, patientId: d.patientId, documentId: d.id, bytes: sealed, createdBy: null, revision: 'patient_seal' });
    await ctx.tx.insert(documentEvidence).values({ id: evidenceId, organizationId: d.organizationId, documentId: d.id, requestId: r.id, kind: 'patient_otp', evidenceCiphertext: sealJson(ctx.services.crypto, 'document_evidence', 'evidence', evidenceId, evidence), evidenceSha256 });
    const signatureId = newId();
    await ctx.tx.insert(documentSignatures).values({
      id: signatureId,
      organizationId: d.organizationId,
      documentId: d.id,
      kind: 'patient_seal',
      signerName: content.patientName,
      signerCpfHint: content.patientDocument ? hintOf(content.patientDocument) : null,
      certificateSubject: creds.cert.subject,
      certificateIssuer: creds.cert.issuer,
      certificateSerial: creds.cert.serialHex,
      certificateSha256: creds.cert.sha256,
      certificateNotAfter: creds.cert.notAfter,
      chainTrust: 'platform',
      evidenceId,
      inputSha256: d.originalSha256,
      outputSha256: stored.sha256,
      outputObjectId: stored.objectId,
      signedAt: now,
    });
    await ctx.tx.update(documentSigningRequests).set({ status: 'signed', signedAt: now, evidenceId, accessKeyHash: null, codeHash: null }).where(eq(documentSigningRequests.id, r.id));
    const next = { ...d, patientSignedAt: now };
    await ctx.tx.update(documents).set({ patientSignedAt: now, status: statusOf(next), currentObjectId: stored.objectId, currentSha256: stored.sha256, pageCount: d.pageCount + 1 }).where(eq(documents.id, d.id));
    // Consents granted by signing (revoking one later keeps this document and records the revocation).
    const version = d.templateVersionId ? (await ctx.tx.execute<{ number: number; key: string | null }>(sql`select v.number, t.template_key as key from document_template_versions v join document_templates t on t.id = v.template_id where v.id = ${d.templateVersionId}`)).rows[0] : undefined;
    const textVersion = `${version?.key ?? d.templateId ?? 'document'}@v${version?.number ?? 1}`;
    if (d.consentPurposes.length) {
      await ctx.tx.insert(patientConsents).values(
        d.consentPurposes.map((purpose) => ({
          id: newId(),
          patientId: d.patientId,
          organizationId: d.organizationId,
          clinicId: d.clinicId,
          purpose,
          textVersion,
          method: 'signed' as const,
          sessionId: d.sessionId,
          documentId: d.id,
          grantedAt: now,
          recordedBy: null,
          evidence: { documentId: d.id, signingRequestId: r.id, evidenceId, evidenceSha256, documentSha256: stored.sha256 },
        })),
      );
    }
    if (r.sentBy) {
      await notify(ctx, {
        userIds: [r.sentBy],
        category: SIGNATURE_CATEGORY.key,
        orgId: d.organizationId,
        clinicId: d.clinicId,
        title: TX.signedTitle,
        params: { patient: firstName(content.patientName), title: d.title },
        link: documentLink(d),
        source: { type: 'document_signed', id: r.id },
      });
    }
    await patientAudit(ctx, l, 'documents.signing.sign', 'success', { after: { evidenceId, evidenceSha256, signatureId, sha256: stored.sha256, consents: d.consentPurposes } });
    for (const fn of signedListeners) await fn(ctx, { document: { ...d, patientSignedAt: now, status: statusOf(next), currentObjectId: stored.objectId, currentSha256: stored.sha256 }, requestId: r.id, signedAt: now, sha256: stored.sha256 });
    const link = signFileUrl(ctx.services.config.secretKey, stored.objectId, 'original', now);
    return { status: 'signed' as const, signedAt: iso(now), downloadUrl: link.url, fileName: `${d.title.normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').toLowerCase().slice(0, 60) || 'documento'}-assinado.pdf`, sha256: stored.sha256 };
  },
});

/** Pending requests past their expiry become 'expired' (repeating job). */
export async function expireSigningRequests(services: Services): Promise<number> {
  return withContext(services.db, { scope: 'system' }, async (tx) => {
    const rows = await tx
      .update(documentSigningRequests)
      .set({ status: 'expired', codeHash: null, accessKeyHash: null })
      .where(and(eq(documentSigningRequests.status, 'pending'), sql`${documentSigningRequests.expiresAt} <= ${services.now()}`))
      .returning({ id: documentSigningRequests.id, organizationId: documentSigningRequests.organizationId, documentId: documentSigningRequests.documentId });
    for (const r of rows) {
      await writeAudit(tx, { action: 'documents.signing.expired', outcome: 'success', actorType: 'system', organizationId: r.organizationId, targetType: 'document', targetId: r.documentId, metadata: { signingRequestId: r.id } });
    }
    return rows.length;
  });
}

export const signingActions = [sendForSignature, cancelSigningRequest, viewSigning, sendSigningCode, verifySigningCode, readSigningDocument, signAsPatient];
