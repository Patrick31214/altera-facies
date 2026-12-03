import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  documentEvidence,
  documentIcpSessions,
  documents,
  documentSigningRequests,
  documentTemplateProcedures,
  documentTemplates,
  documentTemplateVersions,
  encodeCursor,
  newId,
  procedures,
  treatmentSessions,
  users,
} from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { signFileUrl } from '../../platform/signed-urls';
import { openJson } from '../clinical/crypto';
import { canOn, loadPatient, orgOf, ownScope, assertPatientAccess, unitScope } from '../clinical/shared';
import { iso, isoOrNull, OK, okOutput, pageLimit, readCursor, requireActor, S, zId, zIso, zPageInput, zReason } from '../shared';
import { documentsConfig, sealUnavailableReason } from './config';
import { readPdf, sha256Of } from './files';
import {
  contentFrom,
  createDocument,
  documentPatient,
  latestRequests,
  loadDocument,
  openContent,
  partyOf,
  professionalBlock,
  resolveVariables,
  sessionOf,
  signaturesOf,
  templateInfo,
  usedVariables,
  type DocumentRow,
} from './model';
import { verifyPdfSignatures } from './pades';
import { DOCUMENTS_PERMISSIONS as PERM } from './permissions';
import { KINDS, loadTemplate, publishedVersion, TAGS } from './template-actions';

/**
 * Documents issued for patients: issuing from a published template version (content frozen,
 * PDF/A-2b rendered, stored encrypted, SHA-256 recorded), listing, reading, downloading,
 * verifying the signatures in the file, archiving (soft) and restoring.
 */
const DOC_KINDS = [...KINDS, 'clinical_record'] as const;
const zStatus = z.enum(['issued', 'partially_signed', 'signed']);
const zRequestStatus = z.enum(['pending', 'signed', 'cancelled', 'expired', 'locked']);
const zChannel = z.enum(['whatsapp', 'email', 'portal']);

export const zRequest = z.object({
  id: zId(),
  channel: z.enum(['whatsapp', 'email']),
  status: zRequestStatus,
  sentAt: zIso(),
  sentBy: z.object({ id: zId(), name: z.string() }).nullable(),
  expiresAt: zIso(),
  deliveryChannel: zChannel.nullable(),
  openedAt: zIso().nullable(),
  codeSentAt: zIso().nullable(),
  codeChannel: zChannel.nullable(),
  codeDestinationHint: z.string().nullable(),
  codesSent: z.number().int(),
  failedAttempts: z.number().int(),
  signedAt: zIso().nullable(),
  cancelledAt: zIso().nullable(),
  cancellationReason: z.string().nullable(),
});

const zSignature = z.object({
  id: zId(),
  kind: z.enum(['patient_seal', 'professional_icp']),
  signerName: z.string(),
  signerCpfHint: z.string().nullable(),
  certificateSubject: z.string(),
  certificateIssuer: z.string(),
  certificateSerial: z.string(),
  certificateNotAfter: zIso(),
  chainTrust: z.enum(['anchor', 'shape', 'platform']),
  pscId: z.string().nullable(),
  signedAt: zIso(),
  outputSha256: z.string(),
});

const zSummary = z.object({
  id: zId(),
  patientId: zId(),
  title: z.string(),
  kind: z.enum(DOC_KINDS),
  status: zStatus,
  requiresPatientSignature: z.boolean(),
  requiresProfessionalSignature: z.boolean(),
  patientSignedAt: zIso().nullable(),
  professionalSignedAt: zIso().nullable(),
  issuedAt: zIso(),
  pendingRequest: zRequest.pick({ id: true, channel: true, expiresAt: true, openedAt: true, codeSentAt: true }).nullable(),
  lastRequestStatus: zRequestStatus.nullable(),
  archived: z.boolean(),
});

