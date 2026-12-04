import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { credentials, devices, mfaTotpFactors, sessions, users, webauthnCredentials } from '@af/db';
import { defineAction } from '../actions/define';
import type { ActionContext } from '../actions/types';
import { AppError } from '../errors';
import { t } from '../i18n/index';
import { checkPasswordPolicy, hashPassword, verifyPassword } from '../crypto/passwords';
import { factorSummary, loadUserProfile } from '../auth/users';
import { revokeAllSessions, revokeSessionRow } from '../auth/sessions';
import { OK, S, iso, isoOrNull, okOutput, requireActor, zId, zIso, zLocale } from './shared';
import {
  confirmTotp,
  finishPasskeyRegistration,
  regenerateRecoveryCodes,
  startPasskeyRegistration,
  startTotpSetup,
  zPasskeyOptions,
  zTotpSetup,
} from './auth';
import type { RegistrationResponseJSON } from '../auth/webauthn';

const TAGS = ['account'];

type SecurityChange =
  | 'totp_enabled'
  | 'totp_removed'
  | 'passkey_added'
  | 'passkey_removed'
  | 'recovery_regenerated'
  | 'password_changed';

/** Every change to sign-in security is notified by e-mail (account takeover detection). */
async function notifySecurityChange(ctx: ActionContext, change: SecurityChange) {
  const actor = requireActor(ctx);
  const profile = await loadUserProfile(ctx.tx, ctx.services.crypto, actor.userId);
  if (!profile) return;
  const locale = profile.locale;
  const mail = {
    kind: 'security_notice' as const,
    to: profile.email,
    subject: t(locale, 'email.security.subject'),
    text: t(locale, 'email.security.body', {
      change: t(locale, `email.security.change.${change}`),
      when: ctx.services.now().toISOString(),
      where: ctx.request.ip ?? '—',
    }),
  };
  ctx.afterCommit(() => ctx.services.mailer.send(mail));
}

/** At least one strong factor (TOTP or passkey) must remain: 2FA can never be turned off (law 7). */
async function assertKeepsAFactor(ctx: ActionContext, removing: 'totp' | 'passkey') {
  const f = await factorSummary(ctx.tx, requireActor(ctx).userId);
  const remaining = (removing === 'totp' ? 0 : f.totp ? 1 : 0) + (removing === 'passkey' ? f.passkeys - 1 : f.passkeys);
  if (remaining < 1) throw new AppError('last_factor');
}

// ── Profile ───────────────────────────────────────────────────────────────────────
const zProfile = z.object({
  id: zId(),
  email: z.string(),
  displayName: z.string(),
  locale: zLocale(),
  timeZone: z.string(),
  lastSignInAt: zIso().nullable(),
});

export const getProfile = defineAction({
  id: 'account.profile.get',
  method: 'GET',
  path: '/account/profile',
  summary: S('Meu perfil', 'My profile', 'Mi perfil'),
  tags: TAGS,
  auth: 'session',
  tenant: 'none',
  permission: 'account.profile.read',
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: zProfile,
  handler: async (ctx) => {
    const p = await loadUserProfile(ctx.tx, ctx.services.crypto, requireActor(ctx).userId);
    if (!p) throw new AppError('not_found');
    return { id: p.id, email: p.email, displayName: p.displayName, locale: p.locale, timeZone: p.timeZone, lastSignInAt: isoOrNull(p.lastSignInAt) };
  },
});

export const updateProfile = defineAction({
  id: 'account.profile.update',
  method: 'PATCH',
  path: '/account/profile',
  summary: S('Editar meu perfil', 'Edit my profile', 'Editar mi perfil'),
  tags: TAGS,
  auth: 'session',
  tenant: 'none',
  permission: 'account.profile.update',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    displayName: z.string().trim().min(2).max(120).optional(),
    locale: zLocale().optional(),
    timeZone: z.string().refine((tz) => Intl.supportedValuesOf('timeZone').includes(tz), 'invalid_time_zone').optional(),
  }),
  output: okOutput,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const [before] = await ctx.tx.select({ displayName: users.displayName, locale: users.locale, timeZone: users.timeZone }).from(users).where(eq(users.id, actor.userId));
    const patch = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
    if (Object.keys(patch).length) await ctx.tx.update(users).set(patch).where(eq(users.id, actor.userId));
    await ctx.audit({ action: 'account.profile.update', targetType: 'user', targetId: actor.userId, before, after: { ...before, ...patch } });
    return OK;
  },
});

