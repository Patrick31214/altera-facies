import { createHash, randomBytes, X509Certificate } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { applyContext, clinicalRecords, documentIcpSessions, documents, documentSignatures, newId, users, withContext } from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext, Services } from '../../actions/types';
import { writeAudit } from '../../audit/writer';
import { sha256 } from '../../crypto/primitives';
import { AppError } from '../../errors';
import type { Locale } from '../../i18n/index';
import { hintOf, openText, sealText, sha256Hex } from '../clinical/crypto';
import { recordCanonical, recordView, registerRecordSignatureVerifier } from '../clinical/records';
import { loadPatient, ownScope, requireOn, assertPatientAccess } from '../clinical/shared';
import { iso, requireActor, S, zId, zIso } from '../shared';
import { buildSignedData, CertificateError, signedAttributes, validateIcpChain, verifyRaw, type CertInfo } from './cms';
import { documentsConfig, pscById } from './config';
import { readPdf, storePdf } from './files';
import { createDocument, documentPatient, loadDocument, partyOf, patientIdDocument, patientName, professionalBlock, statusOf, type DocumentContent, type DocumentRow } from './model';
import { signPdf, verifyPdfSignatures } from './pades';
import { DOCUMENTS_PERMISSIONS as PERM } from './permissions';
import { authorizeUrl, discoverCertificate, ecdsaToDer, exchangeCode, pkcePair, PscError, signHash } from './psc';
import { TAGS } from './template-actions';
import { formatDate, formatDateTime, TX } from './texts';

/**
 * Professionals' ICP-Brasil signatures through a PSC (ITI cloud-signature standard). `start`
 * opens an OAuth 2 + PKCE authorization at the chosen PSC; the PSC sends the professional back to
 * the API callback, which runs `complete`: the code is exchanged, the certificate discovered and
 * its chain validated, the document's hash-to-sign (CMS signed attributes) signed at the PSC, and
 * the PAdES signature added in an incremental update over the current file. A clinical record can
 * be signed the same way (rendered as a document); records.sign then accepts that signature.
 */
const SESSION_MINUTES = 10;
type SessionRow = typeof documentIcpSessions.$inferSelect;

function icpSetup() {
  const cfg = documentsConfig();
  if (!cfg.pscs.length || !cfg.icpRedirectUri) throw new AppError('signature_not_configured', { details: { reason: 'icp_not_configured' } });
  return { cfg, redirectUri: cfg.icpRedirectUri };
}

export const listProviders = defineAction({
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  id: 'documents.icp.providers',
  method: 'GET',
  path: '/documents/icp/providers',
  summary: S('Provedores de assinatura ICP-Brasil', 'ICP-Brasil signature providers', 'Proveedores de firma ICP-Brasil'),
  permission: PERM.SIGNATURE_PROFESSIONAL,
  scope: ownScope,
  stepUp: false,
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: z.object({ ready: z.boolean(), providers: z.array(z.object({ id: z.string(), name: z.string() })) }),
  handler: () => {
    const cfg = documentsConfig();
    return Promise.resolve({ ready: cfg.pscs.length > 0 && !!cfg.icpRedirectUri, providers: cfg.pscs.map((p) => ({ id: p.id, name: p.name })) });
  },
});

