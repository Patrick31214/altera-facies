import { and, eq, isNull, sql } from 'drizzle-orm';
import { credentials, mfaTotpFactors, newId, recoveryCodes, users, webauthnCredentials, type Tx } from '@af/db';
import { aadFor, type FieldEncryption } from '../crypto/fields';
import { hashPassword } from '../crypto/passwords';
import { normalizeEmail } from '../validators/index';

export const emailAad = (userId: string) => aadFor('users', 'email', userId);

export async function findUserIdByEmail(tx: Tx, crypto: FieldEncryption, email: string): Promise<string | null> {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;
  const [row] = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.emailBidx, crypto.blindIndex('email', normalized)), isNull(users.deletedAt)));
  return row?.id ?? null;
}

export interface NewUser {
  readonly email: string;
  readonly displayName: string;
  readonly password: string | null;
  readonly locale?: 'pt-BR' | 'en' | 'es';
}

/** Creates a user with an encrypted e-mail (and its blind index) and an argon2id password. */
export async function createUser(tx: Tx, crypto: FieldEncryption, input: NewUser): Promise<string> {
  const email = normalizeEmail(input.email);
  if (!email) throw new Error('invalid e-mail');
  const id = newId();
  await tx.insert(users).values({
    id,
    emailCiphertext: crypto.encrypt(email, emailAad(id)),
    emailBidx: crypto.blindIndex('email', email),
    displayName: input.displayName.trim(),
    locale: input.locale ?? 'pt-BR',
    passwordChangedAt: input.password ? new Date() : null,
  });
  if (input.password) {
    await tx.insert(credentials).values({ id: newId(), userId: id, kind: 'password', secretHash: await hashPassword(input.password) });
  }
  return id;
}

export interface UserProfile {
  readonly id: string;
  readonly email: string;
  readonly displayName: string;
  readonly locale: 'pt-BR' | 'en' | 'es';
  readonly timeZone: string;
  readonly status: 'active' | 'disabled';
  readonly mfaEnrolledAt: Date | null;
  readonly lastSignInAt: Date | null;
  readonly lockedUntil: Date | null;
  readonly passwordChangedAt: Date | null;
}

export async function loadUserProfile(tx: Tx, crypto: FieldEncryption, userId: string): Promise<UserProfile | null> {
  const [u] = await tx.select().from(users).where(and(eq(users.id, userId), isNull(users.deletedAt)));
  if (!u) return null;
  return {
    id: u.id,
    email: await crypto.decrypt(u.emailCiphertext, emailAad(u.id)),
    displayName: u.displayName,
    locale: u.locale,
    timeZone: u.timeZone,
    status: u.status,
    mfaEnrolledAt: u.mfaEnrolledAt,
    lastSignInAt: u.lastSignInAt,
    lockedUntil: u.lockedUntil,
    passwordChangedAt: u.passwordChangedAt,
  };
}

export interface FactorSummary {
  readonly totp: { readonly id: string; readonly createdAt: Date; readonly label: string } | null;
  readonly passkeys: number;
  readonly recoveryCodesRemaining: number;
  readonly recoveryCodesGeneratedAt: Date | null;
}

/** All second factors of a user in one round trip. */
export async function factorSummary(tx: Tx, userId: string): Promise<FactorSummary> {
  const result = await tx.execute<{
    totp_id: string | null;
    totp_created: Date | null;
    totp_label: string | null;
    passkeys: number;
    codes_left: number;
    codes_at: Date | null;
  }>(sql`
    select
      (select id from mfa_totp_factors where user_id = ${userId} and confirmed_at is not null and deleted_at is null limit 1) as totp_id,
      (select created_at from mfa_totp_factors where user_id = ${userId} and confirmed_at is not null and deleted_at is null limit 1) as totp_created,
      (select label from mfa_totp_factors where user_id = ${userId} and confirmed_at is not null and deleted_at is null limit 1) as totp_label,
      (select count(*)::int from webauthn_credentials where user_id = ${userId} and deleted_at is null) as passkeys,
      (select count(*)::int from recovery_codes where user_id = ${userId} and used_at is null) as codes_left,
      (select max(created_at) from recovery_codes where user_id = ${userId}) as codes_at`);
  // A select without FROM always returns exactly one row.
  const r = result.rows[0]!;
  return {
    totp: r.totp_id ? { id: r.totp_id, createdAt: new Date(r.totp_created as Date), label: r.totp_label as string } : null,
    passkeys: Number(r.passkeys),
    recoveryCodesRemaining: Number(r.codes_left),
    recoveryCodesGeneratedAt: r.codes_at ? new Date(r.codes_at) : null,
  };
}

export function hasStrongFactor(f: FactorSummary): boolean {
  return f.totp !== null || f.passkeys > 0;
}

export const authTables = { credentials, mfaTotpFactors, recoveryCodes, webauthnCredentials };
