// Build 2 · Consent templates, e-signature (patients: OTP; professionals: ICP-Brasil) and PDF/A documents: Drizzle tables (mirror of this module's migrations).
import { boolean, char, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { bytea, standardColumns, tstz, type Locale } from './_common';

/** Migration 0230. */
export type DocumentKind = 'consent' | 'image_use' | 'treatment' | 'post_care' | 'contract' | 'other';
export type IssuedDocumentKind = DocumentKind | 'clinical_record';

/** A block of a template (or of an issued document, with the variables filled in). */
export interface DocumentBlock {
  kind: 'heading' | 'paragraph' | 'bullets';
  text?: string;
  items?: string[];
}

export type DocumentTemplateVersionStatus = 'draft' | 'published' | 'superseded' | 'discarded';
export type DocumentStatus = 'issued' | 'partially_signed' | 'signed';
export type SigningRequestStatus = 'pending' | 'signed' | 'cancelled' | 'expired' | 'locked';
export type DocumentMessageChannel = 'whatsapp' | 'email' | 'portal';

export const documentTemplates = pgTable('document_templates', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  templateKey: text('template_key'),
  name: text('name').notNull(),
  kind: text('kind').$type<DocumentKind>().notNull(),
  description: text('description'),
  consentPurposes: text('consent_purposes').array().notNull().default([]),
  requiresPatientSignature: boolean('requires_patient_signature').notNull().default(true),
  requiresProfessionalSignature: boolean('requires_professional_signature').notNull().default(false),
  publishedVersionId: uuid('published_version_id'),
  latestVersionId: uuid('latest_version_id'),
});

export const documentTemplateVersions = pgTable('document_template_versions', {
  ...standardColumns(),
  templateId: uuid('template_id').notNull(),
  organizationId: uuid('organization_id').notNull(),
  number: integer('number').notNull(),
  status: text('status').$type<DocumentTemplateVersionStatus>().notNull().default('draft'),
  locale: text('locale').$type<Locale>().notNull().default('pt-BR'),
  title: text('title').notNull(),
  blocks: jsonb('blocks').$type<DocumentBlock[]>().notNull(),
  contentHash: char('content_hash', { length: 64 }).notNull(),
  publishedAt: tstz('published_at'),
  publishedBy: uuid('published_by'),
});

export const documentTemplateProcedures = pgTable('document_template_procedures', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  templateId: uuid('template_id').notNull(),
  procedureId: uuid('procedure_id').notNull(),
});

export const documents = pgTable('documents', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id'),
  patientId: uuid('patient_id').notNull(),
  templateId: uuid('template_id'),
  templateVersionId: uuid('template_version_id'),
  procedureId: uuid('procedure_id'),
  sessionId: uuid('session_id'),
  recordId: uuid('record_id'),
  recordContentHash: char('record_content_hash', { length: 64 }),
  kind: text('kind').$type<IssuedDocumentKind>().notNull(),
  title: text('title').notNull(),
  locale: text('locale').$type<Locale>().notNull().default('pt-BR'),
  contentCiphertext: text('content_ciphertext').notNull(),
  consentPurposes: text('consent_purposes').array().notNull().default([]),
  requiresPatientSignature: boolean('requires_patient_signature').notNull(),
  requiresProfessionalSignature: boolean('requires_professional_signature').notNull(),
  professionalId: uuid('professional_id'),
  status: text('status').$type<DocumentStatus>().notNull().default('issued'),
  originalObjectId: uuid('original_object_id').notNull(),
  originalSha256: char('original_sha256', { length: 64 }).notNull(),
  currentObjectId: uuid('current_object_id').notNull(),
  currentSha256: char('current_sha256', { length: 64 }).notNull(),
  pageCount: integer('page_count').notNull(),
  issuedAt: tstz('issued_at').notNull(),
  issuedBy: uuid('issued_by'),
  patientSignedAt: tstz('patient_signed_at'),
  professionalSignedAt: tstz('professional_signed_at'),
});

export const documentSigningRequests = pgTable('document_signing_requests', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id'),
  documentId: uuid('document_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  channel: text('channel').$type<'whatsapp' | 'email' | 'portal'>().notNull(),
  tokenHash: bytea('token_hash').notNull(),
  status: text('status').$type<SigningRequestStatus>().notNull().default('pending'),
  expiresAt: tstz('expires_at').notNull(),
  sentBy: uuid('sent_by'),
  sentAt: tstz('sent_at').notNull(),
  deliveryChannel: text('delivery_channel').$type<DocumentMessageChannel>(),
  openedAt: tstz('opened_at'),
  codeHash: bytea('code_hash'),
  codeExpiresAt: tstz('code_expires_at'),
  codeSentAt: tstz('code_sent_at'),
  codeChannel: text('code_channel').$type<DocumentMessageChannel>(),
  codeDestinationHint: text('code_destination_hint'),
  codeAttempts: integer('code_attempts').notNull().default(0),
  codesSent: integer('codes_sent').notNull().default(0),
  failedAttempts: integer('failed_attempts').notNull().default(0),
  codeVerifiedAt: tstz('code_verified_at'),
  accessKeyHash: bytea('access_key_hash'),
  accessExpiresAt: tstz('access_expires_at'),
  signedAt: tstz('signed_at'),
  evidenceId: uuid('evidence_id'),
  cancelledAt: tstz('cancelled_at'),
  cancelledBy: uuid('cancelled_by'),
  cancellationReason: text('cancellation_reason'),
});

export const documentEvidence = pgTable('document_evidence', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  documentId: uuid('document_id').notNull(),
  requestId: uuid('request_id').notNull(),
  kind: text('kind').$type<'patient_otp'>().notNull(),
  evidenceCiphertext: text('evidence_ciphertext').notNull(),
  evidenceSha256: char('evidence_sha256', { length: 64 }).notNull(),
});

export const documentSignatures = pgTable('document_signatures', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  documentId: uuid('document_id').notNull(),
  kind: text('kind').$type<'patient_seal' | 'professional_icp'>().notNull(),
  signerUserId: uuid('signer_user_id'),
  signerName: text('signer_name').notNull(),
  signerCpfHint: text('signer_cpf_hint'),
  certificateSubject: text('certificate_subject').notNull(),
  certificateIssuer: text('certificate_issuer').notNull(),
  certificateSerial: text('certificate_serial').notNull(),
  certificateSha256: char('certificate_sha256', { length: 64 }).notNull(),
  certificateNotAfter: tstz('certificate_not_after').notNull(),
  chainTrust: text('chain_trust').$type<'anchor' | 'shape' | 'platform'>().notNull(),
  pscId: text('psc_id'),
  evidenceId: uuid('evidence_id'),
  inputSha256: char('input_sha256', { length: 64 }).notNull(),
  outputSha256: char('output_sha256', { length: 64 }).notNull(),
  outputObjectId: uuid('output_object_id').notNull(),
  signedAt: tstz('signed_at').notNull(),
});

export const documentIcpSessions = pgTable('document_icp_sessions', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id'),
  documentId: uuid('document_id').notNull(),
  userId: uuid('user_id').notNull(),
  pscId: text('psc_id').notNull(),
  stateHash: bytea('state_hash').notNull(),
  codeVerifierCiphertext: text('code_verifier_ciphertext'),
  status: text('status').$type<'pending' | 'completed' | 'failed' | 'expired'>().notNull().default('pending'),
  expiresAt: tstz('expires_at').notNull(),
  failureReason: text('failure_reason'),
  signatureId: uuid('signature_id'),
  completedAt: tstz('completed_at'),
});
