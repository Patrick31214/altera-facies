import { randomUUID } from 'node:crypto';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  authTokens,
  credentials,
  invitations,
  memberships,
  membershipClinics,
  mfaTotpFactors,
  newId,
  organizations,
  recoveryCodes,
  sessions,
  users,
  webauthnCredentials,
  withContext,
  clinics,
  type Tx,
} from '@af/db';
import { defineAction } from '../actions/define';
import type { ActionContext, Services } from '../actions/types';
import { auditDetached } from '../actions/executor';
import { AppError } from '../errors';
import { t } from '../i18n/index';
import { burnPasswordCheck, checkPasswordPolicy, hashPassword, passwordNeedsRehash, verifyPassword } from '../crypto/passwords';
import { activateSession, createPendingSession, revokeAllSessions, revokeSessionRow, rotateRefreshToken, type IssuedSession } from '../auth/sessions';
import { csrfTokenFor, generateRecoveryCodes, hashRecoveryCode, hashToken, newOpaqueToken } from '../auth/tokens';
import { createTotpSecret, totpQrSvg, totpUri, verifyTotp } from '../auth/totp';
import {
  passkeyAuthenticationOptions,
  passkeyRegistrationOptions,
  verifyPasskeyAuthentication,
  verifyPasskeyRegistration,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '../auth/webauthn';
import { aadFor } from '../crypto/fields';
import { createUser, factorSummary, findUserIdByEmail, hasStrongFactor, loadUserProfile } from '../auth/users';
import { randomToken } from '../crypto/primitives';
import { OK, S, iso, isoOrNull, okOutput, requireActor, zId, zIso } from './shared';
import { applyInvitationGrants } from './team-grants';

// ── Shared shapes ────────────────────────────────────────────────────────────────
export const zClient = z.enum(['web', 'mobile']).default('web');

export const zSessionResult = z.object({
  state: z.enum(['active', 'mfa_required', 'mfa_setup_required']),
  methods: z.array(z.enum(['totp', 'webauthn', 'recovery_code'])),
  displayName: z.string(),
  /** Mobile only: the bearer access token (15 min) and the rotating refresh token. */
  accessToken: z.string().optional(),
  accessTokenExpiresAt: zIso().optional(),
  refreshToken: z.string().optional(),
  refreshTokenExpiresAt: zIso().optional(),
});
type SessionResult = z.input<typeof zSessionResult>;

/** Places the issued session where the client expects it: cookie (web) or response body (mobile). */
function deliver(ctx: ActionContext, issued: IssuedSession, base: Omit<SessionResult, 'accessToken' | 'refreshToken'>): SessionResult {
  ctx.effects.session = {
    kind: issued.kind,
    token: issued.token,
    sessionId: issued.sessionId,
    expiresAt: issued.expiresAt,
    ...(issued.refreshToken ? { refreshToken: issued.refreshToken, refreshExpiresAt: issued.refreshExpiresAt } : {}),
  };
  if (issued.kind === 'web') return base;
  return {
    ...base,
    accessToken: issued.token,
    accessTokenExpiresAt: iso(issued.expiresAt),
    ...(issued.refreshToken ? { refreshToken: issued.refreshToken, refreshTokenExpiresAt: isoOrNull(issued.refreshExpiresAt ?? null) ?? undefined } : {}),
  };
}

async function methodsOf(tx: Tx, userId: string): Promise<('totp' | 'webauthn' | 'recovery_code')[]> {
  const f = await factorSummary(tx, userId);
  const m: ('totp' | 'webauthn' | 'recovery_code')[] = [];
  if (f.totp) m.push('totp');
  if (f.passkeys > 0) m.push('webauthn');
  if (f.recoveryCodesRemaining > 0) m.push('recovery_code');
  return m;
}

function client(ctx: ActionContext) {
  return { ip: ctx.request.ip, userAgent: ctx.request.userAgent, deviceUuid: ctx.effects.deviceUuid ?? ctx.request.deviceUuid };
}

/** A device id for this browser (long-lived cookie) or app installation (X-Device-Id). */
function ensureDevice(ctx: ActionContext, kind: 'web' | 'mobile'): void {
  if (kind === 'mobile' && !ctx.request.deviceUuid) throw new AppError('bad_request', { details: { header: 'X-Device-Id' } });
  if (kind === 'web' && !ctx.request.deviceUuid) ctx.effects.deviceUuid = randomUUID();
}

async function isFounder(services: Services, userId: string) {
  return services.permissions.isFounder(userId);
}

// ── Sign-in (step 1: password) ────────────────────────────────────────────────────
export const signIn = defineAction({
  id: 'auth.sign_in',
  method: 'POST',
  path: '/auth/sign-in',
  summary: S('Entrar com e-mail e senha', 'Sign in with e-mail and password', 'Iniciar sesión con correo y contraseña'),
  tags: ['auth'],
  auth: 'public',
  tenant: 'none',
  permission: null,
  audit: 'none',
  ai: 'never',
  dbScope: 'system',
  successStatus: 200,
  rateLimit: { max: 10, windowSeconds: 60, by: 'ip' },
  input: z.object({ email: z.string().max(320), password: z.string().min(1).max(256), client: zClient }),
  output: zSessionResult,
  handler: async (ctx, input) => {
    const { services } = ctx;
    const now = services.now();
    const userId = await findUserIdByEmail(ctx.tx, services.crypto, input.email);
    const [user] = userId ? await ctx.tx.select().from(users).where(eq(users.id, userId)) : [];
    const [cred] = userId
      ? await ctx.tx.select().from(credentials).where(and(eq(credentials.userId, userId), isNull(credentials.deletedAt)))
      : [];
    const fail = async (reason: string, targetUser: string | null) => {
      await auditDetached(services, {
        action: 'auth.sign_in',
        outcome: 'failure',
        actorType: 'system',
        actorUserId: targetUser,
        targetType: 'user',
        targetId: targetUser,
        reason,
        ip: ctx.request.ip,
        userAgent: ctx.request.userAgent,
        requestId: ctx.request.requestId,
      });
    };
    if (!user || !cred) {
      await burnPasswordCheck(input.password);
      await fail('unknown_email', null);
      throw new AppError('invalid_credentials');
    }
    const founder = await isFounder(services, user.id);
    if (!founder && user.lockedUntil && user.lockedUntil > now) {
      await fail('locked', user.id);
      throw new AppError('account_locked', { details: { until: iso(user.lockedUntil) } });
    }
    const valid = await verifyPassword(cred.secretHash, input.password);
    if (!valid) {
      // Bookkeeping must survive the error response: own transaction.
      await withContext(services.db, { scope: 'system', userId: user.id }, async (tx) => {
        const attempts = user.failedSignInCount + 1;
        const lock = !founder && attempts >= services.config.lockout.maxAttempts;
        await tx
          .update(users)
          .set({
            failedSignInCount: lock ? 0 : attempts,
            lockedUntil: lock ? new Date(now.getTime() + services.config.lockout.lockMinutes * 60_000) : user.lockedUntil,
          })
          .where(eq(users.id, user.id));
      });
      await fail('wrong_password', user.id);
      throw new AppError('invalid_credentials');
    }
    if (user.status !== 'active' || user.deletedAt) {
      await fail('disabled', user.id);
      throw new AppError('account_disabled');
    }
    if (passwordNeedsRehash(cred.secretHash)) {
      await ctx.tx.update(credentials).set({ secretHash: await hashPassword(input.password) }).where(eq(credentials.id, cred.id));
    }
    ensureDevice(ctx, input.client);
    const methods = await methodsOf(ctx.tx, user.id);
    const enrolled = user.mfaEnrolledAt !== null && (methods.includes('totp') || methods.includes('webauthn'));
    const issued = await createPendingSession(ctx.tx, services, {
      userId: user.id,
      kind: input.client,
      state: enrolled ? 'pending_mfa' : 'pending_mfa_setup',
      client: client(ctx),
    });
    await ctx.tx.update(users).set({ failedSignInCount: 0 }).where(eq(users.id, user.id));
    await ctx.audit({ action: 'auth.sign_in.password', targetType: 'user', targetId: user.id, metadata: { client: input.client } });
    return deliver(ctx, issued, {
      state: enrolled ? 'mfa_required' : 'mfa_setup_required',
      methods: enrolled ? methods : [],
      displayName: user.displayName,
    });
  },
});

// ── Second factor (step 2) ────────────────────────────────────────────────────────
async function pendingSession(ctx: ActionContext, expected: 'pending_mfa' | 'pending_mfa_setup') {
  const actor = requireActor(ctx);
  // No row lock here: failed attempts are counted in a separate transaction that must not
  // wait on this one. activateSession() locks the row and re-checks the state.
  const [s] = await ctx.tx.select().from(sessions).where(eq(sessions.id, actor.sessionId));
  if (!s || s.state !== expected) {
    throw new AppError(s?.state === 'active' ? 'conflict' : 'session_expired');
  }
  return s;
}

async function registerMfaFailure(ctx: ActionContext, sessionId: string, userId: string, method: string): Promise<never> {
  const { services } = ctx;
  await withContext(services.db, { scope: 'system', userId }, async (tx) => {
    const [s] = await tx
      .update(sessions)
      .set({ mfaFailedAttempts: sql`${sessions.mfaFailedAttempts} + 1` })
      .where(eq(sessions.id, sessionId))
      .returning({ attempts: sessions.mfaFailedAttempts });
    if (s && s.attempts >= services.config.lockout.maxMfaAttempts) {
      await revokeSessionRow(tx, sessionId, userId, 'too_many_mfa_attempts', services.now());
    }
  });
  await auditDetached(services, {
    action: 'auth.mfa.verify',
    outcome: 'failure',
    actorType: 'user',
    actorUserId: userId,
    targetType: 'session',
    targetId: sessionId,
    reason: `invalid_${method}`,
    ip: ctx.request.ip,
    userAgent: ctx.request.userAgent,
    requestId: ctx.request.requestId,
    sessionId,
  });
  throw new AppError('mfa_invalid_code');
}

/** Verifies a TOTP code or consumes a recovery code; returns true when valid. */
export async function checkCodeFactor(
  ctx: ActionContext,
  userId: string,
  method: 'totp' | 'recovery_code',
  code: string,
): Promise<boolean> {
  const { services, tx } = ctx;
  if (method === 'totp') {
    const [factor] = await tx
      .select()
      .from(mfaTotpFactors)
      .where(and(eq(mfaTotpFactors.userId, userId), isNull(mfaTotpFactors.deletedAt), sql`${mfaTotpFactors.confirmedAt} is not null`))
      .for('update');
    if (!factor) return false;
    const secret = await services.crypto.decrypt(factor.secretCiphertext, aadFor('mfa_totp_factors', 'secret', factor.id));
    const step = verifyTotp(secret, code, services.now(), factor.lastUsedStep);
    if (step === null) return false;
    await tx.update(mfaTotpFactors).set({ lastUsedStep: step }).where(eq(mfaTotpFactors.id, factor.id));
    return true;
  }
  const hash = hashRecoveryCode(services.config.secretKey, code);
  const used = await tx
    .update(recoveryCodes)
    .set({ usedAt: services.now() })
    .where(and(eq(recoveryCodes.userId, userId), eq(recoveryCodes.codeHash, hash), isNull(recoveryCodes.usedAt)))
    .returning({ id: recoveryCodes.id });
  return used.length === 1;
}

export const verifyMfa = defineAction({
  id: 'auth.mfa.verify',
  method: 'POST',
  path: '/auth/mfa/verify',
  summary: S('Confirmar o segundo fator', 'Confirm the second factor', 'Confirmar el segundo factor'),
  tags: ['auth'],
  auth: 'pending',
  tenant: 'none',
  permission: null,
  audit: 'none',
  ai: 'never',
  dbScope: 'system',
  successStatus: 200,
  rateLimit: { max: 10, windowSeconds: 60, by: 'ip' },
  input: z.object({ method: z.enum(['totp', 'recovery_code']), code: z.string().min(6).max(32) }),
  output: zSessionResult,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const s = await pendingSession(ctx, 'pending_mfa');
    if (s.mfaFailedAttempts >= ctx.services.config.lockout.maxMfaAttempts) throw new AppError('session_expired');
    const ok = await checkCodeFactor(ctx, actor.userId, input.method, input.code);
    if (!ok) return registerMfaFailure(ctx, s.id, actor.userId, input.method);
    const issued = await activateSession(ctx.tx, ctx.services, s.id, input.method);
    await ctx.audit({ action: 'auth.sign_in', targetType: 'user', targetId: actor.userId, metadata: { method: input.method } });
    const [u] = await ctx.tx.select({ name: users.displayName }).from(users).where(eq(users.id, actor.userId));
    return deliver(ctx, issued, { state: 'active', methods: [], displayName: u?.name ?? '' });
  },
});

