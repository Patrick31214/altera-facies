import { and, eq, isNull, sql } from 'drizzle-orm';
import { newId, portalCodes, portalSignInEvents, whatsappTemplates, withContext, type PortalCodeChannel, type PortalSignInEventKind, type Tx } from '@af/db';
import { BRAND_NAME } from '@af/config/brand';
import type { ActionContext, Services } from '../../actions/types';
import { hashIp } from '../../auth/tokens';
import { AppError } from '../../errors';
import { L, localizedText, type Locale, type LocalizedText } from '../../i18n/index';
import { GraphClient, whatsAppConfig } from '../messaging/graph';
import { normalizeContact } from '../clinical/identity';
import { PORTAL_POLICY, cooldownSeconds, generateCode, hashCode, rateDecision, type WindowCount } from './policy';

/**
 * Internals of the portal's sign-in: blind indexes of contacts, the attempt log (rate limits and
 * lockout), one-time codes (only an HMAC is stored; rows are deleted once used) and their
 * delivery — e-mail, or WhatsApp on the platform's number with an approved authentication
 * template (metered in the spend ledger, law 15). Codes never go through the clinic's inbox.
 */
export const SIGN_IN_TEMPLATE_KEY = 'portal_sign_in_code';
export const AUTH_METER = 'whatsapp.message.authentication';

export type ContactKind = 'phone' | 'email';

export function fill(text: LocalizedText, locale: Locale, params: Record<string, string | number> = {}): string {
  return localizedText(text, locale).replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m));
}

/** Normalizes a typed contact (E.164 phone in the given country, lower-case e-mail) or throws. */
export function normalizedContact(kind: ContactKind, value: string, country: string): string {
  const check = normalizeContact(country, kind, value);
  if (!check.ok) throw new AppError('validation_failed', { details: { fields: { value: kind === 'email' ? 'invalid_email' : 'invalid_phone' } } });
  return check.normalized;
}

/** The same blind index as patient_contacts (global, not bound to an organization). */
export const contactBidx = (services: Services, kind: ContactKind, normalized: string) => services.crypto.blindIndex(kind, normalized);

export const ipHashOf = (services: Services, ip: string | null) => hashIp(services.config.secretKey, ip);

// ── Attempt log ──────────────────────────────────────────────────────────────────────
export interface SignInEvent {
  readonly kind: PortalSignInEventKind;
  readonly contactBidx?: Buffer | null;
  readonly ipHash?: Buffer | null;
  readonly accountId?: string | null;
}

/** Writes in its own transaction: the record survives the error response that follows. */
export async function logEventDetached(services: Services, e: SignInEvent): Promise<void> {
  await withContext(services.db, { scope: 'system' }, (tx) => logEvent(tx, services, e));
}

export async function logEvent(tx: Tx, services: Services, e: SignInEvent): Promise<void> {
  await tx.insert(portalSignInEvents).values({
    id: newId(),
    occurredAt: services.now(),
    kind: e.kind,
    contactBidx: e.contactBidx ?? null,
    ipHash: e.ipHash ?? null,
    accountId: e.accountId ?? null,
  });
}

type By = { contactBidx: Buffer } | { ipHash: Buffer } | { accountId: string };

/** Counts events of these kinds in each window (one query). */
export async function windowCounts(
  services: Services,
  by: By,
  kinds: readonly PortalSignInEventKind[],
  windows: readonly { windowMs: number; max: number }[],
): Promise<WindowCount[]> {
  const now = services.now();
  const col =
    'contactBidx' in by
      ? sql`contact_bidx = ${by.contactBidx}`
      : 'ipHash' in by
        ? sql`ip_hash = ${by.ipHash}`
        : sql`account_id = ${by.accountId}::uuid`;
  const widest = Math.max(...windows.map((w) => w.windowMs));
  const since = new Date(now.getTime() - widest);
  const rows = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx.execute<{ occurred_at: Date }>(sql`
      select occurred_at from portal_sign_in_events
      where ${col} and kind in (${sql.join(kinds.map((k) => sql`${k}`), sql`, `)}) and occurred_at > ${since}
      order by occurred_at desc limit 1000`),
  );
  const times = rows.rows.map((r) => new Date(r.occurred_at));
  return windows.map((w) => {
    const inside = times.filter((t) => t.getTime() > now.getTime() - w.windowMs);
    return { windowMs: w.windowMs, max: w.max, count: inside.length, oldest: inside.length ? inside[inside.length - 1]! : null };
  });
}