// ── Security overview ─────────────────────────────────────────────────────────────
export const getSecurity = defineAction({
  id: 'account.security.get',
  method: 'GET',
  path: '/account/security',
  summary: S('Minha segurança', 'My security', 'Mi seguridad'),
  tags: TAGS,
  auth: 'session',
  tenant: 'none',
  permission: 'account.security.manage',
  audit: 'none',
  ai: 'never',
  input: z.object({}),
  output: z.object({
    totp: z.object({ id: zId(), label: z.string(), createdAt: zIso() }).nullable(),
    passkeys: z.array(z.object({ id: zId(), name: z.string(), createdAt: zIso(), lastUsedAt: zIso().nullable(), backedUp: z.boolean(), deviceType: z.string().nullable() })),
    recoveryCodes: z.object({ remaining: z.number().int(), generatedAt: zIso().nullable() }),
    passwordChangedAt: zIso().nullable(),
    mfaEnrolledAt: zIso().nullable(),
  }),
  handler: async (ctx) => {
    const actor = requireActor(ctx);
    const f = await factorSummary(ctx.tx, actor.userId);
    const keys = await ctx.tx
      .select()
      .from(webauthnCredentials)
      .where(and(eq(webauthnCredentials.userId, actor.userId), isNull(webauthnCredentials.deletedAt)))
      .orderBy(desc(webauthnCredentials.createdAt));
    const [u] = await ctx.tx.select({ pc: users.passwordChangedAt, mfa: users.mfaEnrolledAt }).from(users).where(eq(users.id, actor.userId));
    return {
      totp: f.totp ? { id: f.totp.id, label: f.totp.label, createdAt: iso(f.totp.createdAt) } : null,
      passkeys: keys.map((k) => ({ id: k.id, name: k.name, createdAt: iso(k.createdAt), lastUsedAt: isoOrNull(k.lastUsedAt), backedUp: k.backedUp, deviceType: k.deviceType })),
      recoveryCodes: { remaining: f.recoveryCodesRemaining, generatedAt: isoOrNull(f.recoveryCodesGeneratedAt) },
      passwordChangedAt: isoOrNull(u?.pc ?? null),
      mfaEnrolledAt: isoOrNull(u?.mfa ?? null),
    };
  },
});

const security = {
  tags: TAGS,
  auth: 'session' as const,
  tenant: 'none' as const,
  permission: 'account.security.manage',
  ai: 'never' as const,
  /** Every change to sign-in factors requires a fresh re-authentication. */
  stepUp: true,
};

export const totpSetup = defineAction({
  ...security,
  id: 'account.security.totp_setup',
  method: 'POST',
  path: '/account/security/totp',
  summary: S('Configurar novo aplicativo autenticador', 'Set up a new authenticator app', 'Configurar una nueva aplicación de autenticación'),
  audit: 'mutation',
  input: z.object({}),
  output: zTotpSetup,
  handler: async (ctx) => {
    const r = await startTotpSetup(ctx, requireActor(ctx).userId);
    await ctx.audit({ action: 'account.security.totp_setup', targetType: 'totp_factor', targetId: r.factorId });
    return r;
  },
});

export const totpConfirm = defineAction({
  ...security,
  id: 'account.security.totp_confirm',
  method: 'POST',
  path: '/account/security/totp/confirm',
  summary: S('Confirmar novo aplicativo autenticador', 'Confirm the new authenticator app', 'Confirmar la nueva aplicación de autenticación'),
  audit: 'mutation',
  successStatus: 200,
  input: z.object({ factorId: zId(), code: z.string().min(6).max(8) }),
  output: okOutput,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    await confirmTotp(ctx, actor.userId, input.factorId, input.code);
    await ctx.tx.update(users).set({ mfaEnrolledAt: ctx.services.now() }).where(and(eq(users.id, actor.userId), isNull(users.mfaEnrolledAt)));
    await ctx.audit({ action: 'account.security.totp_confirm', targetType: 'totp_factor', targetId: input.factorId });
    await notifySecurityChange(ctx, 'totp_enabled');
    return OK;
  },
});

