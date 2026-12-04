import { bigint, boolean, char, date, integer, jsonb, numeric, pgTable, primaryKey, smallint, text, uuid } from 'drizzle-orm/pg-core';
import { bytea, standardColumns, tstz } from './_common';

/** Build 2 clinical core (migration 0201). Quantities are numeric strings (exact decimals). */
export type ProductKind = 'toxin' | 'filler' | 'biostimulator' | 'hyaluronidase' | 'skinbooster' | 'anesthetic' | 'other';
export type StockUnit = 'U' | 'ml' | 'vial';

export const patientCounters = pgTable('patient_counters', {
  organizationId: uuid('organization_id').primaryKey(),
  lastNumber: integer('last_number').notNull().default(0),
});

export const patients = pgTable('patients', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  primaryClinicId: uuid('primary_clinic_id'),
  recordNumber: integer('record_number').notNull(),
  subjectRef: text('subject_ref').notNull(),
  fullNameCiphertext: text('full_name_ciphertext').notNull(),
  profileCiphertext: text('profile_ciphertext'),
  birthDateCiphertext: text('birth_date_ciphertext'),
  birthYear: smallint('birth_year'),
  country: char('country', { length: 2 }).notNull().default('BR'),
  preferredLocale: text('preferred_locale').$type<'pt-BR' | 'en' | 'es'>().notNull().default('pt-BR'),
  status: text('status').$type<'active' | 'inactive' | 'deceased'>().notNull().default('active'),
  source: text('source'),
  responsibleProfessionalId: uuid('responsible_professional_id'),
  lastVisitAt: tstz('last_visit_at'),
  nextVisitAt: tstz('next_visit_at'),
});

export const patientSearchTerms = pgTable(
  'patient_search_terms',
  {
    patientId: uuid('patient_id').notNull(),
    organizationId: uuid('organization_id').notNull(),
    term: bytea('term').notNull(),
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.term, t.patientId] })],
);

export const patientContacts = pgTable('patient_contacts', {
  ...standardColumns(),
  patientId: uuid('patient_id').notNull(),
  organizationId: uuid('organization_id').notNull(),
  kind: text('kind').$type<'phone' | 'email'>().notNull(),
  valueCiphertext: text('value_ciphertext').notNull(),
  valueBidx: bytea('value_bidx').notNull(),
  hint: text('hint'),
  label: text('label'),
  isPrimary: boolean('is_primary').notNull().default(false),
  whatsapp: boolean('whatsapp').notNull().default(false),
  verifiedAt: tstz('verified_at'),
});

export const patientDocuments = pgTable('patient_documents', {
  ...standardColumns(),
  patientId: uuid('patient_id').notNull(),
  organizationId: uuid('organization_id').notNull(),
  country: char('country', { length: 2 }).notNull(),
  type: text('type').notNull(),
  valueCiphertext: text('value_ciphertext').notNull(),
  valueBidx: bytea('value_bidx').notNull(),
  hint: text('hint'),
});