// WebAuthn challenge keys
const regKey = (sessionId: string) => `webauthn:reg:${sessionId}`;
const authKey = (id: string) => `webauthn:auth:${id}`;

export const zPasskeyOptions = z.object({ challengeId: z.string(), options: z.record(z.string(), z.unknown()) });
const zAuthResponse = z.object({ id: z.string(), rawId: z.string(), type: z.literal('public-key'), response: z.record(z.string(), z.unknown()), clientExtensionResults: z.record(z.string(), z.unknown()).default({}), authenticatorAttachment: z.string().optional() }).loose();
const zRegResponse = zAuthResponse;

async function storedPasskeys(tx: Tx, userId: string) {
  const rows = await tx
    .select()
    .from(webauthnCredentials)
    .where(and(eq(webauthnCredentials.userId, userId), isNull(webauthnCredentials.deletedAt)));
  return rows.map((r) => ({ id: r.id, credentialId: r.credentialId, publicKey: r.publicKey, signCount: r.signCount, transports: r.transports }));
}

/** Verifies a passkey assertion for `userId` (or any user when null) and bumps its counter. */
export async function checkPasskey(
  ctx: ActionContext,
  challengeId: string,
  response: AuthenticationResponseJSON,
  userId: string | null,
): Promise<string | null> {
  const challenge = await ctx.services.challenges.take(authKey(challengeId));
  if (!challenge) return null;
  const [cred] = await ctx.tx
    .select()
    .from(webauthnCredentials)
    .where(and(eq(webauthnCredentials.credentialId, response.id), isNull(webauthnCredentials.deletedAt)))
    .for('update');
  if (!cred || (userId && cred.userId !== userId)) return null;
  const next = await verifyPasskeyAuthentication(ctx.services.config, response, challenge, cred);
  if (next === null) return null;
  await ctx.tx.update(webauthnCredentials).set({ signCount: next, lastUsedAt: ctx.services.now() }).where(eq(webauthnCredentials.id, cred.id));
  return cred.userId;
}