export const totpRemove = defineAction({
  ...security,
  id: 'account.security.totp_remove',
  method: 'POST',
  path: '/account/security/totp/remove',
  summary: S('Remover o aplicativo autenticador', 'Remove the authenticator app', 'Eliminar la aplicación de autenticación'),
  audit: 'mutation',
  successStatus: 200,
  input: z.object({}),
  output: okOutput,
  handler: async (ctx) => {
    const actor = requireActor(ctx);
    await assertKeepsAFactor(ctx, 'totp');
    await ctx.tx.delete(mfaTotpFactors).where(eq(mfaTotpFactors.userId, actor.userId));
    await ctx.audit({ action: 'account.security.totp_remove', targetType: 'user', targetId: actor.userId });
    await notifySecurityChange(ctx, 'totp_removed');
    return OK;
  },
});

export const passkeyOptions = defineAction({
  ...security,
  id: 'account.security.passkey_options',
  method: 'POST',
  path: '/account/security/passkeys/options',
  summary: S('Opções para adicionar uma passkey', 'Options to add a passkey', 'Opciones para agregar una passkey'),
  audit: 'none',
  successStatus: 200,
  input: z.object({}),
  output: zPasskeyOptions,
  handler: async (ctx) => {
    const actor = requireActor(ctx);
    return startPasskeyRegistration(ctx, actor.userId, actor.sessionId);
  },
});

export const passkeyAdd = defineAction({
  ...security,
  id: 'account.security.passkey_add',
  method: 'POST',
  path: '/account/security/passkeys',
  summary: S('Adicionar uma passkey', 'Add a passkey', 'Agregar una passkey'),
  audit: 'mutation',
  input: z.object({ response: z.object({ id: z.string(), rawId: z.string(), type: z.literal('public-key'), response: z.record(z.string(), z.unknown()) }).loose(), name: z.string().trim().min(1).max(60) }),
  output: z.object({ id: zId() }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const id = await finishPasskeyRegistration(ctx, actor.userId, actor.sessionId, input.response as unknown as RegistrationResponseJSON, input.name);
    await ctx.tx.update(users).set({ mfaEnrolledAt: ctx.services.now() }).where(and(eq(users.id, actor.userId), isNull(users.mfaEnrolledAt)));
    await ctx.audit({ action: 'account.security.passkey_add', targetType: 'passkey', targetId: id, after: { name: input.name } });
    await notifySecurityChange(ctx, 'passkey_added');
    return { id };
  },
});

export const passkeyRename = defineAction({
  ...security,
  stepUp: false,
  id: 'account.security.passkey_rename',
  method: 'PATCH',
  path: '/account/security/passkeys/{passkeyId}',
  summary: S('Renomear uma passkey', 'Rename a passkey', 'Renombrar una passkey'),
  audit: 'mutation',
  input: z.object({ passkeyId: zId(), name: z.string().trim().min(1).max(60) }),
  output: okOutput,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const r = await ctx.tx
      .update(webauthnCredentials)
      .set({ name: input.name })
      .where(and(eq(webauthnCredentials.id, input.passkeyId), eq(webauthnCredentials.userId, actor.userId), isNull(webauthnCredentials.deletedAt)))
      .returning({ id: webauthnCredentials.id });
    if (!r.length) throw new AppError('not_found');
    await ctx.audit({ action: 'account.security.passkey_rename', targetType: 'passkey', targetId: input.passkeyId, after: { name: input.name } });
    return OK;
  },
});