export const zDocument = zSummary.extend({
  locale: z.enum(['pt-BR', 'en', 'es']),
  template: z.object({ id: zId(), name: z.string(), version: z.number().int().nullable() }).nullable(),
  procedure: z.object({ id: zId(), name: z.string() }).nullable(),
  sessionId: zId().nullable(),
  recordId: zId().nullable(),
  professional: z.object({ id: zId(), name: z.string() }).nullable(),
  issuedBy: z.object({ id: zId(), name: z.string() }).nullable(),
  pageCount: z.number().int(),
  sha256: z.string(),
  originalSha256: z.string(),
  consentPurposes: z.array(z.string()),
  deletionReason: z.string().nullable(),
  content: z.object({
    header: z.object({ name: z.string(), lines: z.array(z.string()) }),
    facts: z.array(z.object({ label: z.string(), value: z.string() })),
    blocks: z.array(z.object({ kind: z.enum(['heading', 'paragraph', 'bullets']), text: z.string().optional(), items: z.array(z.string()).optional() })),
    closing: z.string().nullable(),
    signers: z.array(z.object({ role: z.string(), name: z.string(), method: z.string() })),
  }),
  signatures: z.array(zSignature),
  requests: z.array(zRequest),
  capabilities: z.object({
    seal: z.object({ available: z.boolean(), reason: z.enum(['seal_not_configured', 'seal_invalid']).nullable() }),
    pscs: z.array(z.object({ id: z.string(), name: z.string() })),
    icpReady: z.boolean(),
    canRequestPatientSignature: z.boolean(),
    patientBlock: z.enum(['not_required', 'already_signed', 'archived']).nullable(),
    professionalBlock: z.enum(['not_required', 'already_signed', 'patient_signature_pending', 'other_professional', 'archived']).nullable(),
  }),
});

type RequestRow = typeof documentSigningRequests.$inferSelect;

export async function namesOf(ctx: Pick<ActionContext, 'tx'>, ids: (string | null)[]): Promise<Map<string, string>> {
  const want = [...new Set(ids.filter((x): x is string => !!x))];
  if (!want.length) return new Map();
  const rows = await ctx.tx.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, want));
  return new Map(rows.map((r) => [r.id, r.name]));
}

export function requestOut(r: RequestRow, names: Map<string, string>) {
  return {
    id: r.id,
    channel: r.channel,
    status: r.status,
    sentAt: iso(r.sentAt),
    sentBy: r.sentBy ? { id: r.sentBy, name: names.get(r.sentBy) ?? '' } : null,
    expiresAt: iso(r.expiresAt),
    deliveryChannel: r.deliveryChannel,
    openedAt: isoOrNull(r.openedAt),
    codeSentAt: isoOrNull(r.codeSentAt),
    codeChannel: r.codeChannel,
    codeDestinationHint: r.codeDestinationHint,
    codesSent: r.codesSent,
    failedAttempts: r.failedAttempts,
    signedAt: isoOrNull(r.signedAt),
    cancelledAt: isoOrNull(r.cancelledAt),
    cancellationReason: r.cancellationReason,
  };
}

function summaryOut(d: DocumentRow, requests: RequestRow[]) {
  const pending = requests.find((r) => r.status === 'pending');
  return {
    id: d.id,
    patientId: d.patientId,
    title: d.title,
    kind: d.kind,
    status: d.status,
    requiresPatientSignature: d.requiresPatientSignature,
    requiresProfessionalSignature: d.requiresProfessionalSignature,
    patientSignedAt: isoOrNull(d.patientSignedAt),
    professionalSignedAt: isoOrNull(d.professionalSignedAt),
    issuedAt: iso(d.issuedAt),
    pendingRequest: pending ? { id: pending.id, channel: pending.channel, expiresAt: iso(pending.expiresAt), openedAt: isoOrNull(pending.openedAt), codeSentAt: isoOrNull(pending.codeSentAt) } : null,
    lastRequestStatus: requests[0]?.status ?? null,
    archived: d.deletedAt !== null,
  };
}

export function patientBlock(d: DocumentRow): 'not_required' | 'already_signed' | 'archived' | null {
  if (d.deletedAt) return 'archived';
  if (!d.requiresPatientSignature) return 'not_required';
  if (d.patientSignedAt) return 'already_signed';
  return null;
}