/** Throws rate_limited (and logs it) when any window is full. */
export async function enforceRate(services: Services, by: By, kinds: readonly PortalSignInEventKind[], windows: readonly { windowMs: number; max: number }[], log: SignInEvent): Promise<void> {
  const decision = rateDecision(await windowCounts(services, by, kinds, windows), services.now());
  if (!decision.allowed) {
    await logEventDetached(services, { ...log, kind: 'rate_limited' });
    throw new AppError('rate_limited', { details: { retryAfterSeconds: decision.retryAfterSeconds, scope: 'contactBidx' in by ? 'contact' : 'ipHash' in by ? 'ip' : 'account' } });
  }
}

/** Sign-in and invitation codes: per contact and per IP limits, plus the resend pause. */
export async function enforceCodeRequestLimits(ctx: ActionContext, bidx: Buffer): Promise<Buffer | null> {
  const { services } = ctx;
  const ip = ipHashOf(services, ctx.request.ip);
  const log = { kind: 'rate_limited' as const, contactBidx: bidx, ipHash: ip };
  if (ip) await enforceRate(services, { ipHash: ip }, ['code_requested'], PORTAL_POLICY.rate.perIp, log);
  await enforceRate(services, { contactBidx: bidx }, ['code_requested'], PORTAL_POLICY.rate.perContact, log);
  const [last] = await windowCounts(services, { contactBidx: bidx }, ['code_requested'], [{ windowMs: PORTAL_POLICY.code.resendCooldownMs, max: 1 }]);
  const wait = cooldownSeconds(last?.count ? last.oldest : null, services.now());
  if (wait > 0) throw new AppError('rate_limited', { details: { retryAfterSeconds: wait, scope: 'resend' } });
  return ip;
}

/** Wrong codes and passkeys from one IP address. */
export async function enforceFailureLimits(ctx: ActionContext): Promise<Buffer | null> {
  const ip = ipHashOf(ctx.services, ctx.request.ip);
  if (ip) await enforceRate(ctx.services, { ipHash: ip }, ['code_failed', 'passkey_failed'], PORTAL_POLICY.rate.failuresPerIp, { kind: 'rate_limited', ipHash: ip });
  return ip;
}

// ── One-time codes ─────────────────────────────────────────────────────────────────
export interface IssuedCode {
  readonly challengeId: string;
  readonly code: string;
  readonly expiresAt: Date;
}

/** Replaces any open code of this contact (one live code per contact) and stores the new one. */
export async function issueCode(
  ctx: ActionContext,
  v: { purpose: 'sign_in' | 'invite'; accountId: string | null; linkId: string | null; channel: PortalCodeChannel; contactBidx: Buffer },
): Promise<IssuedCode> {
  const { services } = ctx;
  await ctx.tx.delete(portalCodes).where(and(eq(portalCodes.contactBidx, v.contactBidx), eq(portalCodes.purpose, v.purpose)));
  const challengeId = newId();
  const code = generateCode();
  const expiresAt = new Date(services.now().getTime() + PORTAL_POLICY.code.ttlMs);
  await ctx.tx.insert(portalCodes).values({
    id: challengeId,
    purpose: v.purpose,
    accountId: v.accountId,
    linkId: v.linkId,
    channel: v.channel,
    contactBidx: v.contactBidx,
    codeHash: hashCode(services.config.secretKey, challengeId, code),
    expiresAt,
    ip: ctx.request.ip,
  });
  return { challengeId, code, expiresAt };
}

/** Deletes codes that expired (secrets never linger). Run by the worker. */
export async function purgeExpiredCodes(services: Services): Promise<number> {
  const r = await withContext(services.db, { scope: 'system' }, (tx) => tx.delete(portalCodes).where(sql`${portalCodes.expiresAt} < ${services.now()}`).returning({ id: portalCodes.id }));
  return r.length;
}