/** The clinical record rendered as a document (what the professional signs). */
async function recordDocument(ctx: ActionContext, recordId: string, userId: string): Promise<DocumentRow> {
  const [r] = await ctx.tx.select().from(clinicalRecords).where(and(eq(clinicalRecords.id, recordId), eq(clinicalRecords.organizationId, ctx.tenant.orgId!), isNull(clinicalRecords.deletedAt))).for('update');
  if (!r) throw new AppError('not_found', { details: { resource: 'record' } });
  if (r.professionalId !== userId) throw new AppError('permission_denied', { details: { reason: 'not_the_professional' } });
  requireOn(ctx, 'clinical.record.sign', r.clinicId, r.professionalId);
  if (r.status === 'signed') throw new AppError('record_signed');
  const patient = await loadPatient(ctx, r.patientId, { includeArchived: true });
  await assertPatientAccess(ctx, PERM.SIGNATURE_PROFESSIONAL, patient);
  const hash = sha256Hex(await recordCanonical(ctx.services, ctx.tx, r));
  const [existing] = await ctx.tx
    .select()
    .from(documents)
    .where(and(eq(documents.recordId, r.id), eq(documents.recordContentHash, hash), isNull(documents.deletedAt), isNull(documents.professionalSignedAt)))
    .limit(1);
  if (existing) return existing;
  const view = await recordView(ctx, r);
  const party = await partyOf(ctx.tx, ctx.services, r.organizationId, r.clinicId);
  const locale: Locale = patient.preferredLocale;
  const name = await patientName(ctx.services, patient);
  const idDoc = await patientIdDocument(ctx.tx, ctx.services, patient);
  const app = (a: (typeof view.applications)[number]) => [a.productName ?? a.productKind, `${a.regionId} (${a.side})`, `${a.quantity} ${a.unit}`, a.lotCode ? `lote ${a.lotCode}` : null, a.depth, a.technique].filter(Boolean).join(' · ');
  const content: DocumentContent = {
    v: 1,
    header: { name: party.clinicName, lines: [...party.address, ...(party.taxId ? [party.taxId] : [])] },
    title: TX.recordTitle[locale],
    facts: [
      { label: TX.patient[locale], value: name },
      ...(idDoc ? [{ label: TX.patientDocument[locale], value: idDoc }] : []),
      { label: TX.professional[locale], value: view.professionalName ?? '' },
      { label: TX.recordSession[locale], value: formatDateTime(r.createdAt, locale, party.timeZone) },
      { label: TX.documentId[locale], value: r.id },
    ],
    blocks: [
      ...(view.transcript.trim() ? [{ kind: 'heading' as const, text: TX.recordTranscript[locale] }, { kind: 'paragraph' as const, text: view.transcript }] : []),
      ...(view.notes?.trim() ? [{ kind: 'heading' as const, text: TX.recordNotes[locale] }, { kind: 'paragraph' as const, text: view.notes }] : []),
      ...(view.applications.length ? [{ kind: 'heading' as const, text: TX.recordApplications[locale] }, { kind: 'bullets' as const, items: view.applications.map(app) }] : []),
      ...(view.intercurrences?.length ? [{ kind: 'heading' as const, text: TX.recordIntercurrences[locale] }, { kind: 'bullets' as const, items: view.intercurrences }] : []),
      ...(view.returnOn ? [{ kind: 'paragraph' as const, text: `${TX.recordReturn[locale]}: ${formatDate(view.returnOn, locale, party.timeZone)}` }] : []),
      { kind: 'paragraph' as const, text: `${TX.recordHash[locale]}: ${hash}` },
    ],
    closing: null,
    signers: [{ role: TX.professional[locale], name: view.professionalName ?? '', method: TX.signerProfessionalMethod[locale] }],
    timeZone: party.timeZone,
    patientName: name,
    patientDocument: idDoc,
  };
  return createDocument(ctx, newId(), {
    orgId: r.organizationId,
    clinicId: r.clinicId,
    patientId: r.patientId,
    templateId: null,
    templateVersionId: null,
    procedureId: null,
    sessionId: r.sessionId,
    recordId: r.id,
    recordContentHash: hash,
    kind: 'clinical_record',
    locale,
    consentPurposes: [],
    requiresPatientSignature: false,
    requiresProfessionalSignature: true,
    professionalId: r.professionalId,
    content,
    party,
  });
}

