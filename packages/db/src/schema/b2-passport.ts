// Build 2 · The Beauty Passport and its share links: Drizzle tables (mirror of migration 0265).
import { boolean, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { bytea, standardColumns, tstz } from './_common';

export type PassportSection = 'procedures' | 'products' | 'alerts' | 'photos';

export const passportSettings = pgTable('passport_settings', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  patientLinksEnabled: boolean('patient_links_enabled').notNull().default(true),
  maxLinkHours: integer('max_link_hours').notNull().default(720),
  defaultLinkHours: integer('default_link_hours').notNull().default(168),
});

export const passportLinks = pgTable('passport_links', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id'),
  patientId: uuid('patient_id').notNull(),
  tokenHash: bytea('token_hash').notNull(),
  sections: text('sections').array().$type<PassportSection[]>().notNull(),
  expiresAt: tstz('expires_at').notNull(),
  recipientLabel: text('recipient_label'),
  accessCodeHash: bytea('access_code_hash'),
  codeFailures: integer('code_failures').notNull().default(0),
  codeLockedUntil: tstz('code_locked_until'),
  createdVia: text('created_via').$type<'portal' | 'staff'>().notNull(),
  createdByUser: uuid('created_by_user'),
  createdByAccount: uuid('created_by_account'),
  creationReason: text('creation_reason'),
  revokedAt: tstz('revoked_at'),
  revokedVia: text('revoked_via').$type<'portal' | 'staff' | 'consent'>(),
  revokedByUser: uuid('revoked_by_user'),
  revokedByAccount: uuid('revoked_by_account'),
  revocationReason: text('revocation_reason'),
  viewCount: integer('view_count').notNull().default(0),
  firstViewedAt: tstz('first_viewed_at'),
  lastViewedAt: tstz('last_viewed_at'),
});

export const passportViews = pgTable('passport_views', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  linkId: uuid('link_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  viewedAt: tstz('viewed_at').notNull(),
  ipHash: bytea('ip_hash'),
  userAgent: text('user_agent'),
  device: text('device'),
});