export const passkeyRemove = defineAction({
  ...security,
  id: 'account.security.passkey_remove',
  method: 'POST',
  path: '/account/security/passkeys/{passkeyId}/remove',
  summary: S('Remover uma passkey', 'Remove a passkey', 'Eliminar una passkey'),
  audit: 'mutation',
  successStatus: 200,
  input: z.object({ passkeyId: zId() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    await assertKeepsAFactor(ctx, 'passkey');
    const r = await ctx.tx
      .update(webauthnCredentials)
      .set({ deletedAt: ctx.services.now(), deletedBy: ctx.actor?.userId ?? null, deletionReason: 'removed by the owner' })
      .where(and(eq(webauthnCredentials.id, input.passkeyId), eq(webauthnCredentials.userId, actor.userId), isNull(webauthnCredentials.deletedAt)))
      .returning({ id: webauthnCredentials.id });
    if (!r.length) throw new AppError('not_found');
    await ctx.audit({ action: 'account.security.passkey_remove', targetType: 'passkey', targetId: input.passkeyId });
    await notifySecurityChange(ctx, 'passkey_removed');
    return OK;
  },
});

export const recoveryRegenerate = defineAction({
  ...security,
  id: 'account.security.recovery_codes_regenerate',
  method: 'POST',
  path: '/account/security/recovery-codes',
  summary: S('Gerar novos códigos de recuperação', 'Generate new recovery codes', 'Generar nuevos códigos de recuperación'),
  audit: 'mutation',
  input: z.object({}),
  output: z.object({ codes: z.array(z.string()) }),
  handler: async (ctx) => {
    const actor = requireActor(ctx);
    const codes = await regenerateRecoveryCodes(ctx, actor.userId);
    await ctx.audit({ action: 'account.security.recovery_codes_regenerate', targetType: 'user', targetId: actor.userId });
    await notifySecurityChange(ctx, 'recovery_regenerated');
    return { codes };
  },
});

export const changePassword = defineAction({
  ...security,
  id: 'account.security.password_change',
  method: 'POST',
  path: '/account/security/password',
  summary: S('Trocar minha senha', 'Change my password', 'Cambiar mi contraseña'),
  audit: 'mutation',
  successStatus: 200,
  rateLimit: { max: 5, windowSeconds: 300, by: 'user' },
  input: z.object({ currentPassword: z.string().min(1).max(256), newPassword: z.string().min(1).max(256), signOutOtherSessions: z.boolean().default(true) }),
  output: z.object({ signedOutSessions: z.number().int() }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const [cred] = await ctx.tx.select().from(credentials).where(and(eq(credentials.userId, actor.userId), isNull(credentials.deletedAt))).for('update');
    if (!cred || !(await verifyPassword(cred.secretHash, input.currentPassword))) throw new AppError('invalid_credentials');
    const profile = await loadUserProfile(ctx.tx, ctx.services.crypto, actor.userId);
    if (!checkPasswordPolicy(input.newPassword, { email: profile?.email, name: profile?.displayName })) throw new AppError('password_weak');
    const now = ctx.services.now();
    // The previous hash is a security secret: overwritten in place, never kept.
    await ctx.tx.update(credentials).set({ secretHash: await hashPassword(input.newPassword) }).where(eq(credentials.id, cred.id));
    await ctx.tx.update(users).set({ passwordChangedAt: now }).where(eq(users.id, actor.userId));
    const n = input.signOutOtherSessions ? await revokeAllSessions(ctx.tx, actor.userId, actor.userId, 'password_changed', now, actor.sessionId) : 0;
    await ctx.audit({ action: 'account.security.password_change', targetType: 'user', targetId: actor.userId, metadata: { signedOutSessions: n } });
    await notifySecurityChange(ctx, 'password_changed');
    return { signedOutSessions: n };
  },
});

// ── Sessions and devices ──────────────────────────────────────────────────────────
const zSessionView = z.object({
  id: zId(),
  kind: z.enum(['web', 'mobile']),
  current: z.boolean(),
  deviceId: zId().nullable(),
  deviceName: z.string().nullable(),
  platform: z.string().nullable(),
  ip: z.string().nullable(),
  createdAt: zIso(),
  lastSeenAt: zIso(),
  mfaMethod: z.string().nullable(),
});

export const listSessions = defineAction({
  id: 'account.session.list',
  method: 'GET',
  path: '/account/sessions',
  summary: S('Minhas sessões e dispositivos', 'My sessions and devices', 'Mis sesiones y dispositivos'),
  tags: TAGS,
  auth: 'session',
  tenant: 'none',
  permission: 'account.session.manage',
  audit: 'none',
  ai: 'never',
  input: z.object({}),
  output: z.object({
    sessions: z.array(zSessionView),
    devices: z.array(z.object({ id: zId(), name: z.string().nullable(), platform: z.string(), firstSeenAt: zIso(), lastSeenAt: zIso(), activeSessions: z.number().int(), current: z.boolean() })),
  }),
  handler: async (ctx) => {
    const actor = requireActor(ctx);
    const rows = await ctx.tx
      .select({ s: sessions, deviceName: devices.name, platform: devices.platform })
      .from(sessions)
      .leftJoin(devices, eq(devices.id, sessions.deviceId))
      .where(and(eq(sessions.userId, actor.userId), eq(sessions.state, 'active'), sql`${sessions.absoluteExpiresAt} > now()`))
      .orderBy(desc(sessions.lastSeenAt))
      .limit(200);
    const devs = await ctx.tx
      .select()
      .from(devices)
      .where(and(eq(devices.userId, actor.userId), isNull(devices.deletedAt)))
      .orderBy(desc(devices.lastSeenAt))
      .limit(200);
    return {
      sessions: rows.map(({ s, deviceName, platform }) => ({
        id: s.id,
        kind: s.kind,
        current: s.id === actor.sessionId,
        deviceId: s.deviceId,
        deviceName,
        platform,
        ip: s.ip,
        createdAt: iso(s.createdAt),
        lastSeenAt: iso(s.lastSeenAt),
        mfaMethod: s.mfaMethod,
      })),
      devices: devs.map((d) => ({
        id: d.id,
        name: d.name,
        platform: d.platform,
        firstSeenAt: iso(d.firstSeenAt),
        lastSeenAt: iso(d.lastSeenAt),
        activeSessions: rows.filter((r) => r.s.deviceId === d.id).length,
        current: rows.some((r) => r.s.deviceId === d.id && r.s.id === actor.sessionId),
      })),
    };
  },
});

export const revokeSession = defineAction({
  id: 'account.session.revoke',
  method: 'POST',
  path: '/account/sessions/{sessionId}/revoke',
  summary: S('Encerrar uma sessão', 'End a session', 'Cerrar una sesión'),
  tags: TAGS,
  auth: 'session',
  tenant: 'none',
  permission: 'account.session.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ sessionId: zId() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const [s] = await ctx.tx.select({ id: sessions.id }).from(sessions).where(and(eq(sessions.id, input.sessionId), eq(sessions.userId, actor.userId)));
    if (!s) throw new AppError('not_found');
    await revokeSessionRow(ctx.tx, s.id, actor.userId, 'revoked_by_owner', ctx.services.now());
    if (s.id === actor.sessionId) ctx.effects.session = 'clear';
    await ctx.audit({ action: 'account.session.revoke', targetType: 'session', targetId: s.id });
    return OK;
  },
});