export const startIcpSignature = defineAction({
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  id: 'documents.icp.start',
  method: 'POST',
  path: '/documents/icp/sessions',
  summary: S('Assinar com certificado ICP-Brasil', 'Sign with an ICP-Brasil certificate', 'Firmar con certificado ICP-Brasil'),
  permission: PERM.SIGNATURE_PROFESSIONAL,
  scope: ownScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 201,
  input: z
    .object({ pscId: z.string().regex(/^[a-z][a-z0-9_]*$/), documentId: zId().optional(), recordId: zId().optional() })
    .refine((v) => !!v.documentId !== !!v.recordId, { message: 'validation.document_or_record', path: ['documentId'] }),
  output: z.object({ sessionId: zId(), authorizeUrl: z.string(), expiresAt: zIso(), documentId: zId() }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const { redirectUri } = icpSetup();
    const psc = pscById(input.pscId);
    let d: DocumentRow;
    if (input.recordId) {
      d = await recordDocument(ctx, input.recordId, actor.userId);
    } else {
      d = await loadDocument(ctx, input.documentId!, { lock: true });
      await documentPatient(ctx, PERM.SIGNATURE_PROFESSIONAL, d);
    }
    const block = professionalBlock(d, actor.userId);
    if (block) throw new AppError('invalid_state', { details: { reason: block } });
    const id = newId();
    const state = randomBytes(32).toString('base64url');
    const { verifier, challenge } = pkcePair();
    const expiresAt = new Date(ctx.services.now().getTime() + SESSION_MINUTES * 60_000);
    await ctx.tx.insert(documentIcpSessions).values({
      id,
      organizationId: d.organizationId,
      clinicId: d.clinicId,
      documentId: d.id,
      userId: actor.userId,
      pscId: psc.id,
      stateHash: sha256(state),
      codeVerifierCiphertext: sealText(ctx.services.crypto, 'document_icp_sessions', 'code_verifier', id, verifier),
      expiresAt,
    });
    await ctx.audit({ action: 'documents.icp.start', targetType: 'document', targetId: d.id, after: { sessionId: id, pscId: psc.id, recordId: d.recordId } });
    return { sessionId: id, authorizeUrl: authorizeUrl(psc, { redirectUri, state, challenge, lifetimeSeconds: SESSION_MINUTES * 60 }), expiresAt: iso(expiresAt), documentId: d.id };
  },
});

/** Completes the chain from the PSC's certificates and the configured ICP-Brasil bundle. */
export function completeChain(leaf: Buffer, provided: readonly Buffer[], pool: readonly Buffer[]): { chain: Buffer[]; anchors: Buffer[] } {
  const all = [...provided, ...pool].map((b) => ({ b, x: new X509Certificate(b) }));
  const selfSigned = (x: X509Certificate) => x.checkIssued(x) && x.verify(x.publicKey);
  const anchors = pool.filter((b) => selfSigned(new X509Certificate(b)));
  const chain: Buffer[] = [];
  let current = new X509Certificate(leaf);
  for (let i = 0; i < 8 && !selfSigned(current); i++) {
    const issuer = all.find((c) => c.x.fingerprint256 !== current.fingerprint256 && current.checkIssued(c.x) && current.verify(c.x.publicKey));
    if (!issuer || chain.some((b) => b.equals(issuer.b))) break;
    chain.push(issuer.b);
    current = issuer.x;
  }
  return { chain, anchors };
}

const cnOf = (subject: string) => (/(?:^|,\s*|\n)CN=([^,\n]+)/.exec(subject)?.[1] ?? subject).replace(/:\d{11,14}$/, '').trim();

const zComplete = z.object({ status: z.enum(['signed', 'failed']), reason: z.string().nullable(), documentId: zId().nullable(), patientId: zId().nullable(), recordId: zId().nullable() });

/** Records a failed (or expired) PSC session; its PKCE verifier is erased. */
async function failSession(tx: ActionContext['tx'], s: SessionRow, reason: string, status: 'failed' | 'expired') {
  await tx.update(documentIcpSessions).set({ status, failureReason: reason, codeVerifierCiphertext: null }).where(and(eq(documentIcpSessions.id, s.id), eq(documentIcpSessions.status, 'pending')));
  await writeAudit(tx, { action: 'documents.icp.complete', outcome: 'failure', actorType: 'user', actorUserId: s.userId, organizationId: s.organizationId, clinicId: s.clinicId, targetType: 'document', targetId: s.documentId, reason, metadata: { sessionId: s.id, pscId: s.pscId } });
}

class SignFailure extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

