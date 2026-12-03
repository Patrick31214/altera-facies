import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import {
  clinics,
  documents,
  documentSignatures,
  documentSigningRequests,
  documentTemplates,
  documentTemplateVersions,
  organizations,
  patientDocuments,
  type patients,
  procedures,
  treatmentSessions,
  users,
  type DocumentBlock,
  type Locale,
  type Tx,
} from '@af/db';
import type { ActionContext, Services } from '../../actions/types';
import { AppError } from '../../errors';
import { addressOf, decodeTaxId, formatAddressLines, taxIdType } from '../../countries/index';
import { openJson, openText, sealJson } from '../clinical/crypto';
import { formatDocument, documentTypeOf } from '../clinical/identity';
import { assertPatientAccess, loadPatient, orgOf } from '../clinical/shared';
import { renderDocumentPdf, type DocumentModel, type PdfMeta } from './pdfa';
import { fillBlocks, fill, variablesIn, type Variable } from './templates';
import { formatDate, fmt, TX } from './texts';
import { storePdf } from './files';

/**
 * A document's frozen content (sealed with the field key): what was rendered into the original
 * PDF, kept so the evidence page and any re-rendering use exactly the issued text.
 */
export interface DocumentContent {
  readonly v: 1;
  readonly header: { readonly name: string; readonly lines: string[] };
  readonly title: string;
  readonly facts: { readonly label: string; readonly value: string }[];
  readonly blocks: DocumentBlock[];
  readonly closing: string | null;
  readonly signers: { readonly role: string; readonly name: string; readonly method: string }[];
  readonly timeZone: string;
  /** The patient's name and ID document as shown (the evidence page repeats them). */
  readonly patientName: string;
  readonly patientDocument: string | null;
}

export type DocumentRow = typeof documents.$inferSelect;
export type PatientRow = typeof patients.$inferSelect;

export async function loadDocument(ctx: Pick<ActionContext, 'tx' | 'tenant'>, documentId: string, opts: { includeArchived?: boolean; lock?: boolean } = {}): Promise<DocumentRow> {
  const q = ctx.tx
    .select()
    .from(documents)
    .where(and(eq(documents.id, documentId), eq(documents.organizationId, orgOf(ctx)), opts.includeArchived ? undefined : isNull(documents.deletedAt)));
  const [d] = opts.lock ? await q.for('update') : await q;
  if (!d) throw new AppError('not_found', { details: { resource: 'document' } });
  return d;
}

/** The document's patient, after checking the person may act on them with `key`. */
export async function documentPatient(ctx: ActionContext, key: string, d: DocumentRow): Promise<PatientRow> {
  const patient = await loadPatient(ctx, d.patientId, { includeArchived: true });
  await assertPatientAccess(ctx, key, patient);
  return patient;
}

export const openContent = async (services: Pick<Services, 'crypto'>, d: DocumentRow) => (await openJson<DocumentContent>(services.crypto, 'documents', 'content', d.id, d.contentCiphertext))!;

export const patientName = (services: Pick<Services, 'crypto'>, p: PatientRow) => openText(services.crypto, 'patients', 'full_name', p.id, p.fullNameCiphertext);

/** The patient's main ID document, formatted ("CPF 123.456.789-09"), preferring tax IDs. */
export async function patientIdDocument(tx: Tx, services: Pick<Services, 'crypto'>, p: PatientRow): Promise<string | null> {
  const rows = await tx.select().from(patientDocuments).where(and(eq(patientDocuments.patientId, p.id), isNull(patientDocuments.deletedAt))).orderBy(asc(patientDocuments.createdAt));
  const ranked = [...rows].sort((a, b) => Number(!taxIdType(documentTypeOf(a.type))) - Number(!taxIdType(documentTypeOf(b.type))));
  const d = ranked[0];
  if (!d) return null;
  const value = await openText(services.crypto, 'patient_documents', 'value', d.id, d.valueCiphertext);
  const id = documentTypeOf(d.type);
  const abbr = taxIdType(id)?.abbreviation ?? (id.includes('.') ? id.split('.')[1]!.toUpperCase() : id === 'passport' ? 'Passaporte' : 'ID');
  return `${abbr} ${formatDocument(id, value)}`;
}