export async function documentDetail(ctx: ActionContext, d: DocumentRow) {
  const [content, requests, signatures, template] = await Promise.all([openContent(ctx.services, d), latestRequests(ctx.tx, d.id), signaturesOf(ctx.tx, d.id), templateInfo(ctx.tx, d)]);
  const names = await namesOf(ctx, [d.professionalId, d.issuedBy, ...requests.map((r) => r.sentBy)]);
  const [proc] = d.procedureId ? await ctx.tx.select({ id: procedures.id, name: procedures.name }).from(procedures).where(eq(procedures.id, d.procedureId)) : [];
  const seal = sealUnavailableReason();
  const cfg = documentsConfig();
  const pBlock = patientBlock(d);
  return {
    ...summaryOut(d, requests),
    locale: d.locale,
    template,
    procedure: proc ?? null,
    sessionId: d.sessionId,
    recordId: d.recordId,
    professional: d.professionalId ? { id: d.professionalId, name: names.get(d.professionalId) ?? '' } : null,
    issuedBy: d.issuedBy ? { id: d.issuedBy, name: names.get(d.issuedBy) ?? '' } : null,
    pageCount: d.pageCount,
    sha256: d.currentSha256,
    originalSha256: d.originalSha256,
    consentPurposes: d.consentPurposes,
    deletionReason: d.deletionReason,
    content: { header: content.header, facts: content.facts, blocks: content.blocks, closing: content.closing, signers: content.signers },
    signatures: signatures.map((s) => ({
      id: s.id,
      kind: s.kind,
      signerName: s.signerName,
      signerCpfHint: s.signerCpfHint,
      certificateSubject: s.certificateSubject,
      certificateIssuer: s.certificateIssuer,
      certificateSerial: s.certificateSerial,
      certificateNotAfter: iso(s.certificateNotAfter),
      chainTrust: s.chainTrust,
      pscId: s.pscId,
      signedAt: iso(s.signedAt),
      outputSha256: s.outputSha256,
    })),
    requests: requests.map((r) => requestOut(r, names)),
    capabilities: {
      seal: { available: seal === null, reason: seal },
      pscs: cfg.pscs.map((p) => ({ id: p.id, name: p.name })),
      icpReady: cfg.pscs.length > 0 && !!cfg.icpRedirectUri,
      canRequestPatientSignature: pBlock === null && seal === null,
      patientBlock: pBlock,
      professionalBlock: professionalBlock(d, ctx.actor?.userId ?? null),
    },
  };
}

// ── Issuing ───────────────────────────────────────────────────────────────────────────
const zOptions = z.object({
  templates: z.array(z.object({ id: zId(), name: z.string(), kind: z.enum(KINDS), publishedNumber: z.number().int(), suggested: z.boolean(), requiresPatientSignature: z.boolean(), requiresProfessionalSignature: z.boolean() })),
  sessions: z.array(z.object({ id: zId(), startsAt: zIso(), procedureId: zId().nullable(), procedureName: z.string().nullable(), professionalId: zId().nullable(), professionalName: z.string().nullable() })),
  procedures: z.array(z.object({ id: zId(), name: z.string(), category: z.string() })),
  professionals: z.array(z.object({ id: zId(), name: z.string() })),
  defaultProfessionalId: zId().nullable(),
});

