import { bigint, boolean, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { bytea, inet, standardColumns, tstz, type Locale } from './_common';

export const users = pgTable('users', {
  ...standardColumns(),
  emailCiphertext: text('email_ciphertext').notNull(),
  emailBidx: bytea('email_bidx').notNull(),
  displayName: text('display_name').notNull(),
  phoneCiphertext: text('phone_ciphertext'),
  phoneBidx: bytea('phone_bidx'),
  locale: text('locale').$type<Locale>().notNull().default('pt-BR'),
  timeZone: text('time_zone').notNull().default('America/Sao_Paulo'),
  status: text('status').$type<'active' | 'disabled'>().notNull().default('active'),
  failedSignInCount: integer('failed_sign_in_count').notNull().default(0),
  lockedUntil: tstz('locked_until'),
  lastSignInAt: tstz('last_sign_in_at'),
  mfaEnrolledAt: tstz('mfa_enrolled_at'),
  passwordChangedAt: tstz('password_changed_at'),
});

export const credentials = pgTable('credentials', {
  ...standardColumns(),
  userId: uuid('user_id').notNull(),
  kind: text('kind').$type<'password'>().notNull().default('password'),
  secretHash: text('secret_hash').notNull(),
});

export const mfaTotpFactors = pgTable('mfa_totp_factors', {
  ...standardColumns(),
  userId: uuid('user_id').notNull(),
  secretCiphertext: text('secret_ciphertext').notNull(),
  label: text('label').notNull().default('Autenticador'),
  confirmedAt: tstz('confirmed_at'),
  lastUsedStep: bigint('last_used_step', { mode: 'number' }),
});

export const webauthnCredentials = pgTable('webauthn_credentials', {
  ...standardColumns(),
  userId: uuid('user_id').notNull(),
  credentialId: text('credential_id').notNull(),
  publicKey: bytea('public_key').notNull(),
  signCount: bigint('sign_count', { mode: 'number' }).notNull().default(0),
  transports: text('transports').array().notNull().default([]),
  aaguid: text('aaguid'),
  deviceType: text('device_type').$type<'singleDevice' | 'multiDevice'>(),
  backedUp: boolean('backed_up').notNull().default(false),
  name: text('name').notNull().default('Passkey'),
  lastUsedAt: tstz('last_used_at'),
});

export const recoveryCodes = pgTable('recovery_codes', {
  ...standardColumns(),
  userId: uuid('user_id').notNull(),
  codeHash: bytea('code_hash').notNull(),
  usedAt: tstz('used_at'),
});

export const devices = pgTable('devices', {
  ...standardColumns(),
  userId: uuid('user_id').notNull(),
  deviceUuid: uuid('device_uuid').notNull(),
  platform: text('platform').$type<'web' | 'ios' | 'android'>().notNull(),
  name: text('name'),
  userAgent: text('user_agent'),
  firstSeenAt: tstz('first_seen_at').notNull().defaultNow(),
  lastSeenAt: tstz('last_seen_at').notNull().defaultNow(),
  lastIp: inet('last_ip'),
});

export type SessionState = 'pending_mfa' | 'pending_mfa_setup' | 'active' | 'revoked' | 'expired';
export type MfaMethod = 'totp' | 'webauthn' | 'recovery_code';

export const sessions = pgTable('sessions', {
  ...standardColumns(),
  userId: uuid('user_id').notNull(),
  deviceId: uuid('device_id'),
  kind: text('kind').$type<'web' | 'mobile'>().notNull(),
  state: text('state').$type<SessionState>().notNull(),
  tokenHash: bytea('token_hash'),
  accessExpiresAt: tstz('access_expires_at'),
  mfaMethod: text('mfa_method').$type<MfaMethod>(),
  mfaVerifiedAt: tstz('mfa_verified_at'),
  mfaFailedAttempts: integer('mfa_failed_attempts').notNull().default(0),
  stepUpAt: tstz('step_up_at'),
  ip: inet('ip'),
  userAgent: text('user_agent'),
  lastSeenAt: tstz('last_seen_at').notNull().defaultNow(),
  idleExpiresAt: tstz('idle_expires_at').notNull(),
  absoluteExpiresAt: tstz('absolute_expires_at').notNull(),
  revokedAt: tstz('revoked_at'),
  revokedBy: uuid('revoked_by'),
  revokeReason: text('revoke_reason'),
});

export const refreshTokens = pgTable('refresh_tokens', {
  ...standardColumns(),
  sessionId: uuid('session_id').notNull(),
  tokenHash: bytea('token_hash').notNull(),
  expiresAt: tstz('expires_at').notNull(),
  usedAt: tstz('used_at'),
});

export const authTokens = pgTable('auth_tokens', {
  ...standardColumns(),
  userId: uuid('user_id').notNull(),
  purpose: text('purpose').$type<'password_reset'>().notNull(),
  tokenHash: bytea('token_hash').notNull(),
  expiresAt: tstz('expires_at').notNull(),
  usedAt: tstz('used_at'),
  requestedIp: inet('requested_ip'),
});

export const founder = pgTable('founder', {
  singleton: boolean('singleton').primaryKey().default(true),
  userId: uuid('user_id').notNull(),
  bootstrappedAt: tstz('bootstrapped_at').notNull().defaultNow(),
  bootstrappedFrom: text('bootstrapped_from'),
});

