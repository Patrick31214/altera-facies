import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { newId, patientContacts, patients, portalAccounts, portalCodes, portalContacts, portalLinks, portalPasskeys, withContext } from '@af/db';
import { defineAction } from '../../actions/define';
import { auditDetached } from '../../actions/executor';
import type { ActionContext } from '../../actions/types';
import { hashToken } from '../../auth/tokens';
import { passkeyAuthenticationOptions, verifyPasskeyAuthentication, type AuthenticationResponseJSON } from '../../auth/webauthn';
import { randomToken } from '../../crypto/primitives';
import { AppError } from '../../errors';
import { isLocale, type Locale } from '../../i18n/index';
import { openText, sealText } from '../clinical/crypto';
import { S, iso, zId, zIso } from '../shared';
import { PORTAL_POLICY, codeMatches, contactHint } from './policy';
import { activeLinks, issuePortalSession } from './sessions';
import {
  contactBidx,
  deliverCode,
  enforceCodeRequestLimits,
  enforceFailureLimits,
  ipHashOf,
  issueCode,
  logEvent,
  logEventDetached,
  normalizedContact,
  whatsappAvailable,
  type ContactKind,
} from './store';

/**
 * Patient sign-in (law 7: simple and secure). A one-time code goes to a contact the patient
 * verified — by WhatsApp (phone) or e-mail — or the patient uses a passkey. The answer to a code
 * request is the same whether or not the contact has an account (no enumeration); limits apply
 * per contact and per IP; wrong codes burn the challenge and lock the account for a while.
 * Accepting a clinic's invitation is the same flow, with the code sent to the invited contact.
 */
const TAGS = ['portal', 'auth'];
const base = { tags: TAGS, auth: 'public', tenant: 'none', permission: null, ai: 'never', dbScope: 'system', successStatus: 200 } as const;

const zKind = z.enum(['phone', 'email']);
const zChallenge = z.object({
  challengeId: zId(),
  channel: z.enum(['whatsapp', 'email']),
  hint: z.string(),
  expiresAt: zIso(),
  resendAfterSeconds: z.number().int(),
});
const zSignedIn = z.object({ accountId: zId(), clinics: z.number().int() });

const challengeOut = (c: { challengeId: string; expiresAt: Date }, channel: 'whatsapp' | 'email', hint: string) => ({
  challengeId: c.challengeId,
  channel,
  hint,
  expiresAt: iso(c.expiresAt),
  resendAfterSeconds: Math.round(PORTAL_POLICY.code.resendCooldownMs / 1000),
});

/** The organization billed for a WhatsApp code: the account's first active clinic. */
async function billedOrg(ctx: ActionContext, accountId: string): Promise<string | null> {
  const links = await activeLinks(ctx.tx, accountId);
  return links[0]?.orgId ?? null;
}

export const signInOptions = defineAction({
  ...base,
  id: 'portal.sign_in.options',
  method: 'GET',
  path: '/portal/auth/options',
  summary: S('Formas de entrar no portal', 'Ways to sign in to the portal', 'Formas de entrar al portal'),
  audit: 'none',
  input: z.object({}),
  output: z.object({ whatsapp: z.boolean(), email: z.boolean(), passkey: z.boolean() }),
  handler: async (ctx) => ({ whatsapp: await whatsappAvailable(ctx.services), email: true, passkey: true }),
});

export const requestSignInCode = defineAction({
  ...base,
  id: 'portal.sign_in.request_code',
  method: 'POST',
  path: '/portal/auth/code',
  summary: S('Receber um código para entrar', 'Get a code to sign in', 'Recibir un código para entrar'),
  audit: 'none',
  rateLimit: { max: 20, windowSeconds: 60, by: 'ip' },
  input: z.object({
    kind: zKind,
    value: z.string().trim().min(3).max(320),
    /** The phone number's country (ISO 3166-1 alpha-2) when it is typed without +country code. */
    country: z.string().regex(/^[A-Z]{2}$/).default('BR'),
  }),
  output: zChallenge,
  handler: async (ctx, input) => {
    const { services } = ctx;
    const kind: ContactKind = input.kind;
    const normalized = normalizedContact(kind, input.value, input.country);
    const bidx = contactBidx(services, kind, normalized);
    const channel = kind === 'phone' ? ('whatsapp' as const) : ('email' as const);
    if (channel === 'whatsapp' && !(await whatsappAvailable(services))) throw new AppError('channel_not_connected', { details: { reason: 'whatsapp_unavailable' } });
    const ip = await enforceCodeRequestLimits(ctx, bidx);
    const [found] = await ctx.tx
      .select({ account: portalAccounts })
      .from(portalContacts)
      .innerJoin(portalAccounts, eq(portalAccounts.id, portalContacts.accountId))
      .where(and(eq(portalContacts.kind, kind), eq(portalContacts.valueBidx, bidx), isNull(portalContacts.deletedAt), isNull(portalAccounts.deletedAt)));
    const account = found?.account.status === 'active' ? found.account : null;
    if (account?.lockedUntil && account.lockedUntil > services.now()) {
      throw new AppError('account_locked', { details: { until: iso(account.lockedUntil) } });
    }
    const issued = await issueCode(ctx, { purpose: 'sign_in', accountId: account?.id ?? null, linkId: null, channel, contactBidx: bidx });
    await logEvent(ctx.tx, services, { kind: 'code_requested', contactBidx: bidx, ipHash: ip, accountId: account?.id ?? null });
    // Only a real account gets a message; the answer is the same either way.
    if (account) {
      await deliverCode(ctx, { channel, to: normalized, code: issued.code, locale: account.locale, orgId: await billedOrg(ctx, account.id), challengeId: issued.challengeId });
    }
    return challengeOut(issued, channel, contactHint(kind, normalized));
  },
});