/** First name only (pages reachable by link may be forwarded). */
export const firstName = (full: string) => full.trim().split(/\s+/)[0] ?? '';

export interface Party {
  readonly orgName: string;
  readonly clinicId: string | null;
  readonly clinicName: string;
  readonly timeZone: string;
  readonly address: string[];
  readonly city: string | null;
  readonly taxId: string | null;
}

/** The clinic (or, without one, the organization) the document is issued by. */
export async function partyOf(tx: Tx, services: Pick<Services, 'crypto'>, orgId: string, clinicId: string | null): Promise<Party> {
  const [org] = await tx.select().from(organizations).where(eq(organizations.id, orgId));
  if (!org) throw new AppError('not_found', { details: { resource: 'organization' } });
  const [clinic] = clinicId ? await tx.select().from(clinics).where(and(eq(clinics.id, clinicId), eq(clinics.organizationId, orgId))) : [];
  const src = clinic ?? org;
  const tax = clinic ? await decodeTaxId(services.crypto, 'clinics', clinic) : await decodeTaxId(services.crypto, 'organizations', org);
  const orgTax = !tax && clinic ? await decodeTaxId(services.crypto, 'organizations', org) : null;
  const t = tax ?? orgTax;
  return {
    orgName: org.legalName ?? org.name,
    clinicId: clinic?.id ?? null,
    clinicName: clinic?.name ?? org.name,
    timeZone: src.timeZone,
    address: formatAddressLines(src.countryCode, addressOf(src)).filter((l) => l.trim()),
    city: src.city,
    taxId: t ? `${t.abbreviation} ${t.formatted}` : null,
  };
}

export interface IssueSubject {
  readonly patient: PatientRow;
  readonly clinicId: string | null;
  readonly procedureId: string | null;
  readonly sessionId: string | null;
  readonly professionalId: string | null;
}

/** Fills the template's variables; every variable used must have a value (or the list is refused). */
export async function resolveVariables(ctx: ActionContext, s: IssueSubject, used: readonly string[], locale: Locale, party: Party, now: Date) {
  const want = new Set(used);
  const values: Partial<Record<Variable, string>> = {};
  const name = await patientName(ctx.services, s.patient);
  const idDoc = await patientIdDocument(ctx.tx, ctx.services, s.patient);
  const [pro] = s.professionalId ? await ctx.tx.select({ name: users.displayName }).from(users).where(eq(users.id, s.professionalId)) : [];
  const [proc] = s.procedureId ? await ctx.tx.select({ name: procedures.name }).from(procedures).where(eq(procedures.id, s.procedureId)) : [];
  values['patient.name'] = name;
  if (idDoc) values['patient.document'] = idDoc;
  if (want.has('patient.birth_date') && s.patient.birthDateCiphertext) {
    values['patient.birth_date'] = formatDate(await openText(ctx.services.crypto, 'patients', 'birth_date', s.patient.id, s.patient.birthDateCiphertext), locale, party.timeZone);
  }
  values['clinic.name'] = party.clinicName;
  if (party.address.length) values['clinic.address'] = party.address.join(', ');
  if (party.taxId) values['clinic.tax_id'] = party.taxId;
  if (party.city) values['clinic.city'] = party.city;
  values['organization.name'] = party.orgName;
  if (pro) values['professional.name'] = pro.name;
  if (proc) values['procedure.name'] = proc.name;
  values.date = formatDate(now, locale, party.timeZone);
  const missing = used.filter((v) => !values[v as Variable]);
  if (missing.length) throw new AppError('validation_failed', { details: { fields: { variables: 'missing_data' }, missing } });
  return { values, name, idDoc, professionalName: pro?.name ?? null, procedureName: proc?.name ?? null };
}