// ── Delivery ─────────────────────────────────────────────────────────────────────────
const CODE_SUBJECT = L('Seu código de acesso · {brand}', 'Your access code · {brand}', 'Tu código de acceso · {brand}');
const CODE_BODY = L(
  'Seu código para entrar no portal do paciente é {code}.\n\nEle vale por {minutes} minutos e só pode ser usado uma vez. Se não foi você que pediu, ignore este e-mail: ninguém entra sem o código.',
  'Your code to sign in to the patient portal is {code}.\n\nIt is valid for {minutes} minutes and can be used only once. If you did not ask for it, ignore this e-mail: nobody signs in without the code.',
  'Tu código para entrar al portal del paciente es {code}.\n\nEs válido por {minutes} minutos y solo se puede usar una vez. Si no lo pediste, ignora este correo: nadie entra sin el código.',
);

/** The platform's WhatsApp authentication template, when the number and an approved template exist. */
export async function whatsappCodeTemplate(tx: Tx, locale: Locale) {
  const platform = whatsAppConfig().platform;
  if (!platform) return null;
  const rows = await tx
    .select({ name: whatsappTemplates.name, language: whatsappTemplates.language })
    .from(whatsappTemplates)
    .where(and(isNull(whatsappTemplates.whatsappAccountId), eq(whatsappTemplates.key, SIGN_IN_TEMPLATE_KEY), eq(whatsappTemplates.status, 'approved'), eq(whatsappTemplates.category, 'authentication'), isNull(whatsappTemplates.deletedAt)));
  const lang = locale.replace('-', '_');
  const base = lang.split('_')[0]!;
  const t = rows.find((r) => r.language === lang) ?? rows.find((r) => r.language.startsWith(base)) ?? rows[0];
  return t ? { ...t, platform } : null;
}

/** Whether codes can go by WhatsApp right now (platform number + approved template). */
export async function whatsappAvailable(services: Services): Promise<boolean> {
  if (!whatsAppConfig().platform) return false;
  return withContext(services.db, { scope: 'system' }, async (tx) => (await whatsappCodeTemplate(tx, 'pt-BR')) !== null);
}

/**
 * Sends the code after the transaction commits. WhatsApp: the spend guard runs first (the
 * Founder's kill switch and limits; law 15) and the ledger records the message once sent.
 */
export async function deliverCode(
  ctx: ActionContext,
  v: { channel: PortalCodeChannel; to: string; code: string; locale: Locale; orgId: string | null; challengeId: string },
): Promise<void> {
  const { services } = ctx;
  const minutes = Math.round(PORTAL_POLICY.code.ttlMs / 60_000);
  if (v.channel === 'email') {
    ctx.afterCommit(() =>
      services.mailer.send({
        to: v.to,
        subject: fill(CODE_SUBJECT, v.locale, { brand: BRAND_NAME }),
        text: fill(CODE_BODY, v.locale, { code: v.code, minutes }),
        kind: 'security_notice',
      }),
    );
    return;
  }
  const template = await whatsappCodeTemplate(ctx.tx, v.locale);
  if (!template) throw new AppError('channel_not_connected', { details: { reason: 'whatsapp_unavailable' } });
  await services.spend.assertAllowed({ orgId: v.orgId, meter: AUTH_METER });
  ctx.afterCommit(async () => {
    await new GraphClient(whatsAppConfig(), template.platform.accessToken).sendAuthenticationCode(template.platform.phoneNumberId, v.to.replace(/\D/g, ''), {
      name: template.name,
      language: template.language,
      code: v.code,
    });
    await withContext(services.db, { scope: 'system' }, (tx) =>
      services.spend.record(tx, {
        orgId: v.orgId,
        meter: AUTH_METER,
        quantity: 1,
        idempotencyKey: `portal-code:${v.challengeId}`,
        sourceType: 'action',
        sourceId: v.challengeId,
        note: 'portal sign-in code',
      }),
    );
  });
}
