// Build 2 · The patient portal: patient sign-in and self-service (LGPD): Drizzle tables (mirror of this module's migrations).
import { bigint, boolean, integer, jsonb, pgTable, text, time, uuid } from 'drizzle-orm/pg-core';
import { bytea, inet, standardColumns, tstz, type Locale } from './_common';

/** Migration 0260. */
export type PortalContactKind = 'phone' | 'email';
export type PortalLinkStatus = 'invited' | 'active' | 'revoked';
export type PortalCodeChannel = 'whatsapp' | 'email';
export type PortalSessionMethod = 'code_whatsapp' | 'code_email' | 'passkey';
export type PortalSessionRevokeReason = 'sign_out' | 'sign_out_everywhere' | 'removed_device' | 'access_revoked' | 'account_disabled';
export type PortalSignInEventKind = 'code_requested' | 'code_failed' | 'code_verified' | 'passkey_failed' | 'locked' | 'rate_limited';
export type PortalPushStatus = 'pending' | 'sent' | 'skipped' | 'deferred' | 'failed';

export const portalAccounts = pgTable('portal_accounts', {
  ...standardColumns(),
  status: text('status').$type<'active' | 'disabled'>().notNull().default('active'),
  locale: text('locale').$type<Locale>().notNull().default('pt-BR'),
  timeZone: text('time_zone').notNull().default('America/Sao_Paulo'),
  failedCodeCount: integer('failed_code_count').notNull().default(0),
  lockedUntil: tstz('locked_until'),
  lastSignInAt: tstz('last_sign_in_at'),
  pushCategories: jsonb('push_categories').$type<Record<string, boolean>>().notNull().default({}),
  quietHoursEnabled: boolean('quiet_hours_enabled').notNull().default(false),
  quietStart: time('quiet_start').notNull().default('22:00'),
  quietEnd: time('quiet_end').notNull().default('07:00'),
});

export const portalContacts = pgTable('portal_contacts', {
  ...standardColumns(),
  accountId: uuid('account_id').notNull(),
  kind: text('kind').$type<PortalContactKind>().notNull(),
  valueCiphertext: text('value_ciphertext').notNull(),
  valueBidx: bytea('value_bidx').notNull(),
  hint: text('hint').notNull(),
  verifiedAt: tstz('verified_at').notNull(),
  lastUsedAt: tstz('last_used_at'),
});

export const portalLinks = pgTable('portal_links', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  clinicId: uuid('clinic_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  accountId: uuid('account_id'),
  status: text('status').$type<PortalLinkStatus>().notNull().default('invited'),
  contactId: uuid('contact_id').notNull(),
  contactKind: text('contact_kind').$type<PortalContactKind>().notNull(),
  inviteTokenHash: bytea('invite_token_hash'),
  inviteExpiresAt: tstz('invite_expires_at'),
  invitedBy: uuid('invited_by').notNull(),
  invitedAt: tstz('invited_at').notNull(),
  inviteChannel: text('invite_channel').$type<PortalCodeChannel>(),
  acceptedAt: tstz('accepted_at'),
  revokedAt: tstz('revoked_at'),
  revokedBy: uuid('revoked_by'),
  revokeReason: text('revoke_reason'),
  messagesReadAt: tstz('messages_read_at'),
});

export const portalCodes = pgTable('portal_codes', {
  ...standardColumns(),
  purpose: text('purpose').$type<'sign_in' | 'invite'>().notNull(),
  accountId: uuid('account_id'),
  linkId: uuid('link_id'),
  channel: text('channel').$type<PortalCodeChannel>().notNull(),
  contactBidx: bytea('contact_bidx').notNull(),
  codeHash: bytea('code_hash').notNull(),
  attempts: integer('attempts').notNull().default(0),
  expiresAt: tstz('expires_at').notNull(),
  ip: inet('ip'),
});

export const portalSignInEvents = pgTable('portal_sign_in_events', {
  id: uuid('id').primaryKey(),
  occurredAt: tstz('occurred_at').notNull().defaultNow(),
  kind: text('kind').$type<PortalSignInEventKind>().notNull(),
  contactBidx: bytea('contact_bidx'),
  ipHash: bytea('ip_hash'),
  accountId: uuid('account_id'),
});

export const portalSessions = pgTable('portal_sessions', {
  ...standardColumns(),
  accountId: uuid('account_id').notNull(),
  tokenHash: bytea('token_hash').notNull(),
  tokenIssuedAt: tstz('token_issued_at').notNull(),
  previousTokenHash: bytea('previous_token_hash'),
  previousValidUntil: tstz('previous_valid_until'),
  method: text('method').$type<PortalSessionMethod>().notNull(),
  deviceUuid: uuid('device_uuid'),
  userAgent: text('user_agent'),
  ip: inet('ip'),
  lastSeenAt: tstz('last_seen_at').notNull().defaultNow(),
  idleExpiresAt: tstz('idle_expires_at').notNull(),
  absoluteExpiresAt: tstz('absolute_expires_at').notNull(),
  revokedAt: tstz('revoked_at'),
  revokeReason: text('revoke_reason').$type<PortalSessionRevokeReason>(),
});

export const portalPasskeys = pgTable('portal_passkeys', {
  ...standardColumns(),
  accountId: uuid('account_id').notNull(),
  credentialId: text('credential_id').notNull(),
  publicKey: bytea('public_key').notNull(),
  signCount: bigint('sign_count', { mode: 'number' }).notNull().default(0),
  transports: text('transports').array().notNull().default([]),
  name: text('name').notNull(),
  aaguid: text('aaguid'),
  backedUp: boolean('backed_up').notNull().default(false),
  lastUsedAt: tstz('last_used_at'),
});

export const portalPushSubscriptions = pgTable('portal_push_subscriptions', {
  ...standardColumns(),
  accountId: uuid('account_id').notNull(),
  deviceUuid: uuid('device_uuid'),
  endpointCiphertext: text('endpoint_ciphertext').notNull(),
  endpointHash: bytea('endpoint_hash').notNull(),
  p256dhCiphertext: text('p256dh_ciphertext').notNull(),
  authCiphertext: text('auth_ciphertext').notNull(),
  label: text('label').notNull(),
  userAgent: text('user_agent'),
  status: text('status').$type<'active' | 'expired' | 'removed'>().notNull().default('active'),
  lastSuccessAt: tstz('last_success_at'),
  lastFailureAt: tstz('last_failure_at'),
  failureCount: integer('failure_count').notNull().default(0),
});

export const portalNotifications = pgTable('portal_notifications', {
  ...standardColumns(),
  accountId: uuid('account_id').notNull(),
  patientId: uuid('patient_id'),
  category: text('category').notNull(),
  title: text('title').notNull(),
  body: text('body'),
  link: text('link').notNull(),
  sourceType: text('source_type'),
  sourceId: text('source_id'),
  readAt: tstz('read_at'),
  pushStatus: text('push_status').$type<PortalPushStatus>().notNull().default('pending'),
  pushDeferredUntil: tstz('push_deferred_until'),
});

export const portalPhotoShares = pgTable('portal_photo_shares', {
  ...standardColumns(),
  organizationId: uuid('organization_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  photoId: uuid('photo_id').notNull(),
  sharedBy: uuid('shared_by').notNull(),
  sharedAt: tstz('shared_at').notNull(),
});