async function newAuthChallenge(ctx: ActionContext, userId: string | null) {
  const allow = userId ? await storedPasskeys(ctx.tx, userId) : null;
  const options = await passkeyAuthenticationOptions(ctx.services.config, allow);
  const challengeId = randomToken(16);
  await ctx.services.challenges.put(authKey(challengeId), options.challenge, 300);
  return { challengeId, options: options as unknown as Record<string, unknown> };
}

export const mfaPasskeyOptions = defineAction({
  id: 'auth.mfa.passkey_options',
  method: 'POST',
  path: '/auth/mfa/passkey/options',
  summary: S('Opções para confirmar com passkey', 'Options to confirm with a passkey', 'Opciones para confirmar con passkey'),
  tags: ['auth'],
  auth: 'pending',
  tenant: 'none',
  permission: null,
  audit: 'none',
  ai: 'never',
  dbScope: 'system',
  successStatus: 200,
  input: z.object({}),
  output: zPasskeyOptions,
  handler: async (ctx) => {
    const actor = requireActor(ctx);
    return newAuthChallenge(ctx, actor.userId);
  },
});

export const mfaPasskeyVerify = defineAction({
  id: 'auth.mfa.passkey_verify',
  method: 'POST',
  path: '/auth/mfa/passkey/verify',
  summary: S('Confirmar o segundo fator com passkey', 'Confirm the second factor with a passkey', 'Confirmar el segundo factor con passkey'),
  tags: ['auth'],
  auth: 'pending',
  tenant: 'none',
  permission: null,
  audit: 'none',
  ai: 'never',
  dbScope: 'system',
  successStatus: 200,
  rateLimit: { max: 10, windowSeconds: 60, by: 'ip' },
  input: z.object({ challengeId: z.string().max(64), response: zAuthResponse }),
  output: zSessionResult,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const s = await pendingSession(ctx, 'pending_mfa');
    const ok = await checkPasskey(ctx, input.challengeId, input.response as unknown as AuthenticationResponseJSON, actor.userId);
    if (!ok) return registerMfaFailure(ctx, s.id, actor.userId, 'webauthn');
    const issued = await activateSession(ctx.tx, ctx.services, s.id, 'webauthn');
    await ctx.audit({ action: 'auth.sign_in', targetType: 'user', targetId: actor.userId, metadata: { method: 'webauthn' } });
    const [u] = await ctx.tx.select({ name: users.displayName }).from(users).where(eq(users.id, actor.userId));
    return deliver(ctx, issued, { state: 'active', methods: [], displayName: u?.name ?? '' });
  },
});

// ── Passwordless sign-in with a passkey (phishing-resistant, user-verified) ─────────
export const passkeySignInOptions = defineAction({
  id: 'auth.passkey.options',
  method: 'POST',
  path: '/auth/passkey/options',
  summary: S('Opções para entrar com passkey', 'Options to sign in with a passkey', 'Opciones para iniciar sesión con passkey'),
  tags: ['auth'],
  auth: 'public',
  tenant: 'none',
  permission: null,
  audit: 'none',
  ai: 'never',
  dbScope: 'system',
  successStatus: 200,
  rateLimit: { max: 30, windowSeconds: 60, by: 'ip' },
  input: z.object({}),
  output: zPasskeyOptions,
  handler: async (ctx) => newAuthChallenge(ctx, null),
});

export const passkeySignIn = defineAction({
  id: 'auth.passkey.sign_in',
  method: 'POST',
  path: '/auth/passkey/sign-in',
  summary: S('Entrar com passkey', 'Sign in with a passkey', 'Iniciar sesión con passkey'),
  tags: ['auth'],
  auth: 'public',
  tenant: 'none',
  permission: null,
  audit: 'none',
  ai: 'never',
  dbScope: 'system',
  successStatus: 200,
  rateLimit: { max: 10, windowSeconds: 60, by: 'ip' },
  input: z.object({ challengeId: z.string().max(64), response: zAuthResponse, client: zClient }),
  output: zSessionResult,
  handler: async (ctx, input) => {
    const userId = await checkPasskey(ctx, input.challengeId, input.response as unknown as AuthenticationResponseJSON, null);
    if (!userId) {
      await auditDetached(ctx.services, { action: 'auth.sign_in', outcome: 'failure', actorType: 'system', reason: 'invalid_passkey', ip: ctx.request.ip, userAgent: ctx.request.userAgent, requestId: ctx.request.requestId });
      throw new AppError('invalid_credentials');
    }
    const [user] = await ctx.tx.select().from(users).where(eq(users.id, userId));
    if (!user || user.status !== 'active' || user.deletedAt) throw new AppError('account_disabled');
    ensureDevice(ctx, input.client);
    const pending = await createPendingSession(ctx.tx, ctx.services, { userId, kind: input.client, state: 'pending_mfa', client: client(ctx) });
    const issued = await activateSession(ctx.tx, ctx.services, pending.sessionId, 'webauthn');
    await ctx.audit({ action: 'auth.sign_in', targetType: 'user', targetId: userId, metadata: { method: 'passkey' } });
    return deliver(ctx, issued, { state: 'active', methods: [], displayName: user.displayName });
  },
});