export const patientConsents = pgTable('patient_consents', {
  ...standardColumns(),
  patientId: uuid('patient_id').notNull(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id'),
  purpose: text('purpose').notNull(),
  textVersion: text('text_version').notNull(),
  method: text('method').$type<'attested' | 'signed' | 'portal'>().notNull(),
  sessionId: uuid('session_id'),
  documentId: uuid('document_id'),
  grantedAt: tstz('granted_at').notNull().defaultNow(),
  revokedAt: tstz('revoked_at'),
  revokedBy: uuid('revoked_by'),
  revocationReason: text('revocation_reason'),
  recordedBy: uuid('recorded_by'),
  evidence: jsonb('evidence').$type<Record<string, unknown>>().notNull().default({}),
});

export const patientAlerts = pgTable('patient_alerts', {
  ...standardColumns(),
  patientId: uuid('patient_id').notNull(),
  organizationId: uuid('organization_id').notNull(),
  kind: text('kind').$type<'allergy' | 'contraindication' | 'condition' | 'medication'>().notNull(),
  severity: text('severity').$type<'low' | 'moderate' | 'high' | 'critical'>().notNull().default('moderate'),
  blocks: text('blocks').array().notNull().default([]),
  descriptionCiphertext: text('description_ciphertext').notNull(),
  source: text('source').$type<'manual' | 'anamnesis' | 'portal' | 'import'>().notNull().default('manual'),
  sourceId: uuid('source_id'),
  active: boolean('active').notNull().default(true),
  recordedBy: uuid('recorded_by'),
});

export const procedures = pgTable('procedures', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  name: text('name').notNull(),
  category: text('category').notNull().default('other'),
  durationMinutes: integer('duration_minutes').notNull().default(60),
  bufferMinutes: integer('buffer_minutes').notNull().default(0),
  priceCents: bigint('price_cents', { mode: 'number' }),
  currency: char('currency', { length: 3 }),
  consentTemplateKey: text('consent_template_key'),
  careProtocolKey: text('care_protocol_key'),
  color: text('color'),
  active: boolean('active').notNull().default(true),
});

export const products = pgTable('products', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  kind: text('kind').$type<ProductKind>().notNull(),
  name: text('name').notNull(),
  manufacturer: text('manufacturer'),
  registration: text('registration'),
  stockUnit: text('stock_unit').$type<StockUnit>().notNull(),
  quantityPerPackage: numeric('quantity_per_package', { precision: 12, scale: 3 }).notNull(),
  openedStabilityHours: integer('opened_stability_hours'),
  minStockPackages: integer('min_stock_packages').notNull().default(0),
  reorderPackages: integer('reorder_packages').notNull().default(0),
  preferredSupplierId: uuid('preferred_supplier_id'),
  substances: text('substances').array().notNull().default([]),
  active: boolean('active').notNull().default(true),
});

export const stockLocations = pgTable('stock_locations', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  name: text('name').notNull(),
  refrigerated: boolean('refrigerated').notNull().default(false),
  active: boolean('active').notNull().default(true),
});

export const stockLots = pgTable('stock_lots', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  productId: uuid('product_id').notNull(),
  code: text('code').notNull(),
  codeNormalized: text('code_normalized').notNull(),
  expiresOn: date('expires_on', { mode: 'string' }).notNull(),
  locationId: uuid('location_id'),
  quantityReceived: numeric('quantity_received', { precision: 14, scale: 3 }).notNull(),
  quantityRemaining: numeric('quantity_remaining', { precision: 14, scale: 3 }).notNull(),
  packagesReceived: integer('packages_received').notNull(),
  packagesSealed: integer('packages_sealed').notNull(),
  unitCostCents: bigint('unit_cost_cents', { mode: 'number' }),
  currency: char('currency', { length: 3 }),
  supplierId: uuid('supplier_id'),
  purchaseOrderId: uuid('purchase_order_id'),
  receivedAt: tstz('received_at').notNull().defaultNow(),
  status: text('status').$type<'active' | 'depleted' | 'quarantined' | 'recalled' | 'discarded'>().notNull().default('active'),
  notes: text('notes'),
});