export const issueOptions = defineAction({
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  id: 'documents.issue_options',
  method: 'GET',
  path: '/documents/options',
  summary: S('Opções para emitir um documento', 'Options to issue a document', 'Opciones para emitir un documento'),
  permission: PERM.DOCUMENT_ISSUE,
  scope: ownScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ patientId: zId(), procedureId: zId().optional(), sessionId: zId().optional() }),
  output: zOptions,
  handler: async (ctx, input) => {
    const patient = await loadPatient(ctx, input.patientId);
    await assertPatientAccess(ctx, PERM.DOCUMENT_ISSUE, patient);
    const orgId = orgOf(ctx);
    const sessions = await ctx.tx
      .select({ s: treatmentSessions, procName: procedures.name, proName: users.displayName })
      .from(treatmentSessions)
      .leftJoin(procedures, eq(procedures.id, treatmentSessions.procedureId))
      .leftJoin(users, eq(users.id, treatmentSessions.professionalId))
      .where(and(eq(treatmentSessions.patientId, patient.id), isNull(treatmentSessions.deletedAt), sql`${treatmentSessions.status} <> 'cancelled'`))
      .orderBy(desc(treatmentSessions.startsAt))
      .limit(30);
    const session = input.sessionId ? sessions.find((s) => s.s.id === input.sessionId)?.s : undefined;
    const procedureId = input.procedureId ?? session?.procedureId ?? null;
    const tpl = await ctx.tx
      .select({ t: documentTemplates, number: documentTemplateVersions.number })
      .from(documentTemplates)
      .innerJoin(documentTemplateVersions, eq(documentTemplateVersions.id, documentTemplates.publishedVersionId))
      .where(and(eq(documentTemplates.organizationId, orgId), isNull(documentTemplates.deletedAt)))
      .orderBy(asc(documentTemplates.name));
    const linked = new Set<string>();
    let procKey: string | null = null;
    if (procedureId) {
      const rows = await ctx.tx.select({ templateId: documentTemplateProcedures.templateId }).from(documentTemplateProcedures).where(and(eq(documentTemplateProcedures.procedureId, procedureId), isNull(documentTemplateProcedures.deletedAt)));
      rows.forEach((r) => linked.add(r.templateId));
      procKey = (await ctx.tx.select({ k: procedures.consentTemplateKey }).from(procedures).where(eq(procedures.id, procedureId)))[0]?.k ?? null;
    }
    const procs = await ctx.tx.select({ id: procedures.id, name: procedures.name, category: procedures.category }).from(procedures).where(and(eq(procedures.organizationId, orgId), isNull(procedures.deletedAt), eq(procedures.active, true))).orderBy(asc(procedures.name)).limit(500);
    const clinicId = ctx.tenant.clinicId ?? patient.primaryClinicId;
    const pros = await ctx.tx.execute<{ id: string; display_name: string }>(sql`
      select distinct u.id, u.display_name from grants g
      join memberships m on m.user_id = g.user_id and m.organization_id = ${orgId} and m.status = 'active' and m.deleted_at is null
      join users u on u.id = g.user_id and u.deleted_at is null and u.status = 'active'
      where g.permission_key = ${PERM.SIGNATURE_PROFESSIONAL} and g.deleted_at is null and (g.expires_at is null or g.expires_at > now())
        and g.organization_id = ${orgId} and (g.clinic_id is null or g.clinic_id = ${clinicId})
      order by u.display_name, u.id limit 200`);
    return {
      templates: tpl
        .map((r) => ({
          id: r.t.id,
          name: r.t.name,
          kind: r.t.kind,
          publishedNumber: r.number,
          suggested: linked.has(r.t.id) || (!!procKey && r.t.templateKey === procKey),
          requiresPatientSignature: r.t.requiresPatientSignature,
          requiresProfessionalSignature: r.t.requiresProfessionalSignature,
        }))
        .sort((a, b) => Number(b.suggested) - Number(a.suggested)),
      sessions: sessions.map((r) => ({ id: r.s.id, startsAt: iso(r.s.startsAt), procedureId: r.s.procedureId, procedureName: r.procName, professionalId: r.s.professionalId, professionalName: r.proName })),
      procedures: procs,
      professionals: pros.rows.map((r) => ({ id: r.id, name: r.display_name })),
      defaultProfessionalId: session?.professionalId ?? patient.responsibleProfessionalId ?? null,
    };
  },
});

async function assertMember(ctx: ActionContext, userId: string) {
  const r = await ctx.tx.execute(sql`select 1 from memberships m join users u on u.id = m.user_id where m.user_id = ${userId} and m.organization_id = ${orgOf(ctx)} and m.status = 'active' and m.deleted_at is null and u.deleted_at is null`);
  if (r.rows.length === 0) throw new AppError('not_found', { details: { resource: 'professional' } });
}