// ── Forced 2FA enrollment (pending_mfa_setup sessions) ────────────────────────────
export const zTotpSetup = z.object({ factorId: zId(), secret: z.string(), otpauthUri: z.string(), qrSvg: z.string() });

/** Creates (or replaces) the unconfirmed TOTP factor for a user. */
export async function startTotpSetup(ctx: ActionContext, userId: string) {
  const { tx, services } = ctx;
  await tx.delete(mfaTotpFactors).where(and(eq(mfaTotpFactors.userId, userId), isNull(mfaTotpFactors.confirmedAt)));
  const secret = createTotpSecret();
  const id = newId();
  await tx.insert(mfaTotpFactors).values({ id, userId, secretCiphertext: services.crypto.encrypt(secret, aadFor('mfa_totp_factors', 'secret', id)) });
  const profile = await loadUserProfile(tx, services.crypto, userId);
  const uri = totpUri(secret, profile?.email ?? userId);
  return { factorId: id, secret, otpauthUri: uri, qrSvg: await totpQrSvg(uri) };
}

/** Confirms a pending TOTP factor with a first code; replaces any previous confirmed factor. */
export async function confirmTotp(ctx: ActionContext, userId: string, factorId: string, code: string): Promise<void> {
  const { tx, services } = ctx;
  const [factor] = await tx
    .select()
    .from(mfaTotpFactors)
    .where(and(eq(mfaTotpFactors.id, factorId), eq(mfaTotpFactors.userId, userId), isNull(mfaTotpFactors.confirmedAt)))
    .for('update');
  if (!factor) throw new AppError('not_found', { details: { resource: 'totp_factor' } });
  const secret = await services.crypto.decrypt(factor.secretCiphertext, aadFor('mfa_totp_factors', 'secret', factor.id));
  const step = verifyTotp(secret, code, services.now(), null);
  if (step === null) throw new AppError('mfa_invalid_code');
  // The replaced secret is a security secret: truly deleted (law 3 exception).
  await tx.delete(mfaTotpFactors).where(and(eq(mfaTotpFactors.userId, userId), sql`${mfaTotpFactors.confirmedAt} is not null`));
  await tx.update(mfaTotpFactors).set({ confirmedAt: services.now(), lastUsedStep: step }).where(eq(mfaTotpFactors.id, factorId));
}

/** Replaces the recovery codes (the old set is destroyed) and returns the new clear codes once. */
export async function regenerateRecoveryCodes(ctx: ActionContext, userId: string): Promise<string[]> {
  const codes = generateRecoveryCodes(10);
  await ctx.tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId));
  await ctx.tx.insert(recoveryCodes).values(
    codes.map((code) => ({ id: newId(), userId, codeHash: hashRecoveryCode(ctx.services.config.secretKey, code) })),
  );
  return codes;
}

async function finishEnrollment(ctx: ActionContext, sessionId: string, userId: string, method: 'totp' | 'webauthn') {
  const now = ctx.services.now();
  await ctx.tx.update(users).set({ mfaEnrolledAt: now }).where(and(eq(users.id, userId), isNull(users.mfaEnrolledAt)));
  const summary = await factorSummary(ctx.tx, userId);
  const codes = summary.recoveryCodesRemaining === 0 ? await regenerateRecoveryCodes(ctx, userId) : null;
  const issued = await activateSession(ctx.tx, ctx.services, sessionId, method);
  await ctx.audit({ action: 'auth.mfa.enrolled', targetType: 'user', targetId: userId, metadata: { method } });
  const [u] = await ctx.tx.select({ name: users.displayName }).from(users).where(eq(users.id, userId));
  return { issued, codes, displayName: u?.name ?? '' };
}

export const enrollTotpStart = defineAction({
  id: 'auth.enroll.totp_start',
  method: 'POST',
  path: '/auth/enroll/totp',
  summary: S('Iniciar configuração do aplicativo autenticador', 'Start authenticator app setup', 'Iniciar configuración de la aplicación de autenticación'),
  tags: ['auth'],
  auth: 'pending',
  tenant: 'none',
  permission: null,
  audit: 'none',
  ai: 'never',
  dbScope: 'system',
  input: z.object({}),
  output: zTotpSetup,
  handler: async (ctx) => {
    const actor = requireActor(ctx);
    await pendingSession(ctx, 'pending_mfa_setup');
    return startTotpSetup(ctx, actor.userId);
  },
});

const zEnrollResult = zSessionResult.extend({ recoveryCodes: z.array(z.string()).nullable() });

export const enrollTotpConfirm = defineAction({
  id: 'auth.enroll.totp_confirm',
  method: 'POST',
  path: '/auth/enroll/totp/confirm',
  summary: S('Confirmar o aplicativo autenticador', 'Confirm the authenticator app', 'Confirmar la aplicación de autenticación'),
  tags: ['auth'],
  auth: 'pending',
  tenant: 'none',
  permission: null,
  audit: 'none',
  ai: 'never',
  dbScope: 'system',
  successStatus: 200,
  rateLimit: { max: 10, windowSeconds: 60, by: 'ip' },
  input: z.object({ factorId: zId(), code: z.string().min(6).max(8) }),
  output: zEnrollResult,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const s = await pendingSession(ctx, 'pending_mfa_setup');
    await confirmTotp(ctx, actor.userId, input.factorId, input.code);
    const { issued, codes, displayName } = await finishEnrollment(ctx, s.id, actor.userId, 'totp');
    return { ...deliver(ctx, issued, { state: 'active', methods: [], displayName }), recoveryCodes: codes };
  },
});

/** Passkey registration options for the current user (challenge bound to the session). */
export async function startPasskeyRegistration(ctx: ActionContext, userId: string, sessionId: string) {
  const profile = await loadUserProfile(ctx.tx, ctx.services.crypto, userId);
  if (!profile) throw new AppError('not_found');
  const existing = await storedPasskeys(ctx.tx, userId);
  const options = await passkeyRegistrationOptions(ctx.services.config, { id: userId, email: profile.email, displayName: profile.displayName }, existing);
  await ctx.services.challenges.put(regKey(sessionId), options.challenge, 300);
  return { challengeId: sessionId, options: options as unknown as Record<string, unknown> };
}