export const stockMovements = pgTable('stock_movements', {
  id: uuid('id').primaryKey(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  lotId: uuid('lot_id').notNull(),
  productId: uuid('product_id').notNull(),
  kind: text('kind').$type<'receipt' | 'application' | 'adjustment' | 'transfer_in' | 'transfer_out' | 'discard' | 'expiry' | 'reversal'>().notNull(),
  quantity: numeric('quantity', { precision: 14, scale: 3 }).notNull(),
  packages: integer('packages').notNull().default(0),
  reason: text('reason'),
  sourceType: text('source_type'),
  sourceId: uuid('source_id'),
  reversesId: uuid('reverses_id'),
  performedBy: uuid('performed_by'),
  occurredAt: tstz('occurred_at').notNull().defaultNow(),
  createdAt: tstz('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
});

export type SessionStatus = 'scheduled' | 'in_progress' | 'completed' | 'cancelled' | 'no_show';

export const treatmentSessions = pgTable('treatment_sessions', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  number: integer('number').notNull(),
  professionalId: uuid('professional_id'),
  procedureId: uuid('procedure_id'),
  appointmentId: uuid('appointment_id'),
  startsAt: tstz('starts_at').notNull(),
  endsAt: tstz('ends_at'),
  status: text('status').$type<SessionStatus>().notNull().default('scheduled'),
  procedureSummary: text('procedure_summary'),
  notesCiphertext: text('notes_ciphertext'),
  checklist: jsonb('checklist').$type<Record<string, unknown>>().notNull().default({}),
  startedAt: tstz('started_at'),
  completedAt: tstz('completed_at'),
});

/** One item of the Clinical Checklist template (migration 0205). Built-in items have no label. */
export interface ChecklistTemplateItem {
  readonly key: string;
  readonly phase: 'before' | 'during' | 'after';
  readonly label: string | null;
  readonly required: boolean;
  readonly position: number;
}

/** The Clinical Checklist template of an organization (clinic_id null) or of one unit (migration 0205). */
export const clinicalChecklistTemplates = pgTable('clinical_checklist_templates', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id'),
  items: jsonb('items').$type<ChecklistTemplateItem[]>().notNull(),
  version: integer('version').notNull().default(1),
});

export const clinicalRecords = pgTable('clinical_records', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  sessionId: uuid('session_id'),
  professionalId: uuid('professional_id').notNull(),
  status: text('status').$type<'draft' | 'signed'>().notNull().default('draft'),
  contentCiphertext: text('content_ciphertext').notNull(),
  contentHash: char('content_hash', { length: 64 }),
  intercurrence: boolean('intercurrence').notNull().default(false),
  returnOn: date('return_on', { mode: 'string' }),
  signedAt: tstz('signed_at'),
  signedBy: uuid('signed_by'),
  signatureId: uuid('signature_id'),
  source: text('source').$type<'manual' | 'dictation' | 'ai_proposal' | 'import'>().notNull().default('manual'),
  aiProposalId: uuid('ai_proposal_id'),
});

export const recordApplications = pgTable('record_applications', {
  ...standardColumns(),
  recordId: uuid('record_id').notNull(),
  organizationId: uuid('organization_id').notNull(),
  position: integer('position').notNull(),
  productId: uuid('product_id'),
  productKind: text('product_kind').$type<ProductKind>().notNull(),
  productName: text('product_name'),
  lotId: uuid('lot_id'),
  lotCode: text('lot_code'),
  regionId: text('region_id').notNull(),
  side: text('side').$type<'left' | 'right' | 'bilateral' | 'midline'>().notNull().default('midline'),
  quantity: numeric('quantity', { precision: 12, scale: 3 }).notNull(),
  unit: text('unit').$type<StockUnit>().notNull(),
  depth: text('depth'),
  technique: text('technique'),
  plannedPointId: uuid('planned_point_id'),
  stockMovementId: uuid('stock_movement_id'),
});

export const recordAmendments = pgTable('record_amendments', {
  ...standardColumns(),
  recordId: uuid('record_id').notNull(),
  organizationId: uuid('organization_id').notNull(),
  authorId: uuid('author_id').notNull(),
  reason: text('reason').notNull(),
  contentCiphertext: text('content_ciphertext').notNull(),
  contentHash: char('content_hash', { length: 64 }).notNull(),
  signedAt: tstz('signed_at'),
  signatureId: uuid('signature_id'),
});

export type PhotoAngle = 'front' | 'left_45' | 'right_45' | 'left_profile' | 'right_profile' | 'top' | 'bottom' | 'other';
export type PhotoExpression = 'neutral' | 'smile' | 'frown' | 'raised_brows' | 'eyes_closed' | 'pucker' | 'squint' | 'other';