export function pdfMeta(d: Pick<DocumentRow, 'id' | 'title' | 'locale' | 'issuedAt' | 'kind'>, party: Pick<Party, 'clinicName'>): PdfMeta {
  return { title: d.title, author: party.clinicName, subject: d.kind, documentId: d.id, createdAt: d.issuedAt, language: d.locale };
}

export function documentModel(meta: PdfMeta, content: DocumentContent, locale: Locale): DocumentModel {
  return {
    meta,
    header: content.header,
    title: content.title,
    facts: content.facts,
    blocks: content.blocks,
    closing: content.closing,
    signers: content.signers,
    signersTitle: TX.signersTitle[locale],
    footer: fmt(TX.footer, locale, { title: content.title }),
  };
}

export async function pageCountOf(pdf: Buffer): Promise<number> {
  return (await PDFDocument.load(pdf, { updateMetadata: false })).getPageCount();
}

export interface NewDocument {
  readonly orgId: string;
  readonly clinicId: string | null;
  readonly patientId: string;
  readonly templateId: string | null;
  readonly templateVersionId: string | null;
  readonly procedureId: string | null;
  readonly sessionId: string | null;
  readonly recordId: string | null;
  readonly recordContentHash: string | null;
  readonly kind: DocumentRow['kind'];
  readonly locale: Locale;
  readonly consentPurposes: string[];
  readonly requiresPatientSignature: boolean;
  readonly requiresProfessionalSignature: boolean;
  readonly professionalId: string | null;
  readonly content: DocumentContent;
  readonly party: Party;
}

/** Freezes the content, renders the PDF/A-2b original, stores it encrypted and records the document. */
export async function createDocument(ctx: ActionContext, id: string, n: NewDocument): Promise<DocumentRow> {
  const now = ctx.services.now();
  const meta: PdfMeta = { title: n.content.title, author: n.party.clinicName, subject: n.kind, documentId: id, createdAt: now, language: n.locale };
  const pdf = await renderDocumentPdf(documentModel(meta, n.content, n.locale));
  const stored = await storePdf(ctx.tx, ctx.services, { orgId: n.orgId, clinicId: n.clinicId, patientId: n.patientId, documentId: id, bytes: pdf, createdBy: ctx.actor?.userId ?? null, revision: 'original' });
  const [row] = await ctx.tx
    .insert(documents)
    .values({
      id,
      organizationId: n.orgId,
      clinicId: n.clinicId,
      patientId: n.patientId,
      templateId: n.templateId,
      templateVersionId: n.templateVersionId,
      procedureId: n.procedureId,
      sessionId: n.sessionId,
      recordId: n.recordId,
      recordContentHash: n.recordContentHash,
      kind: n.kind,
      title: n.content.title,
      locale: n.locale,
      contentCiphertext: sealJson(ctx.services.crypto, 'documents', 'content', id, n.content),
      consentPurposes: n.consentPurposes,
      requiresPatientSignature: n.requiresPatientSignature,
      requiresProfessionalSignature: n.requiresProfessionalSignature,
      professionalId: n.professionalId,
      originalObjectId: stored.objectId,
      originalSha256: stored.sha256,
      currentObjectId: stored.objectId,
      currentSha256: stored.sha256,
      pageCount: await pageCountOf(pdf),
      issuedAt: now,
      issuedBy: ctx.actor?.userId ?? null,
    })
    .returning();
  return row!;
}