export async function finishPasskeyRegistration(
  ctx: ActionContext,
  userId: string,
  sessionId: string,
  response: RegistrationResponseJSON,
  name: string,
): Promise<string> {
  const challenge = await ctx.services.challenges.take(regKey(sessionId));
  if (!challenge) throw new AppError('token_invalid');
  let verified: Awaited<ReturnType<typeof verifyPasskeyRegistration>>;
  try {
    verified = await verifyPasskeyRegistration(ctx.services.config, response, challenge);
  } catch (error) {
    throw new AppError('mfa_invalid_code', { cause: error });
  }
  if (!verified) throw new AppError('mfa_invalid_code');
  const id = newId();
  await ctx.tx.insert(webauthnCredentials).values({
    id,
    userId,
    credentialId: verified.credentialId,
    publicKey: verified.publicKey,
    signCount: verified.signCount,
    transports: verified.transports,
    aaguid: verified.aaguid,
    deviceType: verified.deviceType,
    backedUp: verified.backedUp,
    name,
  });
  return id;
}

export const enrollPasskeyOptions = defineAction({
  id: 'auth.enroll.passkey_options',
  method: 'POST',
  path: '/auth/enroll/passkey/options',
  summary: S('Opções para registrar uma passkey', 'Options to register a passkey', 'Opciones para registrar una passkey'),
  tags: ['auth'],
  auth: 'pending',
  tenant: 'none',
  permission: null,
  audit: 'none',
  ai: 'never',
  dbScope: 'system',
  successStatus: 200,
  input: z.object({}),
  output: zPasskeyOptions,
  handler: async (ctx) => {
    const actor = requireActor(ctx);
    const s = await pendingSession(ctx, 'pending_mfa_setup');
    return startPasskeyRegistration(ctx, actor.userId, s.id);
  },
});

export const enrollPasskeyVerify = defineAction({
  id: 'auth.enroll.passkey_verify',
  method: 'POST',
  path: '/auth/enroll/passkey/verify',
  summary: S('Registrar a passkey e concluir a configuração', 'Register the passkey and finish setup', 'Registrar la passkey y finalizar la configuración'),
  tags: ['auth'],
  auth: 'pending',
  tenant: 'none',
  permission: null,
  audit: 'none',
  ai: 'never',
  dbScope: 'system',
  successStatus: 200,
  input: z.object({ response: zRegResponse, name: z.string().trim().min(1).max(60).default('Passkey') }),
  output: zEnrollResult,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const s = await pendingSession(ctx, 'pending_mfa_setup');
    await finishPasskeyRegistration(ctx, actor.userId, s.id, input.response as unknown as RegistrationResponseJSON, input.name);
    const { issued, codes, displayName } = await finishEnrollment(ctx, s.id, actor.userId, 'webauthn');
    return { ...deliver(ctx, issued, { state: 'active', methods: [], displayName }), recoveryCodes: codes };
  },
});

// ── Session ───────────────────────────────────────────────────────────────────────
const zMembership = z.object({
  organizationId: zId(),
  organizationName: z.string(),
  title: z.string().nullable(),
  clinics: z.array(z.object({ id: zId(), name: z.string() })),
});

export const zGrantView = z.object({
  key: z.string(),
  scopeType: z.enum(['platform', 'organization', 'clinic', 'own']),
  organizationId: zId().nullable(),
  clinicId: zId().nullable(),
  expiresAt: zIso().nullable(),
});

export const getSession = defineAction({
  id: 'auth.session.get',
  method: 'GET',
  path: '/auth/session',
  summary: S('Sessão atual', 'Current session', 'Sesión actual'),
  tags: ['auth'],
  auth: 'pending',
  tenant: 'none',
  permission: null,
  audit: 'none',
  ai: 'never',
  input: z.object({}),
  output: z.object({
    state: z.enum(['active', 'pending_mfa', 'pending_mfa_setup']),
    sessionId: zId(),
    csrfToken: z.string(),
    stepUpValidUntil: zIso().nullable(),
    user: z.object({
      id: zId(),
      email: z.string(),
      displayName: z.string(),
      locale: z.enum(['pt-BR', 'en', 'es']),
      timeZone: z.string(),
      isFounder: z.boolean(),
    }),
    memberships: z.array(zMembership),
    grants: z.array(zGrantView),
    platformAccess: z.boolean(),
    /** Second-factor methods available to this account (for the verification step). */
    mfaMethods: z.array(z.enum(['totp', 'webauthn', 'recovery_code'])),
  }),
  handler: async (ctx) => {
    const actor = requireActor(ctx);
    const { tx, services } = ctx;
    const profile = await loadUserProfile(tx, services.crypto, actor.userId);
    if (!profile) throw new AppError('unauthenticated');
    const active = actor.sessionState === 'active';
    const rows = active
      ? await tx
          .select({ orgId: organizations.id, orgName: organizations.name, title: memberships.title, membershipId: memberships.id })
          .from(memberships)
          .innerJoin(organizations, eq(organizations.id, memberships.organizationId))
          .where(and(eq(memberships.userId, actor.userId), isNull(memberships.deletedAt), eq(memberships.status, 'active'), isNull(organizations.deletedAt)))
          .orderBy(organizations.name)
      : [];
    const clinicRows = rows.length
      ? await tx
          .select({ membershipId: membershipClinics.membershipId, id: clinics.id, name: clinics.name })
          .from(membershipClinics)
          .innerJoin(clinics, eq(clinics.id, membershipClinics.clinicId))
          .where(and(sql`${membershipClinics.membershipId} in ${rows.map((r) => r.membershipId)}`, isNull(membershipClinics.deletedAt), isNull(clinics.deletedAt)))
          .orderBy(clinics.name)
      : [];
    const perms = active ? ctx.perms : null;
    // A member with an organization-wide grant may act in every unit of that organization (the
    // tenant resolver allows it), so those units are listed as theirs to choose from too.
    const orgWideIds = [...new Set((perms?.grants ?? []).filter((g) => g.scopeType === 'organization' && g.orgId).map((g) => g.orgId as string))].filter((id) =>
      rows.some((r) => r.orgId === id),
    );
    const orgWideRows = orgWideIds.length
      ? await tx
          .select({ orgId: clinics.organizationId, id: clinics.id, name: clinics.name })
          .from(clinics)
          .where(and(sql`${clinics.organizationId} in ${orgWideIds}`, isNull(clinics.deletedAt)))
          .orderBy(clinics.name)
      : [];
    const clinicsOf = (r: (typeof rows)[number]) => {
      const own = clinicRows.filter((c) => c.membershipId === r.membershipId).map((c) => ({ id: c.id, name: c.name }));
      const wide = orgWideRows.filter((c) => c.orgId === r.orgId && !own.some((o) => o.id === c.id)).map((c) => ({ id: c.id, name: c.name }));
      return wide.length ? [...own, ...wide].sort((a, b) => a.name.localeCompare(b.name)) : own;
    };
    const window = services.config.session.stepUpMinutes * 60_000;
    return {
      state: actor.sessionState,
      sessionId: actor.sessionId,
      csrfToken: csrfTokenFor(services.config.secretKey, actor.sessionId),
      stepUpValidUntil: actor.stepUpAt ? iso(new Date(actor.stepUpAt.getTime() + window)) : null,
      user: {
        id: profile.id,
        email: profile.email,
        displayName: profile.displayName,
        locale: profile.locale,
        timeZone: profile.timeZone,
        isFounder: actor.isFounder,
      },
      memberships: rows.map((r) => ({
        organizationId: r.orgId,
        organizationName: r.orgName,
        title: r.title,
        clinics: clinicsOf(r),
      })),
      grants: (perms?.grants ?? []).map((g) => ({ key: g.key, scopeType: g.scopeType, organizationId: g.orgId, clinicId: g.clinicId, expiresAt: isoOrNull(g.expiresAt) })),
      platformAccess: actor.isFounder || (perms?.grants.some((g) => g.scopeType === 'platform') ?? false),
      mfaMethods: await methodsOf(tx, actor.userId),
    };
  },
});