export const issueDocument = defineAction({
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  id: 'documents.issue',
  method: 'POST',
  path: '/documents',
  summary: S('Emitir documento para o paciente', 'Issue a document for the patient', 'Emitir documento para el paciente'),
  permission: PERM.DOCUMENT_ISSUE,
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 201,
  input: z.object({ patientId: zId(), templateId: zId(), sessionId: zId().nullish(), procedureId: zId().nullish(), professionalId: zId().nullish() }),
  output: zDocument,
  handler: async (ctx, input) => {
    requireActor(ctx);
    const patient = await loadPatient(ctx, input.patientId);
    await assertPatientAccess(ctx, PERM.DOCUMENT_ISSUE, patient);
    const template = await loadTemplate(ctx, input.templateId);
    const version = await publishedVersion(ctx, template);
    const session = input.sessionId ? await sessionOf(ctx.tx, patient.id, input.sessionId) : null;
    const procedureId = input.procedureId ?? session?.procedureId ?? null;
    if (procedureId) {
      const [p] = await ctx.tx.select({ id: procedures.id }).from(procedures).where(and(eq(procedures.id, procedureId), eq(procedures.organizationId, orgOf(ctx)), isNull(procedures.deletedAt)));
      if (!p) throw new AppError('not_found', { details: { resource: 'procedure' } });
    }
    const professionalId = input.professionalId ?? session?.professionalId ?? patient.responsibleProfessionalId ?? null;
    if (professionalId) await assertMember(ctx, professionalId);
    const clinicId = session?.clinicId ?? ctx.tenant.clinicId ?? patient.primaryClinicId ?? null;
    const now = ctx.services.now();
    const party = await partyOf(ctx.tx, ctx.services, orgOf(ctx), clinicId);
    const resolved = await resolveVariables(ctx, { patient, clinicId, procedureId, sessionId: session?.id ?? null, professionalId }, usedVariables(version.title, version.blocks), version.locale, party, now);
    const content = contentFrom(version, resolved, party, { patient: template.requiresPatientSignature, professional: template.requiresProfessionalSignature }, version.locale);
    const id = newId();
    const d = await createDocument(ctx, id, {
      orgId: orgOf(ctx),
      clinicId: party.clinicId,
      patientId: patient.id,
      templateId: template.id,
      templateVersionId: version.id,
      procedureId,
      sessionId: session?.id ?? null,
      recordId: null,
      recordContentHash: null,
      kind: template.kind,
      locale: version.locale,
      consentPurposes: template.consentPurposes,
      requiresPatientSignature: template.requiresPatientSignature,
      requiresProfessionalSignature: template.requiresProfessionalSignature,
      professionalId,
      content,
      party,
    });
    await ctx.audit({
      action: 'documents.issue',
      targetType: 'document',
      targetId: id,
      after: { patientId: patient.id, templateId: template.id, templateVersionId: version.id, templateVersion: version.number, sha256: d.originalSha256, procedureId, sessionId: session?.id ?? null, professionalId },
    });
    return documentDetail(ctx, d);
  },
});