// ── Verification (sign-in and invitation acceptance) ───────────────────────────────
async function registerFailure(ctx: ActionContext, challenge: typeof portalCodes.$inferSelect, ipHash: Buffer | null): Promise<never> {
  const { services } = ctx;
  const now = services.now();
  const outcome = await withContext(services.db, { scope: 'system' }, async (tx) => {
    const [c] = await tx.update(portalCodes).set({ attempts: sql`${portalCodes.attempts} + 1` }).where(eq(portalCodes.id, challenge.id)).returning({ attempts: portalCodes.attempts });
    const attempts = c?.attempts ?? PORTAL_POLICY.code.maxAttempts;
    const burned = attempts >= PORTAL_POLICY.code.maxAttempts;
    if (burned) await tx.delete(portalCodes).where(eq(portalCodes.id, challenge.id));
    let locked: Date | null = null;
    if (challenge.accountId) {
      const [a] = await tx
        .update(portalAccounts)
        .set({ failedCodeCount: sql`${portalAccounts.failedCodeCount} + 1` })
        .where(eq(portalAccounts.id, challenge.accountId))
        .returning({ failed: portalAccounts.failedCodeCount });
      if (a && a.failed >= PORTAL_POLICY.lockout.maxFailures) {
        locked = new Date(now.getTime() + PORTAL_POLICY.lockout.lockMs);
        await tx.update(portalAccounts).set({ failedCodeCount: 0, lockedUntil: locked }).where(eq(portalAccounts.id, challenge.accountId));
        await tx.delete(portalCodes).where(eq(portalCodes.accountId, challenge.accountId));
      }
    }
    return { attempts, burned, locked };
  });
  await logEventDetached(services, { kind: 'code_failed', contactBidx: challenge.contactBidx, ipHash, accountId: challenge.accountId });
  if (outcome.locked) await logEventDetached(services, { kind: 'locked', contactBidx: challenge.contactBidx, ipHash, accountId: challenge.accountId });
  await auditDetached(services, {
    action: challenge.purpose === 'invite' ? 'portal.invitation.accept' : 'portal.sign_in',
    outcome: 'failure',
    actorType: 'system',
    actorUserId: null,
    targetType: challenge.accountId ? 'portal_account' : 'portal_link',
    targetId: challenge.accountId ?? challenge.linkId,
    reason: outcome.locked ? 'locked' : outcome.burned ? 'code_burned' : 'wrong_code',
    ip: ctx.request.ip,
    userAgent: ctx.request.userAgent,
    requestId: ctx.request.requestId,
  });
  if (outcome.locked) throw new AppError('account_locked', { details: { until: iso(outcome.locked) } });
  throw new AppError('otp_invalid', { details: { reason: outcome.burned ? 'burned' : 'wrong', attemptsLeft: Math.max(0, PORTAL_POLICY.code.maxAttempts - outcome.attempts) } });
}