export const signOut = defineAction({
  id: 'auth.sign_out',
  method: 'POST',
  path: '/auth/sign-out',
  summary: S('Sair', 'Sign out', 'Cerrar sesión'),
  tags: ['auth'],
  auth: 'pending',
  tenant: 'none',
  permission: null,
  audit: 'none',
  ai: 'never',
  dbScope: 'system',
  successStatus: 200,
  input: z.object({}),
  output: okOutput,
  handler: async (ctx) => {
    const actor = requireActor(ctx);
    await revokeSessionRow(ctx.tx, actor.sessionId, actor.userId, 'sign_out', ctx.services.now());
    ctx.effects.session = 'clear';
    await ctx.audit({ action: 'auth.sign_out', targetType: 'session', targetId: actor.sessionId });
    return OK;
  },
});

export const refreshToken = defineAction({
  id: 'auth.token.refresh',
  method: 'POST',
  path: '/auth/token/refresh',
  summary: S('Renovar o token do aplicativo', 'Refresh the app token', 'Renovar el token de la aplicación'),
  tags: ['auth'],
  auth: 'public',
  tenant: 'none',
  permission: null,
  audit: 'none',
  ai: 'never',
  dbScope: 'system',
  successStatus: 200,
  rateLimit: { max: 60, windowSeconds: 60, by: 'ip' },
  input: z.object({ refreshToken: z.string().min(20).max(200) }),
  output: z.object({ accessToken: z.string(), accessTokenExpiresAt: zIso(), refreshToken: z.string(), refreshTokenExpiresAt: zIso() }),
  handler: async (ctx, input) => {
    const issued = await rotateRefreshToken(ctx.tx, ctx.services, input.refreshToken, ctx.request.deviceUuid);
    return {
      accessToken: issued.token,
      accessTokenExpiresAt: iso(issued.expiresAt),
      refreshToken: issued.refreshToken as string,
      refreshTokenExpiresAt: iso(issued.refreshExpiresAt as Date),
    };
  },
});

// ── Step-up re-authentication ─────────────────────────────────────────────────────
export const stepUpOptions = defineAction({
  id: 'auth.step_up.passkey_options',
  method: 'POST',
  path: '/auth/step-up/passkey/options',
  summary: S('Opções para reconfirmar com passkey', 'Options to re-confirm with a passkey', 'Opciones para reconfirmar con passkey'),
  tags: ['auth'],
  auth: 'session',
  tenant: 'none',
  permission: 'account.security.manage',
  audit: 'none',
  ai: 'never',
  successStatus: 200,
  input: z.object({}),
  output: zPasskeyOptions,
  handler: async (ctx) => newAuthChallenge(ctx, requireActor(ctx).userId),
});

export const stepUp = defineAction({
  id: 'auth.step_up',
  method: 'POST',
  path: '/auth/step-up',
  summary: S('Reconfirmar identidade para uma ação sensível', 'Re-confirm identity for a sensitive action', 'Reconfirmar la identidad para una acción sensible'),
  tags: ['auth'],
  auth: 'session',
  tenant: 'none',
  permission: 'account.security.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  rateLimit: { max: 10, windowSeconds: 60, by: 'user' },
  input: z.object({
    method: z.enum(['totp', 'recovery_code', 'webauthn']),
    code: z.string().min(6).max(32).optional(),
    challengeId: z.string().max(64).optional(),
    response: zAuthResponse.optional(),
  }),
  output: z.object({ stepUpValidUntil: zIso() }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    let ok = false;
    if (input.method === 'webauthn') {
      ok = !!input.response && (await checkPasskey(ctx, input.challengeId ?? '', input.response as unknown as AuthenticationResponseJSON, actor.userId)) !== null;
    } else {
      ok = await checkCodeFactor(ctx, actor.userId, input.method, input.code ?? '');
    }
    if (!ok) {
      await auditDetached(ctx.services, { action: 'auth.step_up', outcome: 'failure', actorType: actor.isFounder ? 'founder' : 'user', actorUserId: actor.userId, reason: `invalid_${input.method}`, ip: ctx.request.ip, userAgent: ctx.request.userAgent, requestId: ctx.request.requestId, sessionId: actor.sessionId });
      throw new AppError('mfa_invalid_code');
    }
    const now = ctx.services.now();
    await ctx.tx.update(sessions).set({ stepUpAt: now }).where(eq(sessions.id, actor.sessionId));
    await ctx.audit({ action: 'auth.step_up', targetType: 'session', targetId: actor.sessionId, metadata: { method: input.method } });
    return { stepUpValidUntil: iso(new Date(now.getTime() + ctx.services.config.session.stepUpMinutes * 60_000)) };
  },
});