export const completeIcpSignature = defineAction({
  tags: TAGS,
  auth: 'public',
  tenant: 'none',
  id: 'documents.icp.complete',
  method: 'POST',
  path: '/documents/icp/complete',
  summary: S('Concluir a assinatura ICP-Brasil (retorno do PSC)', 'Complete the ICP-Brasil signature (PSC return)', 'Completar la firma ICP-Brasil (retorno del PSC)'),
  permission: null,
  dbScope: 'system',
  audit: 'none',
  ai: 'never',
  successStatus: 200,
  rateLimit: { max: 20, windowSeconds: 60, by: 'ip' },
  input: z.object({ state: z.string().max(64), code: z.string().max(4096).optional(), error: z.string().max(200).optional() }),
  output: zComplete,
  handler: async (ctx, input) => {
    if (!/^[A-Za-z0-9_-]{43}$/.test(input.state)) throw new AppError('not_found', { details: { resource: 'icp_session' } });
    const [s] = await ctx.tx.select().from(documentIcpSessions).where(eq(documentIcpSessions.stateHash, sha256(input.state))).for('update');
    if (!s) throw new AppError('not_found', { details: { resource: 'icp_session' } });
    await applyContext(ctx.tx, { scope: 'tenant', userId: null, orgId: s.organizationId });
    const [doc] = await ctx.tx.select().from(documents).where(eq(documents.id, s.documentId)).for('update');
    const d = doc!;
    const out = (status: 'signed' | 'failed', reason: string | null) => ({ status, reason, documentId: d.id, patientId: d.patientId, recordId: d.recordId });
    const now = ctx.services.now();
    if (s.status !== 'pending') return out(s.status === 'completed' ? 'signed' : 'failed', s.status === 'completed' ? null : (s.failureReason ?? s.status));
    // A failure is an answer, not an error: the transaction commits and keeps the failure record.
    const fail = async (reason: string, status: 'failed' | 'expired' = 'failed') => {
      await failSession(ctx.tx, s, reason, status);
      return out('failed', reason);
    };
    if (s.expiresAt <= now) return fail('expired', 'expired');
    if (input.error || !input.code) return fail(input.error === 'access_denied' ? 'psc_denied' : 'psc_error');
    const block = professionalBlock(d, s.userId);
    if (block) return fail(block);
    const cfg = documentsConfig();
    let psc;
    try {
      psc = pscById(s.pscId);
    } catch {
      return fail('psc_not_configured');
    }
    const verifier = await openText(ctx.services.crypto, 'document_icp_sessions', 'code_verifier', s.id, s.codeVerifierCiphertext!);
    const [user] = await ctx.tx.select({ locale: users.locale }).from(users).where(eq(users.id, s.userId));
    const locale: Locale = user?.locale ?? d.locale;
    let signed: Buffer;
    let check: ReturnType<typeof validateIcpChain>;
    try {
      const token = await exchangeCode(psc, { code: input.code, redirectUri: cfg.icpRedirectUri!, verifier, timeoutMs: cfg.httpTimeoutMs });
      const found = await discoverCertificate(psc, { token, timeoutMs: cfg.httpTimeoutMs });
      const { chain, anchors } = completeChain(found.certificate, found.chain, cfg.icpCertificates);
      check = validateIcpChain(found.certificate, chain, now, anchors);
      if (d.recordId) {
        const [r] = await ctx.tx.select().from(clinicalRecords).where(eq(clinicalRecords.id, d.recordId));
        if (!r || r.status !== 'draft' || sha256Hex(await recordCanonical(ctx.services, ctx.tx, r)) !== d.recordContentHash) throw new SignFailure('record_changed');
      }
      const party = await partyOf(ctx.tx, ctx.services, d.organizationId, d.clinicId);
      const current = await readPdf(ctx.tx, ctx.services, d.currentObjectId, d.currentSha256);
      const signer: CertInfo = check.signer;
      const certs = [...check.chain];
      signed = await signPdf(current, { name: cnOf(signer.subject), reason: TX.icpReason[locale], location: party.city ?? party.clinicName, contactInfo: party.clinicName, signingTime: now }, async (content) => {
        const attrs = signedAttributes(createHash('sha256').update(content).digest(), signer);
        let raw = await signHash(psc, { token, alias: found.alias, hash: createHash('sha256').update(attrs).digest(), id: d.id, timeoutMs: cfg.httpTimeoutMs });
        if (signer.keyType === 'ec') raw = ecdsaToDer(raw);
        // The PSC's answer is checked against the certificate before it goes into the file.
        if (!verifyRaw(signer, attrs, raw)) throw new SignFailure('psc_signature_invalid');
        return buildSignedData({ signedAttrs: attrs, signature: raw, signer, chain: certs });
      });
      const checks = verifyPdfSignatures(signed);
      const last = checks[checks.length - 1];
      if (!last?.valid || !last.coversWholeFile) throw new SignFailure('signature_invalid');
    } catch (error) {
      if (error instanceof PscError || error instanceof SignFailure || error instanceof CertificateError) return fail(error instanceof PscError ? error.reason : error.message);
      if (error instanceof AppError) return fail(error.code);
      throw error;
    }
    const stored = await storePdf(ctx.tx, ctx.services, { orgId: d.organizationId, clinicId: d.clinicId, patientId: d.patientId, documentId: d.id, bytes: signed, createdBy: s.userId, revision: 'professional_icp' });
    const signatureId = newId();
    const cpf = check.signer.icpPerson?.cpf ?? null;
    await ctx.tx.insert(documentSignatures).values({
      id: signatureId,
      organizationId: d.organizationId,
      documentId: d.id,
      kind: 'professional_icp',
      signerUserId: s.userId,
      signerName: cnOf(check.signer.subject),
      signerCpfHint: cpf ? hintOf(cpf) : null,
      certificateSubject: check.signer.subject,
      certificateIssuer: check.signer.issuer,
      certificateSerial: check.signer.serialHex,
      certificateSha256: check.signer.sha256,
      certificateNotAfter: check.signer.notAfter,
      chainTrust: check.trust,
      pscId: s.pscId,
      inputSha256: d.currentSha256,
      outputSha256: stored.sha256,
      outputObjectId: stored.objectId,
      signedAt: now,
    });
    const next = { ...d, professionalSignedAt: now };
    await ctx.tx.update(documents).set({ professionalSignedAt: now, status: statusOf(next), currentObjectId: stored.objectId, currentSha256: stored.sha256, professionalId: d.professionalId ?? s.userId }).where(eq(documents.id, d.id));
    await ctx.tx.update(documentIcpSessions).set({ status: 'completed', completedAt: now, signatureId, codeVerifierCiphertext: null }).where(eq(documentIcpSessions.id, s.id));
    await writeAudit(ctx.tx, {
      action: 'documents.icp.complete',
      outcome: 'success',
      actorType: 'user',
      actorUserId: s.userId,
      organizationId: d.organizationId,
      clinicId: d.clinicId,
      targetType: 'document',
      targetId: d.id,
      after: { signatureId, sha256: stored.sha256, certificateSha256: check.signer.sha256, chainTrust: check.trust, pscId: s.pscId, recordId: d.recordId },
      ip: ctx.request.ip,
      userAgent: ctx.request.userAgent,
      requestId: ctx.request.requestId,
      metadata: { sessionId: s.id },
    });
    return out('signed', null);
  },
});