/** Finds or creates the account that owns this verified contact (one account per person). */
async function accountForContact(ctx: ActionContext, kind: ContactKind, normalized: string, bidx: Buffer, locale: Locale) {
  const now = ctx.services.now();
  const [existing] = await ctx.tx
    .select({ account: portalAccounts, contactId: portalContacts.id })
    .from(portalContacts)
    .innerJoin(portalAccounts, eq(portalAccounts.id, portalContacts.accountId))
    .where(and(eq(portalContacts.kind, kind), eq(portalContacts.valueBidx, bidx), isNull(portalContacts.deletedAt)));
  if (existing) {
    if (existing.account.status !== 'active' || existing.account.deletedAt) throw new AppError('account_disabled');
    await ctx.tx.update(portalContacts).set({ lastUsedAt: now }).where(eq(portalContacts.id, existing.contactId));
    return { id: existing.account.id, created: false };
  }
  const id = newId();
  await ctx.tx.insert(portalAccounts).values({ id, locale });
  const contactId = newId();
  await ctx.tx.insert(portalContacts).values({
    id: contactId,
    accountId: id,
    kind,
    valueCiphertext: sealText(ctx.services.crypto, 'portal_contacts', 'value', contactId, normalized),
    valueBidx: bidx,
    hint: contactHint(kind, normalized),
    verifiedAt: now,
    lastUsedAt: now,
  });
  return { id, created: true };
}

export const verifyCode = defineAction({
  ...base,
  id: 'portal.sign_in.verify_code',
  method: 'POST',
  path: '/portal/auth/code/verify',
  summary: S('Entrar com o código recebido', 'Sign in with the code received', 'Entrar con el código recibido'),
  audit: 'none',
  rateLimit: { max: 30, windowSeconds: 60, by: 'ip' },
  input: z.object({ challengeId: zId(), code: z.string().trim().min(4).max(20) }),
  output: zSignedIn,
  handler: async (ctx, input) => {
    const { services } = ctx;
    const now = services.now();
    const ip = await enforceFailureLimits(ctx);
    const [challenge] = await ctx.tx.select().from(portalCodes).where(eq(portalCodes.id, input.challengeId));
    if (!challenge) throw new AppError('otp_invalid', { details: { reason: 'expired' } });
    if (challenge.expiresAt <= now) {
      await withContext(services.db, { scope: 'system' }, (tx) => tx.delete(portalCodes).where(eq(portalCodes.id, challenge.id)));
      throw new AppError('otp_invalid', { details: { reason: 'expired' } });
    }
    if (challenge.accountId) {
      const [a] = await ctx.tx.select().from(portalAccounts).where(eq(portalAccounts.id, challenge.accountId));
      if (a?.lockedUntil && a.lockedUntil > now) throw new AppError('account_locked', { details: { until: iso(a.lockedUntil) } });
    }
    const real = challenge.purpose === 'invite' || !!challenge.accountId;
    if (!real || !codeMatches(services.config.secretKey, challenge.id, input.code, challenge.codeHash)) return registerFailure(ctx, challenge, ip);
    // Single use: whoever deletes the row first wins.
    const taken = await ctx.tx.delete(portalCodes).where(eq(portalCodes.id, challenge.id)).returning({ id: portalCodes.id });
    if (taken.length === 0) throw new AppError('otp_invalid', { details: { reason: 'expired' } });
    const method = challenge.channel === 'whatsapp' ? ('code_whatsapp' as const) : ('code_email' as const);

    if (challenge.purpose === 'sign_in') {
      const accountId = challenge.accountId!;
      const [a] = await ctx.tx.select().from(portalAccounts).where(eq(portalAccounts.id, accountId));
      if (!a || a.status !== 'active' || a.deletedAt) throw new AppError('account_disabled');
      await ctx.tx
        .update(portalContacts)
        .set({ lastUsedAt: now })
        .where(and(eq(portalContacts.accountId, accountId), eq(portalContacts.valueBidx, challenge.contactBidx), isNull(portalContacts.deletedAt)));
      await logEvent(ctx.tx, services, { kind: 'code_verified', contactBidx: challenge.contactBidx, ipHash: ip, accountId });
      await issuePortalSession(ctx, accountId, method);
      await ctx.audit({ action: 'portal.sign_in', targetType: 'portal_account', targetId: accountId, metadata: { method } });
      const links = await activeLinks(ctx.tx, accountId);
      return { accountId, clinics: links.length };
    }

    // Invitation: the invited contact is now verified; the link joins the person's account.
    const [link] = await ctx.tx.select().from(portalLinks).where(eq(portalLinks.id, challenge.linkId!)).for('update');
    if (!link || link.status !== 'invited' || link.deletedAt || !link.inviteExpiresAt || link.inviteExpiresAt <= now) throw new AppError('invitation_invalid');
    const [contact] = await ctx.tx.select().from(patientContacts).where(and(eq(patientContacts.id, link.contactId), isNull(patientContacts.deletedAt)));
    if (!contact || !contact.valueBidx.equals(challenge.contactBidx)) throw new AppError('invitation_invalid');
    const normalized = await openText(services.crypto, 'patient_contacts', 'value', contact.id, contact.valueCiphertext);
    const [patient] = await ctx.tx.select({ locale: patients.preferredLocale }).from(patients).where(eq(patients.id, link.patientId));
    const locale = patient && isLocale(patient.locale) ? patient.locale : 'pt-BR';
    const account = await accountForContact(ctx, contact.kind, normalized, challenge.contactBidx, locale);
    await ctx.tx
      .update(portalLinks)
      // Messages sent before the patient joined count as read (database clock, like the messages).
      .set({ status: 'active', accountId: account.id, acceptedAt: now, messagesReadAt: sql`now()`, inviteTokenHash: null, inviteExpiresAt: null })
      .where(eq(portalLinks.id, link.id));
    await logEvent(ctx.tx, services, { kind: 'code_verified', contactBidx: challenge.contactBidx, ipHash: ip, accountId: account.id });
    await issuePortalSession(ctx, account.id, method);
    await ctx.audit({
      action: 'portal.invitation.accept',
      organizationId: link.organizationId,
      clinicId: link.clinicId,
      targetType: 'portal_link',
      targetId: link.id,
      before: { status: 'invited' },
      after: { status: 'active', accountId: account.id, newAccount: account.created },
      metadata: { patientId: link.patientId, method },
    });
    const links = await activeLinks(ctx.tx, account.id);
    return { accountId: account.id, clinics: links.length };
  },
});