// ── Password reset (still requires the second factor) ──────────────────────────────
export const requestPasswordReset = defineAction({
  id: 'auth.password_reset.request',
  method: 'POST',
  path: '/auth/password-reset',
  summary: S('Pedir redefinição de senha', 'Request a password reset', 'Solicitar el restablecimiento de la contraseña'),
  tags: ['auth'],
  auth: 'public',
  tenant: 'none',
  permission: null,
  audit: 'none',
  ai: 'never',
  dbScope: 'system',
  successStatus: 202,
  rateLimit: { max: 5, windowSeconds: 300, by: 'ip' },
  input: z.object({ email: z.string().max(320) }),
  output: okOutput,
  handler: async (ctx, input) => {
    const { services, tx } = ctx;
    const userId = await findUserIdByEmail(tx, services.crypto, input.email);
    // Same answer whether or not the account exists (no enumeration).
    if (!userId) return OK;
    const profile = await loadUserProfile(tx, services.crypto, userId);
    if (!profile || profile.status !== 'active') return OK;
    const now = services.now();
    await tx.delete(authTokens).where(and(eq(authTokens.userId, userId), eq(authTokens.purpose, 'password_reset')));
    const { token, hash } = newOpaqueToken();
    await tx.insert(authTokens).values({
      id: newId(),
      userId,
      purpose: 'password_reset',
      tokenHash: hash,
      expiresAt: new Date(now.getTime() + services.config.passwordResetMinutes * 60_000),
      requestedIp: ctx.request.ip,
    });
    await ctx.audit({ action: 'auth.password_reset.request', targetType: 'user', targetId: userId });
    const link = `${services.config.appUrl}/redefinir-senha/${token}`;
    ctx.afterCommit(() =>
      services.mailer.send({
        kind: 'password_reset',
        to: profile.email,
        subject: t(profile.locale, 'email.password_reset.subject'),
        text: t(profile.locale, 'email.password_reset.body', { link, minutes: services.config.passwordResetMinutes }),
      }),
    );
    return OK;
  },
});

async function resetTokenRow(tx: Tx, token: string, now: Date) {
  const [row] = await tx
    .select()
    .from(authTokens)
    .where(and(eq(authTokens.tokenHash, hashToken(token)), eq(authTokens.purpose, 'password_reset'), isNull(authTokens.usedAt), gt(authTokens.expiresAt, now)))
    .for('update');
  if (!row) throw new AppError('token_invalid');
  return row;
}

export const passwordResetInfo = defineAction({
  id: 'auth.password_reset.info',
  method: 'POST',
  path: '/auth/password-reset/info',
  summary: S('Verificar link de redefinição', 'Check a reset link', 'Verificar el enlace de restablecimiento'),
  tags: ['auth'],
  auth: 'public',
  tenant: 'none',
  permission: null,
  audit: 'none',
  ai: 'never',
  dbScope: 'system',
  successStatus: 200,
  rateLimit: { max: 20, windowSeconds: 60, by: 'ip' },
  input: z.object({ token: z.string().min(20).max(200) }),
  output: z.object({ methods: z.array(z.enum(['totp', 'webauthn', 'recovery_code'])), passkeyOptions: zPasskeyOptions.nullable() }),
  handler: async (ctx, input) => {
    const row = await resetTokenRow(ctx.tx, input.token, ctx.services.now());
    const methods = await methodsOf(ctx.tx, row.userId);
    return { methods, passkeyOptions: methods.includes('webauthn') ? await newAuthChallenge(ctx, row.userId) : null };
  },
});

export const completePasswordReset = defineAction({
  id: 'auth.password_reset.complete',
  method: 'POST',
  path: '/auth/password-reset/complete',
  summary: S('Definir nova senha', 'Set a new password', 'Definir una nueva contraseña'),
  tags: ['auth'],
  auth: 'public',
  tenant: 'none',
  permission: null,
  audit: 'none',
  ai: 'never',
  dbScope: 'system',
  successStatus: 200,
  rateLimit: { max: 10, windowSeconds: 300, by: 'ip' },
  input: z.object({
    token: z.string().min(20).max(200),
    password: z.string().min(1).max(256),
    method: z.enum(['totp', 'recovery_code', 'webauthn']),
    code: z.string().max(32).optional(),
    challengeId: z.string().max(64).optional(),
    response: zAuthResponse.optional(),
  }),
  output: okOutput,
  handler: async (ctx, input) => {
    const { tx, services } = ctx;
    const now = services.now();
    const row = await resetTokenRow(tx, input.token, now);
    const profile = await loadUserProfile(tx, services.crypto, row.userId);
    if (!profile) throw new AppError('token_invalid');
    const factors = await factorSummary(tx, row.userId);
    if (!hasStrongFactor(factors) && factors.recoveryCodesRemaining === 0) {
      // Accounts that never finished 2FA setup are reset through their administrator.
      throw new AppError('mfa_setup_required');
    }
    let ok = false;
    if (input.method === 'webauthn') {
      ok = !!input.response && (await checkPasskey(ctx, input.challengeId ?? '', input.response as unknown as AuthenticationResponseJSON, row.userId)) !== null;
    } else {
      ok = await checkCodeFactor(ctx, row.userId, input.method, input.code ?? '');
    }
    if (!ok) {
      await auditDetached(services, { action: 'auth.password_reset.complete', outcome: 'failure', actorType: 'user', actorUserId: row.userId, reason: 'invalid_second_factor', ip: ctx.request.ip, userAgent: ctx.request.userAgent, requestId: ctx.request.requestId });
      throw new AppError('mfa_invalid_code');
    }
    if (!checkPasswordPolicy(input.password, { email: profile.email, name: profile.displayName })) throw new AppError('password_weak');
    // Actor context = the user proving ownership (founder protection triggers check it).
    await tx.execute(sql`select set_config('app.user_id', ${row.userId}, true)`);
    await tx.update(credentials).set({ secretHash: await hashPassword(input.password) }).where(and(eq(credentials.userId, row.userId), isNull(credentials.deletedAt)));
    await tx.update(users).set({ passwordChangedAt: now, failedSignInCount: 0, lockedUntil: null }).where(eq(users.id, row.userId));
    await tx.delete(authTokens).where(eq(authTokens.id, row.id));
    await revokeAllSessions(tx, row.userId, row.userId, 'password_reset', now);
    await ctx.audit({ action: 'auth.password_reset.complete', targetType: 'user', targetId: row.userId, metadata: { method: input.method } });
    ctx.afterCommit(() =>
      services.mailer.send({
        kind: 'security_notice',
        to: profile.email,
        subject: t(profile.locale, 'email.security.subject'),
        text: t(profile.locale, 'email.security.body', {
          change: t(profile.locale, 'email.security.change.password_changed'),
          when: now.toISOString(),
          where: ctx.request.ip ?? '—',
        }),
      }),
    );
    return OK;
  },
});