// ── Reading ───────────────────────────────────────────────────────────────────────────
export const listDocuments = defineAction({
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  id: 'documents.list',
  method: 'GET',
  path: '/documents',
  summary: S('Documentos do paciente', 'Patient documents', 'Documentos del paciente'),
  permission: PERM.DOCUMENT_READ,
  scope: ownScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ patientId: zId(), archived: z.enum(['true', 'false']).optional(), ...zPageInput }),
  output: z.object({ items: z.array(zSummary), nextCursor: z.string().nullable() }),
  handler: async (ctx, input) => {
    const patient = await loadPatient(ctx, input.patientId, { includeArchived: true });
    await assertPatientAccess(ctx, PERM.DOCUMENT_READ, patient);
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const rows = await ctx.tx
      .select()
      .from(documents)
      .where(
        and(
          eq(documents.patientId, patient.id),
          eq(documents.organizationId, orgOf(ctx)),
          input.archived === 'true' ? sql`${documents.deletedAt} is not null` : isNull(documents.deletedAt),
          cursor ? sql`(${documents.issuedAt}, ${documents.id}) < (${cursor[0] as string}::timestamptz, ${cursor[1] as string}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(documents.issuedAt), desc(documents.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const reqs = page.length
      ? await ctx.tx.select().from(documentSigningRequests).where(and(inArray(documentSigningRequests.documentId, page.map((d) => d.id)), isNull(documentSigningRequests.deletedAt))).orderBy(desc(documentSigningRequests.createdAt))
      : [];
    const byDoc = new Map<string, RequestRow[]>();
    for (const r of reqs) byDoc.set(r.documentId, [...(byDoc.get(r.documentId) ?? []), r]);
    const last = page[page.length - 1];
    return { items: page.map((d) => summaryOut(d, byDoc.get(d.id) ?? [])), nextCursor: rows.length > limit && last ? encodeCursor([iso(last.issuedAt), last.id]) : null };
  },
});

export const getDocument = defineAction({
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  id: 'documents.get',
  method: 'GET',
  path: '/documents/{documentId}',
  summary: S('Documento do paciente', 'Patient document', 'Documento del paciente'),
  permission: PERM.DOCUMENT_READ,
  scope: ownScope,
  audit: 'read',
  ai: 'read',
  input: z.object({ documentId: zId() }),
  output: zDocument,
  handler: async (ctx, input) => {
    const d = await loadDocument(ctx, input.documentId, { includeArchived: true });
    await documentPatient(ctx, PERM.DOCUMENT_READ, d);
    await ctx.audit({ action: 'documents.get', targetType: 'document', targetId: d.id, metadata: { patientId: d.patientId } });
    return documentDetail(ctx, d);
  },
});

const zEvidenceData = z.record(z.string(), z.unknown());

export const getEvidence = defineAction({
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  id: 'documents.evidence',
  method: 'GET',
  path: '/documents/{documentId}/evidence',
  summary: S('Evidências da assinatura', 'Signature evidence', 'Evidencias de la firma'),
  permission: PERM.EVIDENCE_READ,
  scope: ownScope,
  audit: 'read',
  ai: 'never',
  input: z.object({ documentId: zId() }),
  output: z.object({ items: z.array(z.object({ id: zId(), requestId: zId(), createdAt: zIso(), sha256: z.string(), data: zEvidenceData })) }),
  handler: async (ctx, input) => {
    const d = await loadDocument(ctx, input.documentId, { includeArchived: true });
    await documentPatient(ctx, PERM.EVIDENCE_READ, d);
    const rows = await ctx.tx.select().from(documentEvidence).where(and(eq(documentEvidence.documentId, d.id), isNull(documentEvidence.deletedAt))).orderBy(asc(documentEvidence.createdAt));
    await ctx.audit({ action: 'documents.evidence', targetType: 'document', targetId: d.id, metadata: { patientId: d.patientId, evidence: rows.length } });
    return {
      items: await Promise.all(
        rows.map(async (e) => ({ id: e.id, requestId: e.requestId, createdAt: iso(e.createdAt), sha256: e.evidenceSha256, data: (await openJson<Record<string, unknown>>(ctx.services.crypto, 'document_evidence', 'evidence', e.id, e.evidenceCiphertext))! })),
      ),
    };
  },
});

const fileName = (d: DocumentRow, revision: 'current' | 'original') => {
  const base = d.title.normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').toLowerCase().slice(0, 60) || 'documento';
  return `${base}-${d.id.slice(0, 8)}${revision === 'original' ? '-original' : ''}.pdf`;
};

export const downloadDocument = defineAction({
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  id: 'documents.download',
  method: 'POST',
  path: '/documents/{documentId}/download',
  summary: S('Baixar o PDF do documento', 'Download the document PDF', 'Descargar el PDF del documento'),
  permission: PERM.DOCUMENT_READ,
  scope: ownScope,
  audit: 'read',
  ai: 'never',
  successStatus: 200,
  input: z.object({ documentId: zId(), revision: z.enum(['current', 'original']).default('current') }),
  output: z.object({ url: z.string(), expiresAt: zIso(), fileName: z.string(), sha256: z.string() }),
  handler: async (ctx, input) => {
    const d = await loadDocument(ctx, input.documentId, { includeArchived: true });
    await documentPatient(ctx, PERM.DOCUMENT_READ, d);
    const objectId = input.revision === 'original' ? d.originalObjectId : d.currentObjectId;
    const link = signFileUrl(ctx.services.config.secretKey, objectId, 'original', ctx.services.now());
    await ctx.audit({ action: 'documents.download', targetType: 'document', targetId: d.id, metadata: { patientId: d.patientId, revision: input.revision, objectId } });
    return { url: link.url, expiresAt: iso(link.expiresAt), fileName: fileName(d, input.revision), sha256: input.revision === 'original' ? d.originalSha256 : d.currentSha256 };
  },
});

export const verifyDocument = defineAction({
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  id: 'documents.verify',
  method: 'GET',
  path: '/documents/{documentId}/verification',
  summary: S('Verificar a integridade e as assinaturas', 'Verify integrity and signatures', 'Verificar la integridad y las firmas'),
  permission: PERM.DOCUMENT_READ,
  scope: ownScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ documentId: zId() }),
  output: z.object({
    sha256: z.string(),
    intact: z.boolean(),
    signatures: z.array(z.object({ index: z.number().int(), valid: z.boolean(), reason: z.string().nullable(), signer: z.string().nullable(), coversWholeFile: z.boolean() })),
    expectedSignatures: z.number().int(),
  }),
  handler: async (ctx, input) => {
    const d = await loadDocument(ctx, input.documentId, { includeArchived: true });
    await documentPatient(ctx, PERM.DOCUMENT_READ, d);
    let pdf: Buffer;
    try {
      pdf = await readPdf(ctx.tx, ctx.services, d.currentObjectId, d.currentSha256);
    } catch (error) {
      if (error instanceof AppError && error.code === 'internal_error') return { sha256: d.currentSha256, intact: false, signatures: [], expectedSignatures: (await signaturesOf(ctx.tx, d.id)).length };
      throw error;
    }
    const sigs = verifyPdfSignatures(pdf);
    return {
      sha256: sha256Of(pdf),
      intact: true,
      signatures: sigs.map((s) => ({ index: s.index, valid: s.valid, reason: s.reason, signer: s.signer?.subject ?? null, coversWholeFile: s.coversWholeFile })),
      expectedSignatures: (await signaturesOf(ctx.tx, d.id)).length,
    };
  },
});

// ── Archive / restore ────────────────────────────────────────────────────────────────
export const archiveDocument = defineAction({
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  id: 'documents.archive',
  method: 'POST',
  path: '/documents/{documentId}/archive',
  summary: S('Arquivar documento', 'Archive a document', 'Archivar documento'),
  permission: PERM.DOCUMENT_ARCHIVE,
  scope: unitScope,
  audit: 'mutation',
  ai: 'never', // like patients.archive: removing clinical documents is a person's call
  input: z.object({ documentId: zId(), reason: zReason() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const d = await loadDocument(ctx, input.documentId, { lock: true });
    if (!canOn(ctx, PERM.DOCUMENT_ARCHIVE, d.clinicId, null)) throw new AppError('permission_denied', { details: { permission: PERM.DOCUMENT_ARCHIVE } });
    const now = ctx.services.now();
    const cancelled = await ctx.tx
      .update(documentSigningRequests)
      .set({ status: 'cancelled', cancelledAt: now, cancelledBy: actor.userId, cancellationReason: input.reason, accessKeyHash: null, codeHash: null })
      .where(and(eq(documentSigningRequests.documentId, d.id), eq(documentSigningRequests.status, 'pending')))
      .returning({ id: documentSigningRequests.id });
    await ctx.tx
      .update(documentIcpSessions)
      .set({ status: 'failed', failureReason: 'document_archived', codeVerifierCiphertext: null })
      .where(and(eq(documentIcpSessions.documentId, d.id), eq(documentIcpSessions.status, 'pending')));
    await ctx.tx.update(documents).set({ deletedAt: now, deletedBy: actor.userId, deletionReason: input.reason }).where(eq(documents.id, d.id));
    await ctx.audit({ action: 'documents.archive', targetType: 'document', targetId: d.id, reason: input.reason, metadata: { patientId: d.patientId, cancelledRequests: cancelled.map((c) => c.id) } });
    return OK;
  },
});

export const restoreDocument = defineAction({
  tags: TAGS,
  auth: 'session',
  tenant: 'organization',
  id: 'documents.restore',
  method: 'POST',
  path: '/documents/{documentId}/restore',
  summary: S('Restaurar documento', 'Restore a document', 'Restaurar documento'),
  permission: PERM.DOCUMENT_ARCHIVE,
  scope: unitScope,
  audit: 'mutation',
  ai: 'never',
  input: z.object({ documentId: zId() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const d = await loadDocument(ctx, input.documentId, { includeArchived: true, lock: true });
    if (!canOn(ctx, PERM.DOCUMENT_ARCHIVE, d.clinicId, null)) throw new AppError('permission_denied', { details: { permission: PERM.DOCUMENT_ARCHIVE } });
    if (!d.deletedAt) return OK;
    await ctx.tx.update(documents).set({ deletedAt: null, deletedBy: null, deletionReason: null }).where(eq(documents.id, d.id));
    await ctx.audit({ action: 'documents.restore', targetType: 'document', targetId: d.id, before: { deletionReason: d.deletionReason }, metadata: { patientId: d.patientId } });
    return OK;
  },
});

export const documentActions = [issueOptions, issueDocument, listDocuments, getDocument, getEvidence, downloadDocument, verifyDocument, archiveDocument, restoreDocument];

