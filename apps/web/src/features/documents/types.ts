import type { paths } from '@af/sdk';

type Json<T> = T extends { content: { 'application/json': infer R } } ? R : never;
type Ok<T> = T extends { responses: { 200: infer R } }
  ? Json<R>
  : T extends { responses: { 201: infer R } }
    ? Json<R>
    : never;

/** Shapes of the documents and e-signature API (generated from the action registry's OpenAPI). */
export type DocumentList = Ok<paths['/documents']['get']>;
export type DocumentSummary = DocumentList['items'][number];
export type DocumentDetail = Ok<paths['/documents/{documentId}']['get']>;
export type DocumentRequest = DocumentDetail['requests'][number];
export type DocumentSignature = DocumentDetail['signatures'][number];
export type DocumentBlock = DocumentDetail['content']['blocks'][number];
export type IssueOptions = Ok<paths['/documents/options']['get']>;
export type EvidenceList = Ok<paths['/documents/{documentId}/evidence']['get']>;
export type Verification = Ok<paths['/documents/{documentId}/verification']['get']>;
export type IcpProviders = Ok<paths['/documents/icp/providers']['get']>;
export type TemplateList = Ok<paths['/documents/templates']['get']>;
export type TemplateItem = TemplateList['items'][number];
export type TemplateDetail = Ok<paths['/documents/templates/{templateId}']['get']>;
export type TemplateKind = TemplateItem['kind'];
export type SigningView = Ok<paths['/documents/signing/{token}']['get']>;
export type SigningReading = Ok<paths['/documents/signing/{token}/verify']['post']>;
export type SigningDone = Ok<paths['/documents/signing/{token}/sign']['post']>;

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The patient's signing link token (32 random bytes, base64url). */
export const SIGNING_TOKEN = /^[A-Za-z0-9_-]{43}$/;

export const TEMPLATE_KINDS = [
  'consent',
  'image_use',
  'treatment',
  'post_care',
  'contract',
  'other',
] as const;
export const BLOCK_KINDS = ['heading', 'paragraph', 'bullets'] as const;
export type BlockKind = (typeof BLOCK_KINDS)[number];

/** Template variables (filled when a document is issued), as `{{name}}` in the text. */
export const TEMPLATE_VARIABLES = [
  'patient.name',
  'patient.document',
  'patient.birth_date',
  'clinic.name',
  'clinic.address',
  'clinic.tax_id',
  'clinic.city',
  'organization.name',
  'professional.name',
  'procedure.name',
  'date',
] as const;
export type TemplateVariable = (typeof TEMPLATE_VARIABLES)[number];