export const revokeOtherSessions = defineAction({
  id: 'account.session.revoke_others',
  method: 'POST',
  path: '/account/sessions/revoke-others',
  summary: S('Encerrar todas as outras sessões', 'End all other sessions', 'Cerrar todas las demás sesiones'),
  tags: TAGS,
  auth: 'session',
  tenant: 'none',
  permission: 'account.session.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({}),
  output: z.object({ revoked: z.number().int() }),
  handler: async (ctx) => {
    const actor = requireActor(ctx);
    const revoked = await revokeAllSessions(ctx.tx, actor.userId, actor.userId, 'revoked_by_owner', ctx.services.now(), actor.sessionId);
    await ctx.audit({ action: 'account.session.revoke_others', targetType: 'user', targetId: actor.userId, metadata: { revoked } });
    return { revoked };
  },
});

export const forgetDevice = defineAction({
  id: 'account.device.forget',
  method: 'POST',
  path: '/account/devices/{deviceId}/forget',
  summary: S('Esquecer um dispositivo e encerrar suas sessões', 'Forget a device and end its sessions', 'Olvidar un dispositivo y cerrar sus sesiones'),
  tags: TAGS,
  auth: 'session',
  tenant: 'none',
  permission: 'account.session.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ deviceId: zId() }),
  output: z.object({ revoked: z.number().int() }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const [d] = await ctx.tx.select().from(devices).where(and(eq(devices.id, input.deviceId), eq(devices.userId, actor.userId), isNull(devices.deletedAt)));
    if (!d) throw new AppError('not_found');
    const live = await ctx.tx
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(eq(sessions.deviceId, d.id), inArray(sessions.state, ['active', 'pending_mfa', 'pending_mfa_setup'])));
    const now = ctx.services.now();
    for (const s of live) await revokeSessionRow(ctx.tx, s.id, actor.userId, 'device_forgotten', now);
    await ctx.tx.update(devices).set({ deletedAt: now, deletedBy: ctx.actor?.userId ?? null, deletionReason: 'forgotten by the owner' }).where(eq(devices.id, d.id));
    if (live.some((s) => s.id === actor.sessionId)) ctx.effects.session = 'clear';
    await ctx.audit({ action: 'account.device.forget', targetType: 'device', targetId: d.id, metadata: { revoked: live.length } });
    return { revoked: live.length };
  },
});

export const accountActions = [
  getProfile,
  updateProfile,
  getSecurity,
  totpSetup,
  totpConfirm,
  totpRemove,
  passkeyOptions,
  passkeyAdd,
  passkeyRename,
  passkeyRemove,
  recoveryRegenerate,
  changePassword,
  listSessions,
  revokeSession,
  revokeOtherSessions,
  forgetDevice,
];
