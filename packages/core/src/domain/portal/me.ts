import { and, desc, eq, gt, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { clinics, newId, organizations, patients, portalAccounts, portalContacts, portalLinks, portalPasskeys, portalSessions } from '@af/db';
import { defineAction } from '../../actions/define';
import { enterPatientTenant } from '../../actions/executor';
import type { ActionContext } from '../../actions/types';
import { passkeyRegistrationOptions, verifyPasskeyRegistration, type RegistrationResponseJSON } from '../../auth/webauthn';
import { AppError } from '../../errors';
import { openText } from '../clinical/crypto';
import { OK, S, iso, isoOrNull, okOutput, zId, zIso, zLocale } from '../shared';
import { PORTAL_PERMS } from './permissions';
import { deviceLabel } from './policy';
import { requirePatient, revokePortalSessions, rotateIfDue } from './sessions';
import { zAuthResponse } from './signin';

/**
 * The signed-in patient: their account, the clinics they can see (one patient record per
 * organization), devices (sessions) and passkeys, and signing out of one or every device.
 */
const TAGS = ['portal', 'account'];
const base = { tags: TAGS, auth: 'patient', tenant: 'none', permission: PORTAL_PERMS.SELF, ai: 'never' } as const;

const firstName = (full: string) => full.trim().split(/\s+/)[0] ?? '';

const zClinicLink = z.object({
  patientId: zId(),
  organizationId: zId(),
  organizationName: z.string(),
  clinic: z.object({ id: zId(), name: z.string(), timeZone: z.string() }),
  firstName: z.string(),
  since: zIso().nullable(),
});

/**
 * The clinics (patient records) of the signed-in account, names decrypted per organization.
 * Each link is read inside its own organization's tenant (links are tenant rows under RLS).
 */
export async function patientClinics(ctx: ActionContext) {
  const principal = requirePatient(ctx);
  const out: z.input<typeof zClinicLink>[] = [];
  for (const p of principal.patients) {
    await enterPatientTenant(ctx, p.patientId);
    const [row] = await ctx.tx
      .select({ link: portalLinks, name: patients.fullNameCiphertext, clinicName: clinics.name, tz: clinics.timeZone, orgName: organizations.name })
      .from(portalLinks)
      .innerJoin(patients, eq(patients.id, portalLinks.patientId))
      .innerJoin(clinics, eq(clinics.id, portalLinks.clinicId))
      .innerJoin(organizations, eq(organizations.id, portalLinks.organizationId))
      .where(and(eq(portalLinks.patientId, p.patientId), eq(portalLinks.accountId, principal.accountId), eq(portalLinks.status, 'active'), isNull(portalLinks.deletedAt), isNull(patients.deletedAt)));
    if (!row) continue;
    const full = await openText(ctx.services.crypto, 'patients', 'full_name', p.patientId, row.name);
    out.push({
      patientId: p.patientId,
      organizationId: row.link.organizationId,
      organizationName: row.orgName,
      clinic: { id: row.link.clinicId, name: row.clinicName, timeZone: row.tz },
      firstName: firstName(full),
      since: isoOrNull(row.link.acceptedAt),
    });
  }
  return out;
}

export const getPortalSession = defineAction({
  ...base,
  id: 'portal.session.get',
  method: 'GET',
  path: '/portal/session',
  summary: S('Minha sessão no portal', 'My portal session', 'Mi sesión en el portal'),
  audit: 'none',
  input: z.object({
    /**
     * Replace the token when it is due. Only the browser asks for it: it is the one that stores
     * the new cookie (a server-side render reading the session cannot hand a cookie back).
     */
    rotate: z.enum(['true', 'false']).default('false'),
  }),
  output: z.object({
    accountId: zId(),
    locale: zLocale(),
    contacts: z.array(z.object({ id: zId(), kind: z.enum(['phone', 'email']), hint: z.string() })),
    passkeys: z.number().int(),
    clinics: z.array(zClinicLink),
    rotated: z.boolean(),
  }),
  handler: async (ctx, input) => {
    const principal = requirePatient(ctx);
    // Rotation: the cookie gets a new token when the current one is old enough.
    const rotated = input.rotate === 'true' && (await rotateIfDue(ctx, principal.sessionId));
    const [account] = await ctx.tx.select().from(portalAccounts).where(eq(portalAccounts.id, principal.accountId));
    if (!account) throw new AppError('unauthenticated');
    const contacts = await ctx.tx.select().from(portalContacts).where(and(eq(portalContacts.accountId, account.id), isNull(portalContacts.deletedAt))).orderBy(portalContacts.createdAt);
    const keys = await ctx.tx.select({ id: portalPasskeys.id }).from(portalPasskeys).where(and(eq(portalPasskeys.accountId, account.id), isNull(portalPasskeys.deletedAt)));
    return {
      accountId: account.id,
      locale: account.locale,
      contacts: contacts.map((c) => ({ id: c.id, kind: c.kind, hint: c.hint })),
      passkeys: keys.length,
      clinics: await patientClinics(ctx),
      rotated,
    };
  },
});

export const updateProfile = defineAction({
  ...base,
  id: 'portal.profile.update',
  method: 'PATCH',
  path: '/portal/profile',
  summary: S('Alterar minhas preferências do portal', 'Change my portal preferences', 'Cambiar mis preferencias del portal'),
  audit: 'mutation',
  input: z.object({ locale: zLocale() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const principal = requirePatient(ctx);
    const [before] = await ctx.tx.select({ locale: portalAccounts.locale }).from(portalAccounts).where(eq(portalAccounts.id, principal.accountId));
    await ctx.tx.update(portalAccounts).set({ locale: input.locale }).where(eq(portalAccounts.id, principal.accountId));
    await ctx.audit({ action: 'portal.profile.update', targetType: 'portal_account', targetId: principal.accountId, before: { locale: before?.locale }, after: { locale: input.locale } });
    return OK;
  },
});

// ── Devices (sessions) ───────────────────────────────────────────────────────────────
const zDevice = z.object({ id: zId(), label: z.string(), method: z.enum(['code_whatsapp', 'code_email', 'passkey']), current: z.boolean(), createdAt: zIso(), lastSeenAt: zIso() });

export const listDevices = defineAction({
  ...base,
  id: 'portal.devices.list',
  method: 'GET',
  path: '/portal/devices',
  summary: S('Aparelhos conectados', 'Signed-in devices', 'Dispositivos conectados'),
  audit: 'none',
  input: z.object({}),
  output: z.object({ items: z.array(zDevice) }),
  handler: async (ctx) => {
    const principal = requirePatient(ctx);
    const now = ctx.services.now();
    const rows = await ctx.tx
      .select()
      .from(portalSessions)
      .where(and(eq(portalSessions.accountId, principal.accountId), isNull(portalSessions.revokedAt), gt(portalSessions.idleExpiresAt, now), gt(portalSessions.absoluteExpiresAt, now)))
      .orderBy(desc(portalSessions.lastSeenAt))
      .limit(100);
    return {
      items: rows.map((s) => ({ id: s.id, label: deviceLabel(s.userAgent), method: s.method, current: s.id === principal.sessionId, createdAt: iso(s.createdAt), lastSeenAt: iso(s.lastSeenAt) })),
    };
  },
});

export const revokeDevice = defineAction({
  ...base,
  id: 'portal.devices.revoke',
  method: 'POST',
  path: '/portal/devices/{sessionId}/revoke',
  summary: S('Desconectar um aparelho', 'Sign out a device', 'Desconectar un dispositivo'),
  audit: 'mutation',
  successStatus: 200,
  input: z.object({ sessionId: zId() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const principal = requirePatient(ctx);
    const n = await revokePortalSessions(ctx.tx, ctx.services.now(), { accountId: principal.accountId, sessionId: input.sessionId }, 'removed_device');
    if (n === 0) throw new AppError('not_found', { details: { resource: 'session' } });
    if (input.sessionId === principal.sessionId) ctx.effects.portalSession = 'clear';
    await ctx.audit({ action: 'portal.devices.revoke', targetType: 'portal_session', targetId: input.sessionId });
    return OK;
  },
});

export const signOut = defineAction({
  ...base,
  id: 'portal.sign_out',
  method: 'POST',
  path: '/portal/auth/sign-out',
  summary: S('Sair deste aparelho', 'Sign out of this device', 'Salir de este dispositivo'),
  audit: 'mutation',
  successStatus: 200,
  input: z.object({}),
  output: okOutput,
  handler: async (ctx) => {
    const principal = requirePatient(ctx);
    await revokePortalSessions(ctx.tx, ctx.services.now(), { accountId: principal.accountId, sessionId: principal.sessionId }, 'sign_out');
    ctx.effects.portalSession = 'clear';
    await ctx.audit({ action: 'portal.sign_out', targetType: 'portal_session', targetId: principal.sessionId });
    return OK;
  },
});

export const signOutEverywhere = defineAction({
  ...base,
  id: 'portal.sign_out_everywhere',
  method: 'POST',
  path: '/portal/auth/sign-out-everywhere',
  summary: S('Sair de todos os aparelhos', 'Sign out of every device', 'Salir de todos los dispositivos'),
  audit: 'mutation',
  successStatus: 200,
  input: z.object({}),
  output: z.object({ ok: z.literal(true), revoked: z.number().int() }),
  handler: async (ctx) => {
    const principal = requirePatient(ctx);
    const revoked = await revokePortalSessions(ctx.tx, ctx.services.now(), { accountId: principal.accountId }, 'sign_out_everywhere');
    ctx.effects.portalSession = 'clear';
    await ctx.audit({ action: 'portal.sign_out_everywhere', targetType: 'portal_account', targetId: principal.accountId, metadata: { revoked } });
    return { ok: true as const, revoked };
  },
});

// ── Passkeys (registered while signed in) ──────────────────────────────────────────
const regKey = (sessionId: string) => `portal:passkey:reg:${sessionId}`;
const zPasskey = z.object({ id: zId(), name: z.string(), createdAt: zIso(), lastUsedAt: zIso().nullable(), backedUp: z.boolean() });

async function storedPasskeys(ctx: ActionContext, accountId: string) {
  return ctx.tx.select().from(portalPasskeys).where(and(eq(portalPasskeys.accountId, accountId), isNull(portalPasskeys.deletedAt))).orderBy(portalPasskeys.createdAt);
}

export const listPasskeys = defineAction({
  ...base,
  id: 'portal.passkeys.list',
  method: 'GET',
  path: '/portal/passkeys',
  summary: S('Minhas passkeys', 'My passkeys', 'Mis passkeys'),
  audit: 'none',
  input: z.object({}),
  output: z.object({ items: z.array(zPasskey) }),
  handler: async (ctx) => {
    const rows = await storedPasskeys(ctx, requirePatient(ctx).accountId);
    return { items: rows.map((r) => ({ id: r.id, name: r.name, createdAt: iso(r.createdAt), lastUsedAt: isoOrNull(r.lastUsedAt), backedUp: r.backedUp })) };
  },
});

export const passkeyRegistrationStart = defineAction({
  ...base,
  id: 'portal.passkeys.options',
  method: 'POST',
  path: '/portal/passkeys/options',
  summary: S('Opções para criar uma passkey', 'Options to create a passkey', 'Opciones para crear una passkey'),
  audit: 'none',
  successStatus: 200,
  input: z.object({}),
  output: z.object({ options: z.record(z.string(), z.unknown()) }),
  handler: async (ctx) => {
    const principal = requirePatient(ctx);
    const existing = await storedPasskeys(ctx, principal.accountId);
    const [contact] = await ctx.tx.select().from(portalContacts).where(and(eq(portalContacts.accountId, principal.accountId), isNull(portalContacts.deletedAt))).orderBy(portalContacts.createdAt).limit(1);
    const value = contact ? await openText(ctx.services.crypto, 'portal_contacts', 'value', contact.id, contact.valueCiphertext) : principal.accountId;
    const clinicsOf = await patientClinics(ctx);
    const options = await passkeyRegistrationOptions(
      ctx.services.config,
      { id: principal.accountId, email: value, displayName: clinicsOf[0]?.firstName || value },
      existing.map((r) => ({ credentialId: r.credentialId, publicKey: r.publicKey, signCount: r.signCount, transports: r.transports })),
    );
    await ctx.services.challenges.put(regKey(principal.sessionId), options.challenge, 300);
    return { options: options as unknown as Record<string, unknown> };
  },
});

export const passkeyRegister = defineAction({
  ...base,
  id: 'portal.passkeys.register',
  method: 'POST',
  path: '/portal/passkeys',
  summary: S('Criar uma passkey neste aparelho', 'Create a passkey on this device', 'Crear una passkey en este dispositivo'),
  audit: 'mutation',
  input: z.object({ response: zAuthResponse, name: z.string().trim().min(1).max(60).default('Passkey') }),
  output: zPasskey,
  handler: async (ctx, input) => {
    const principal = requirePatient(ctx);
    const challenge = await ctx.services.challenges.take(regKey(principal.sessionId));
    if (!challenge) throw new AppError('otp_invalid', { details: { reason: 'expired' } });
    const verified = await verifyPasskeyRegistration(ctx.services.config, input.response as unknown as RegistrationResponseJSON, challenge).catch(() => null);
    if (!verified) throw new AppError('invalid_credentials');
    const id = newId();
    const [row] = await ctx.tx
      .insert(portalPasskeys)
      .values({ id, accountId: principal.accountId, credentialId: verified.credentialId, publicKey: verified.publicKey, signCount: verified.signCount, transports: verified.transports, name: input.name, aaguid: verified.aaguid, backedUp: verified.backedUp })
      .returning();
    await ctx.audit({ action: 'portal.passkeys.register', targetType: 'portal_passkey', targetId: id, after: { name: input.name } });
    return { id, name: row!.name, createdAt: iso(row!.createdAt), lastUsedAt: null, backedUp: row!.backedUp };
  },
});

export const passkeyRemove = defineAction({
  ...base,
  id: 'portal.passkeys.remove',
  method: 'POST',
  path: '/portal/passkeys/{passkeyId}/remove',
  summary: S('Remover uma passkey', 'Remove a passkey', 'Eliminar una passkey'),
  audit: 'mutation',
  successStatus: 200,
  input: z.object({ passkeyId: zId() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const principal = requirePatient(ctx);
    const rows = await ctx.tx
      .update(portalPasskeys)
      .set({ deletedAt: ctx.services.now(), deletionReason: 'removed_by_patient' })
      .where(and(inArray(portalPasskeys.id, [input.passkeyId]), eq(portalPasskeys.accountId, principal.accountId), isNull(portalPasskeys.deletedAt)))
      .returning({ id: portalPasskeys.id, name: portalPasskeys.name });
    if (rows.length === 0) throw new AppError('not_found', { details: { resource: 'passkey' } });
    await ctx.audit({ action: 'portal.passkeys.remove', targetType: 'portal_passkey', targetId: input.passkeyId, before: { name: rows[0]!.name } });
    return OK;
  },
});

export const meActions = [getPortalSession, updateProfile, listDevices, revokeDevice, signOut, signOutEverywhere, listPasskeys, passkeyRegistrationStart, passkeyRegister, passkeyRemove];