// ── Invitations (public side: the link the patient received) ─────────────────────────
async function openInvitation(ctx: ActionContext, token: string) {
  const [link] = await ctx.tx.select().from(portalLinks).where(eq(portalLinks.inviteTokenHash, hashToken(token)));
  if (!link || link.deletedAt) throw new AppError('invitation_invalid');
  if (link.status === 'revoked') throw new AppError('link_revoked');
  if (link.status !== 'invited' || !link.inviteExpiresAt) throw new AppError('invitation_invalid');
  if (link.inviteExpiresAt <= ctx.services.now()) throw new AppError('link_expired');
  return link;
}

export const getInvitation = defineAction({
  ...base,
  id: 'portal.invitation.get',
  method: 'GET',
  path: '/portal/invitations/{token}',
  summary: S('Ver o convite para o portal', 'View the portal invitation', 'Ver la invitación al portal'),
  audit: 'none',
  rateLimit: { max: 30, windowSeconds: 60, by: 'ip' },
  input: z.object({ token: z.string().min(20).max(200) }),
  output: z.object({ clinicName: z.string(), contactKind: zKind, hint: z.string(), expiresAt: zIso() }),
  handler: async (ctx, input) => {
    const link = await openInvitation(ctx, input.token);
    const r = await ctx.tx.execute<{ name: string; hint: string | null }>(
      sql`select c.name, pc.hint from clinics c, patient_contacts pc where c.id = ${link.clinicId} and pc.id = ${link.contactId}`,
    );
    return { clinicName: r.rows[0]?.name ?? '', contactKind: link.contactKind, hint: r.rows[0]?.hint ?? '', expiresAt: iso(link.inviteExpiresAt!) };
  },
});

export const requestInvitationCode = defineAction({
  ...base,
  id: 'portal.invitation.request_code',
  method: 'POST',
  path: '/portal/invitations/{token}/code',
  summary: S('Receber o código para aceitar o convite', 'Get the code to accept the invitation', 'Recibir el código para aceptar la invitación'),
  audit: 'none',
  rateLimit: { max: 20, windowSeconds: 60, by: 'ip' },
  input: z.object({ token: z.string().min(20).max(200) }),
  output: zChallenge,
  handler: async (ctx, input) => {
    const link = await openInvitation(ctx, input.token);
    const [contact] = await ctx.tx.select().from(patientContacts).where(and(eq(patientContacts.id, link.contactId), isNull(patientContacts.deletedAt)));
    if (!contact) throw new AppError('invitation_invalid');
    const channel = contact.kind === 'phone' ? ('whatsapp' as const) : ('email' as const);
    if (channel === 'whatsapp' && !(await whatsappAvailable(ctx.services))) throw new AppError('channel_not_connected', { details: { reason: 'whatsapp_unavailable' } });
    const ip = await enforceCodeRequestLimits(ctx, contact.valueBidx);
    const normalized = await openText(ctx.services.crypto, 'patient_contacts', 'value', contact.id, contact.valueCiphertext);
    const [patient] = await ctx.tx.select({ locale: patients.preferredLocale }).from(patients).where(eq(patients.id, link.patientId));
    const issued = await issueCode(ctx, { purpose: 'invite', accountId: null, linkId: link.id, channel, contactBidx: contact.valueBidx });
    await logEvent(ctx.tx, ctx.services, { kind: 'code_requested', contactBidx: contact.valueBidx, ipHash: ip });
    await deliverCode(ctx, {
      channel,
      to: normalized,
      code: issued.code,
      locale: patient && isLocale(patient.locale) ? patient.locale : 'pt-BR',
      orgId: link.organizationId,
      challengeId: issued.challengeId,
    });
    return challengeOut(issued, channel, contactHint(contact.kind, normalized));
  },
});