/** The content of a document issued from a template version. */
export function contentFrom(
  version: { title: string; blocks: DocumentBlock[] },
  r: { values: Partial<Record<Variable, string>>; name: string; idDoc: string | null; professionalName: string | null; procedureName: string | null },
  party: Party,
  flags: { patient: boolean; professional: boolean },
  locale: Locale,
): DocumentContent {
  const facts = [
    { label: TX.patient[locale], value: r.name },
    ...(r.idDoc ? [{ label: TX.patientDocument[locale], value: r.idDoc }] : []),
    ...(r.procedureName ? [{ label: TX.procedure[locale], value: r.procedureName }] : []),
    ...(r.professionalName ? [{ label: TX.professional[locale], value: r.professionalName }] : []),
    { label: TX.issuedAt[locale], value: r.values.date! },
  ];
  const signers = [
    ...(flags.patient ? [{ role: TX.patient[locale], name: r.name, method: TX.signerPatientMethod[locale] }] : []),
    ...(flags.professional ? [{ role: TX.professional[locale], name: r.professionalName ?? '', method: TX.signerProfessionalMethod[locale] }] : []),
  ];
  return {
    v: 1,
    header: { name: party.clinicName, lines: [...party.address, ...(party.taxId ? [party.taxId] : [])] },
    title: fill(version.title, r.values),
    facts,
    blocks: fillBlocks(version.blocks, r.values),
    closing: flags.patient ? TX.closing[locale] : null,
    signers,
    timeZone: party.timeZone,
    patientName: r.name,
    patientDocument: r.idDoc,
  };
}

export const usedVariables = (title: string, blocks: readonly DocumentBlock[]) => [...new Set(['date', ...variablesIn(title, blocks)])];

/** Status from the signatures applied so far. */
export function statusOf(d: Pick<DocumentRow, 'requiresPatientSignature' | 'requiresProfessionalSignature' | 'patientSignedAt' | 'professionalSignedAt'>): DocumentRow['status'] {
  const needed = [d.requiresPatientSignature && !d.patientSignedAt, d.requiresProfessionalSignature && !d.professionalSignedAt];
  const done = [!!d.patientSignedAt, !!d.professionalSignedAt].filter(Boolean).length;
  if (!needed.some(Boolean)) return done > 0 ? 'signed' : 'issued';
  return done > 0 ? 'partially_signed' : 'issued';
}

/** Why the professional cannot sign right now (null: they can). */
export function professionalBlock(d: DocumentRow, userId: string | null): 'not_required' | 'already_signed' | 'patient_signature_pending' | 'other_professional' | 'archived' | null {
  if (d.deletedAt) return 'archived';
  if (!d.requiresProfessionalSignature) return 'not_required';
  if (d.professionalSignedAt) return 'already_signed';
  if (d.requiresPatientSignature && !d.patientSignedAt) return 'patient_signature_pending';
  if (d.professionalId && d.professionalId !== userId) return 'other_professional';
  return null;
}

export async function templateInfo(tx: Tx, d: Pick<DocumentRow, 'templateId' | 'templateVersionId'>) {
  if (!d.templateId) return null;
  const [r] = await tx
    .select({ id: documentTemplates.id, name: documentTemplates.name, number: documentTemplateVersions.number })
    .from(documentTemplates)
    .leftJoin(documentTemplateVersions, eq(documentTemplateVersions.id, sql`${d.templateVersionId}::uuid`))
    .where(eq(documentTemplates.id, d.templateId));
  return r ? { id: r.id, name: r.name, version: r.number } : null;
}

export async function latestRequests(tx: Tx, documentId: string) {
  return tx.select().from(documentSigningRequests).where(and(eq(documentSigningRequests.documentId, documentId), isNull(documentSigningRequests.deletedAt))).orderBy(desc(documentSigningRequests.createdAt)).limit(20);
}

export async function signaturesOf(tx: Tx, documentId: string) {
  return tx.select().from(documentSignatures).where(and(eq(documentSignatures.documentId, documentId), isNull(documentSignatures.deletedAt))).orderBy(asc(documentSignatures.signedAt));
}

export async function sessionOf(tx: Tx, patientId: string, sessionId: string) {
  const [s] = await tx.select().from(treatmentSessions).where(and(eq(treatmentSessions.id, sessionId), eq(treatmentSessions.patientId, patientId), isNull(treatmentSessions.deletedAt)));
  if (!s) throw new AppError('not_found', { details: { resource: 'session' } });
  return s;
}
