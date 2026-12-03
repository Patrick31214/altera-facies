import { boolean, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { countryColumns } from './countries';
import { bytea, standardColumns, tstz, type Locale, type ScopeType } from './_common';

export const organizations = pgTable('organizations', {
  ...standardColumns(),
  name: text('name').notNull(),
  legalName: text('legal_name'),
  slug: text('slug').notNull(),
  status: text('status').$type<'active' | 'suspended'>().notNull().default('active'),
  timeZone: text('time_zone').notNull().default('America/Sao_Paulo'),
  locale: text('locale').$type<Locale>().notNull().default('pt-BR'),
  // Build 4 (countries): ISO 3166-1 country, generic tax ID and postal address (migration 0100).
  ...countryColumns(),
});

export const clinics = pgTable('clinics', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  name: text('name').notNull(),
  slug: text('slug').notNull(),
  phoneCiphertext: text('phone_ciphertext'),
  phoneBidx: bytea('phone_bidx'),
  timeZone: text('time_zone').notNull().default('America/Sao_Paulo'),
  status: text('status').$type<'active' | 'suspended'>().notNull().default('active'),
  // Build 4 (countries): ISO 3166-1 country, generic tax ID and postal address (migration 0100).
  ...countryColumns(),
});

export const memberships = pgTable('memberships', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  userId: uuid('user_id').notNull(),
  status: text('status').$type<'active' | 'suspended'>().notNull().default('active'),
  title: text('title'),
  invitedBy: uuid('invited_by'),
  joinedAt: tstz('joined_at').notNull().defaultNow(),
});

export const membershipClinics = pgTable('membership_clinics', {
  ...standardColumns(),
  membershipId: uuid('membership_id').notNull(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
});

export const permissions = pgTable('permissions', {
  ...standardColumns(),
  key: text('key').notNull(),
  module: text('module').notNull(),
  resource: text('resource').notNull(),
  action: text('action').notNull(),
  allowedScopes: text('allowed_scopes').array().$type<ScopeType[]>().notNull(),
  sensitive: boolean('sensitive').notNull().default(false),
  selfService: boolean('self_service').notNull().default(false),
});

export const roles = pgTable('roles', {
  ...standardColumns(),
  organizationId: uuid('organization_id'),
  name: text('name').notNull(),
  description: text('description'),
  systemKey: text('system_key'),
});

export const rolePermissions = pgTable('role_permissions', {
  ...standardColumns(),
  roleId: uuid('role_id').notNull(),
  organizationId: uuid('organization_id'),
  permissionKey: text('permission_key').notNull(),
  scopeType: text('scope_type').$type<ScopeType>().notNull(),
});

/** Migration 0204: template permissions already offered to a built-in role (granted once, never re-added). */
export const roleTemplateOffers = pgTable('role_template_offers', {
  ...standardColumns(),
  roleId: uuid('role_id').notNull(),
  organizationId: uuid('organization_id'),
  permissionKey: text('permission_key').notNull(),
  scopeType: text('scope_type').$type<ScopeType>().notNull(),
});

export const grants = pgTable('grants', {
  ...standardColumns(),
  userId: uuid('user_id').notNull(),
  permissionKey: text('permission_key').notNull(),
  scopeType: text('scope_type').$type<ScopeType>().notNull(),
  organizationId: uuid('organization_id'),
  clinicId: uuid('clinic_id'),
  grantedBy: uuid('granted_by'),
  sourceRoleId: uuid('source_role_id'),
  expiresAt: tstz('expires_at'),
  note: text('note'),
});

export interface InvitationGrantSpec {
  permissionKey: string;
  scopeType: ScopeType;
  clinicId?: string | null;
}

export const invitations = pgTable('invitations', {
  ...standardColumns(),
  organizationId: uuid('organization_id'),
  emailCiphertext: text('email_ciphertext').notNull(),
  emailBidx: bytea('email_bidx').notNull(),
  displayName: text('display_name'),
  title: text('title'),
  message: text('message'),
  tokenHash: bytea('token_hash').notNull(),
  expiresAt: tstz('expires_at').notNull(),
  roleId: uuid('role_id'),
  grantSpec: jsonb('grant_spec').$type<InvitationGrantSpec[]>().notNull().default([]),
  clinicIds: uuid('clinic_ids').array().notNull().default([]),
  invitedBy: uuid('invited_by').notNull(),
  acceptedAt: tstz('accepted_at'),
  acceptedUserId: uuid('accepted_user_id'),
  revokedAt: tstz('revoked_at'),
  revokedBy: uuid('revoked_by'),
});