// ── Passkeys ───────────────────────────────────────────────────────────────────────
const zPasskeyOptions = z.object({ challengeId: z.string(), options: z.record(z.string(), z.unknown()) });
export const zAuthResponse = z
  .object({
    id: z.string().max(1024),
    rawId: z.string().max(1024),
    type: z.literal('public-key'),
    response: z.record(z.string(), z.unknown()),
    clientExtensionResults: z.record(z.string(), z.unknown()).default({}),
    authenticatorAttachment: z.string().optional(),
  })
  .loose();
export const passkeyKey = (challengeId: string) => `portal:passkey:auth:${challengeId}`;

export const passkeyOptions = defineAction({
  ...base,
  id: 'portal.sign_in.passkey_options',
  method: 'POST',
  path: '/portal/auth/passkey/options',
  summary: S('Opções para entrar com passkey', 'Options to sign in with a passkey', 'Opciones para entrar con passkey'),
  audit: 'none',
  rateLimit: { max: 30, windowSeconds: 60, by: 'ip' },
  input: z.object({}),
  output: zPasskeyOptions,
  handler: async (ctx) => {
    const options = await passkeyAuthenticationOptions(ctx.services.config, null);
    const challengeId = randomToken(16);
    await ctx.services.challenges.put(passkeyKey(challengeId), options.challenge, 300);
    return { challengeId, options: options as unknown as Record<string, unknown> };
  },
});

export const passkeySignIn = defineAction({
  ...base,
  id: 'portal.sign_in.passkey',
  method: 'POST',
  path: '/portal/auth/passkey',
  summary: S('Entrar com passkey', 'Sign in with a passkey', 'Entrar con passkey'),
  audit: 'none',
  rateLimit: { max: 10, windowSeconds: 60, by: 'ip' },
  input: z.object({ challengeId: z.string().max(64), response: zAuthResponse }),
  output: zSignedIn,
  handler: async (ctx, input) => {
    const { services } = ctx;
    const ip = await enforceFailureLimits(ctx);
    const fail = async (reason: string, accountId: string | null): Promise<never> => {
      await logEventDetached(services, { kind: 'passkey_failed', ipHash: ip ?? ipHashOf(services, ctx.request.ip), accountId });
      await auditDetached(services, { action: 'portal.sign_in', outcome: 'failure', actorType: 'system', actorUserId: null, targetType: 'portal_account', targetId: accountId, reason, ip: ctx.request.ip, userAgent: ctx.request.userAgent, requestId: ctx.request.requestId });
      throw new AppError('invalid_credentials');
    };
    const challenge = await services.challenges.take(passkeyKey(input.challengeId));
    if (!challenge) return fail('passkey_challenge_expired', null);
    const [cred] = await ctx.tx.select().from(portalPasskeys).where(and(eq(portalPasskeys.credentialId, input.response.id), isNull(portalPasskeys.deletedAt))).for('update');
    if (!cred) return fail('unknown_passkey', null);
    const next = await verifyPasskeyAuthentication(services.config, input.response as unknown as AuthenticationResponseJSON, challenge, cred);
    if (next === null) return fail('invalid_passkey', cred.accountId);
    const [a] = await ctx.tx.select().from(portalAccounts).where(eq(portalAccounts.id, cred.accountId));
    if (!a || a.status !== 'active' || a.deletedAt) throw new AppError('account_disabled');
    if (a.lockedUntil && a.lockedUntil > services.now()) throw new AppError('account_locked', { details: { until: iso(a.lockedUntil) } });
    await ctx.tx.update(portalPasskeys).set({ signCount: next, lastUsedAt: services.now() }).where(eq(portalPasskeys.id, cred.id));
    await issuePortalSession(ctx, a.id, 'passkey');
    await ctx.audit({ action: 'portal.sign_in', targetType: 'portal_account', targetId: a.id, metadata: { method: 'passkey', passkeyId: cred.id } });
    const links = await activeLinks(ctx.tx, a.id);
    return { accountId: a.id, clinics: links.length };
  },
});

export const signInActions = [signInOptions, requestSignInCode, verifyCode, getInvitation, requestInvitationCode, passkeyOptions, passkeySignIn];