/** Pending PSC sessions past their expiry become 'expired' (their PKCE verifier is erased). */
export async function expireIcpSessions(services: Services): Promise<number> {
  return withContext(services.db, { scope: 'system' }, async (tx) => {
    const rows = await tx
      .update(documentIcpSessions)
      .set({ status: 'expired', failureReason: 'expired', codeVerifierCiphertext: null })
      .where(and(eq(documentIcpSessions.status, 'pending'), sql`${documentIcpSessions.expiresAt} <= ${services.now()}`))
      .returning({ id: documentIcpSessions.id });
    return rows.length;
  });
}

// records.sign accepts an ICP-Brasil signature made here: the right record, its exact content, by the signer.
registerRecordSignatureVerifier(async (ctx, record, signatureId, contentHash) => {
  const [row] = await ctx.tx
    .select({ sig: documentSignatures, doc: documents })
    .from(documentSignatures)
    .innerJoin(documents, eq(documents.id, documentSignatures.documentId))
    .where(and(eq(documentSignatures.id, signatureId), eq(documentSignatures.organizationId, record.organizationId), isNull(documentSignatures.deletedAt), isNull(documents.deletedAt)));
  if (!row || row.sig.kind !== 'professional_icp' || row.doc.recordId !== record.id) throw new AppError('validation_failed', { details: { fields: { signatureId: 'not_this_record' } } });
  if (row.doc.recordContentHash !== contentHash) throw new AppError('validation_failed', { details: { fields: { signatureId: 'record_changed' } } });
  if (row.sig.signerUserId !== ctx.actor?.userId) throw new AppError('validation_failed', { details: { fields: { signatureId: 'other_signer' } } });
});

export const icpActions = [listProviders, startIcpSignature, completeIcpSignature];

