// Build 2 · Beauty Plan sending, the patient view, acceptance, signature and payment: Drizzle tables (mirror of this module's migrations).
import { bigint, boolean, char, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { standardColumns, tstz } from './_common';
import type { BeautyPlanMethod } from './clinical';

/** Migration 0240. */
export type BeautyPlanEventKind =
  | 'created'
  | 'sent'
  | 'resent'
  | 'viewed'
  | 'revised'
  | 'accepted'
  | 'expired'
  | 'cancelled'
  | 'archived'
  | 'restored'
  | 'charge_created'
  | 'charge_canceled'
  | 'payment_paid'
  | 'payment_failed'
  | 'payment_refunded'
  | 'payment_expired'
  | 'step_linked'
  | 'step_unlinked'
  | 'started'
  | 'completed';

/** A sent version, frozen: what the patient received and accepted (sealed snapshot). */
export const beautyPlanVersions = pgTable('beauty_plan_versions', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  planId: uuid('plan_id').notNull(),
  number: integer('number').notNull(),
  contentCiphertext: text('content_ciphertext').notNull(),
  contentSha256: char('content_sha256', { length: 64 }).notNull(),
  investmentCents: bigint('investment_cents', { mode: 'number' }).notNull(),
  currency: char('currency', { length: 3 }).notNull(),
  documentId: uuid('document_id').notNull(),
  sentAt: tstz('sent_at').notNull(),
  sentBy: uuid('sent_by'),
  acceptedAt: tstz('accepted_at'),
  supersededAt: tstz('superseded_at'),
  supersededReason: text('superseded_reason'),
});

/** The plan's status timeline (append-only). */
export const beautyPlanEvents = pgTable('beauty_plan_events', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  planId: uuid('plan_id').notNull(),
  version: integer('version').notNull(),
  kind: text('kind').$type<BeautyPlanEventKind>().notNull(),
  actorType: text('actor_type').$type<'user' | 'patient' | 'system'>().notNull(),
  actorUserId: uuid('actor_user_id'),
  data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
  at: tstz('at').notNull().defaultNow(),
});

/** A plan step done (or booked) in a treatment session. */
export const beautyPlanItemSessions = pgTable('beauty_plan_item_sessions', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  planId: uuid('plan_id').notNull(),
  itemId: uuid('item_id').notNull(),
  sessionId: uuid('session_id').notNull(),
  linkedBy: uuid('linked_by'),
});

/** The clinic's plan presentation (logo, accent colour) and default payment options. */
export const beautyPlanSettings = pgTable('beauty_plan_settings', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id'),
  logoObjectId: uuid('logo_object_id'),
  accentColor: text('accent_color'),
  defaultValidityDays: integer('default_validity_days').notNull().default(30),
  paymentMethods: text('payment_methods').array().$type<BeautyPlanMethod[]>().notNull().default(['pix', 'boleto', 'card']),
  maxInstallments: integer('max_installments').notNull().default(10),
  cashDiscountBps: integer('cash_discount_bps').notNull().default(0),
  allowPerStep: boolean('allow_per_step').notNull().default(false),
  closingNote: text('closing_note'),
});

/** A patient's receipt of a paid charge (PDF/A, generated once). */
export const paymentReceipts = pgTable('payment_receipts', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  chargeId: uuid('charge_id').notNull(),
  objectId: uuid('object_id').notNull(),
  sha256: char('sha256', { length: 64 }).notNull(),
  issuedAt: tstz('issued_at').notNull(),
});