// ── Invitations (public side) ─────────────────────────────────────────────────────
function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@');
  return `${local.slice(0, 1)}${'•'.repeat(Math.max(1, Math.min(6, local.length - 1)))}@${domain}`;
}

async function invitationByToken(tx: Tx, token: string, now: Date) {
  const [inv] = await tx
    .select()
    .from(invitations)
    .where(and(eq(invitations.tokenHash, hashToken(token)), isNull(invitations.deletedAt)))
    .for('update');
  if (!inv || inv.acceptedAt || inv.revokedAt || inv.expiresAt <= now) throw new AppError('invitation_invalid');
  return inv;
}

export const getInvitation = defineAction({
  id: 'auth.invitation.get',
  method: 'POST',
  path: '/auth/invitations/info',
  summary: S('Ver um convite', 'View an invitation', 'Ver una invitación'),
  tags: ['auth'],
  auth: 'public',
  tenant: 'none',
  permission: null,
  audit: 'none',
  ai: 'never',
  dbScope: 'system',
  successStatus: 200,
  rateLimit: { max: 30, windowSeconds: 60, by: 'ip' },
  input: z.object({ token: z.string().min(20).max(200) }),
  output: z.object({
    organizationName: z.string().nullable(),
    inviterName: z.string(),
    emailMasked: z.string(),
    displayName: z.string().nullable(),
    title: z.string().nullable(),
    existingAccount: z.boolean(),
    expiresAt: zIso(),
  }),
  handler: async (ctx, input) => {
    const { tx, services } = ctx;
    const inv = await invitationByToken(tx, input.token, services.now());
    const email = await services.crypto.decrypt(inv.emailCiphertext, aadFor('invitations', 'email', inv.id));
    const [org] = inv.organizationId ? await tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, inv.organizationId)) : [];
    const [inviter] = await tx.select({ name: users.displayName }).from(users).where(eq(users.id, inv.invitedBy));
    const existing = await findUserIdByEmail(tx, services.crypto, email);
    return {
      organizationName: org?.name ?? null,
      inviterName: inviter?.name ?? '',
      emailMasked: maskEmail(email),
      displayName: inv.displayName,
      title: inv.title,
      existingAccount: existing !== null,
      expiresAt: iso(inv.expiresAt),
    };
  },
});

export const acceptInvitation = defineAction({
  id: 'auth.invitation.accept',
  method: 'POST',
  path: '/auth/invitations/accept',
  summary: S('Aceitar um convite', 'Accept an invitation', 'Aceptar una invitación'),
  tags: ['auth'],
  auth: 'public',
  tenant: 'none',
  permission: null,
  audit: 'none',
  ai: 'never',
  dbScope: 'system',
  successStatus: 200,
  rateLimit: { max: 10, windowSeconds: 60, by: 'ip' },
  input: z.object({
    token: z.string().min(20).max(200),
    displayName: z.string().trim().min(2).max(120).optional(),
    password: z.string().min(1).max(256).optional(),
    client: zClient,
  }),
  output: zSessionResult.extend({ organizationId: zId().nullable() }),
  handler: async (ctx, input) => {
    const { tx, services } = ctx;
    const now = services.now();
    const inv = await invitationByToken(tx, input.token, now);
    const email = await services.crypto.decrypt(inv.emailCiphertext, aadFor('invitations', 'email', inv.id));
    let userId = await findUserIdByEmail(tx, services.crypto, email);
    let newAccount = false;
    if (userId) {
      // Existing account: only that person, signed in, can accept.
      if (!ctx.actor || ctx.actor.userId !== userId || ctx.actor.sessionState !== 'active') {
        throw new AppError('unauthenticated', { details: { existingAccount: true } });
      }
    } else {
      const displayName = input.displayName ?? inv.displayName;
      if (!displayName || !input.password) throw new AppError('validation_failed', { details: { fields: { displayName: 'validation.required', password: 'validation.required' } } });
      if (!checkPasswordPolicy(input.password, { email, name: displayName })) throw new AppError('password_weak');
      userId = await createUser(tx, services.crypto, { email, displayName, password: input.password });
      newAccount = true;
    }
    await tx.execute(sql`select set_config('app.user_id', ${userId}, true)`);
    if (inv.organizationId) {
      const [existingMembership] = await tx
        .select()
        .from(memberships)
        .where(and(eq(memberships.organizationId, inv.organizationId), eq(memberships.userId, userId), isNull(memberships.deletedAt)));
      const membershipId = existingMembership?.id ?? newId();
      if (!existingMembership) {
        await tx.insert(memberships).values({ id: membershipId, organizationId: inv.organizationId, userId, title: inv.title, invitedBy: inv.invitedBy, joinedAt: now });
      }
      for (const clinicId of inv.clinicIds) {
        await tx
          .insert(membershipClinics)
          .values({ id: newId(), membershipId, organizationId: inv.organizationId, clinicId })
          .onConflictDoNothing();
      }
    }
    // Grants were validated against the inviter when the invitation was created, and are
    // re-validated now against the inviter's current permissions (they may have changed).
    await applyInvitationGrants(ctx, inv, userId);
    await tx.update(invitations).set({ acceptedAt: now, acceptedUserId: userId }).where(eq(invitations.id, inv.id));
    await ctx.audit({ action: 'team.invitation.accept', organizationId: inv.organizationId, targetType: 'invitation', targetId: inv.id, metadata: { newAccount } });
    const [u] = await tx.select({ name: users.displayName }).from(users).where(eq(users.id, userId));
    if (!newAccount) return { state: 'active' as const, methods: [], displayName: u?.name ?? '', organizationId: inv.organizationId };
    ensureDevice(ctx, input.client);
    const issued = await createPendingSession(tx, services, { userId, kind: input.client, state: 'pending_mfa_setup', client: client(ctx) });
    return { ...deliver(ctx, issued, { state: 'mfa_setup_required', methods: [], displayName: u?.name ?? '' }), organizationId: inv.organizationId };
  },
});

export const authActions = [
  signIn,
  verifyMfa,
  mfaPasskeyOptions,
  mfaPasskeyVerify,
  passkeySignInOptions,
  passkeySignIn,
  enrollTotpStart,
  enrollTotpConfirm,
  enrollPasskeyOptions,
  enrollPasskeyVerify,
  getSession,
  signOut,
  refreshToken,
  stepUpOptions,
  stepUp,
  requestPasswordReset,
  passwordResetInfo,
  completePasswordReset,
  getInvitation,
  acceptInvitation,
];