export const patientPhotos = pgTable('patient_photos', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id'),
  patientId: uuid('patient_id').notNull(),
  sessionId: uuid('session_id'),
  objectId: uuid('object_id').notNull(),
  kind: text('kind').$type<'standardized' | 'clinical' | 'incident' | 'document'>().notNull().default('standardized'),
  angle: text('angle').$type<PhotoAngle>().notNull(),
  expression: text('expression').$type<PhotoExpression>().notNull().default('neutral'),
  takenAt: tstz('taken_at').notNull(),
  consentId: uuid('consent_id'),
  capture: jsonb('capture').$type<Record<string, unknown>>().notNull().default({}),
});

export const beautyPlans = pgTable('beauty_plans', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  professionalId: uuid('professional_id').notNull(),
  status: text('status').$type<BeautyPlanStatus>().notNull().default('draft'),
  title: text('title').notNull(),
  contentCiphertext: text('content_ciphertext').notNull(),
  currency: char('currency', { length: 3 }).notNull(),
  totalCents: bigint('total_cents', { mode: 'number' }).notNull().default(0),
  discountCents: bigint('discount_cents', { mode: 'number' }).notNull().default(0),
  validUntil: date('valid_until', { mode: 'string' }),
  version: integer('version').notNull().default(1),
  sentAt: tstz('sent_at'),
  viewedAt: tstz('viewed_at'),
  decidedAt: tstz('decided_at'),
  aiProposalId: uuid('ai_proposal_id'),
  // Build 2 · Beauty Plan module (migration 0240): payment options, payment state, acceptance, progress.
  paymentStatus: text('payment_status').$type<BeautyPlanPaymentStatus>().notNull().default('none'),
  paymentMethods: text('payment_methods').array().$type<BeautyPlanMethod[]>().notNull().default(['pix', 'boleto', 'card']),
  maxInstallments: integer('max_installments').notNull().default(1),
  cashDiscountBps: integer('cash_discount_bps').notNull().default(0),
  allowPerStep: boolean('allow_per_step').notNull().default(false),
  paymentOption: text('payment_option').$type<BeautyPlanPaymentOption>(),
  targetCents: bigint('target_cents', { mode: 'number' }),
  paidCents: bigint('paid_cents', { mode: 'number' }).notNull().default(0),
  refundedCents: bigint('refunded_cents', { mode: 'number' }).notNull().default(0),
  acceptedAt: tstz('accepted_at'),
  acceptedVersion: integer('accepted_version'),
  startedAt: tstz('started_at'),
  completedAt: tstz('completed_at'),
  faceAnalysisId: uuid('face_analysis_id'),
  sentChannel: text('sent_channel').$type<'whatsapp' | 'email' | 'portal'>(),
});

export type BeautyPlanStatus = 'draft' | 'sent' | 'viewed' | 'accepted' | 'in_progress' | 'completed' | 'declined' | 'expired' | 'cancelled';
export type BeautyPlanPaymentStatus = 'none' | 'pending' | 'partially_paid' | 'paid' | 'partially_refunded' | 'refunded';
export type BeautyPlanMethod = 'pix' | 'boleto' | 'card';
export type BeautyPlanPaymentOption = 'cash' | 'card' | 'per_step';

export const beautyPlanItems = pgTable('beauty_plan_items', {
  ...standardColumns(),
  planId: uuid('plan_id').notNull(),
  organizationId: uuid('organization_id').notNull(),
  position: integer('position').notNull(),
  title: text('title').notNull(),
  description: text('description'),
  procedureId: uuid('procedure_id'),
  productKind: text('product_kind').$type<ProductKind>(),
  regionIds: text('region_ids').array().notNull().default([]),
  quantity: numeric('quantity', { precision: 12, scale: 3 }),
  unit: text('unit').$type<StockUnit>(),
  plannedFor: date('planned_for', { mode: 'string' }),
  sessions: integer('sessions').notNull().default(1),
  priceCents: bigint('price_cents', { mode: 'number' }).notNull(),
});
