import { createHmac, timingSafeEqual } from 'node:crypto';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  marketingCampaignRecipients,
  marketingPreferences,
  messagingContacts,
  newId,
  patientConsents,
  patientContacts,
  type MarketingChannel,
  type MarketingPreferenceSource,
  type MarketingPreferenceStatus,
  type Tx,
} from '@af/db';
import { defineAction } from '../../actions/define';
import { enterPatientTenant } from '../../actions/executor';
import type { ActionContext, RequestMeta } from '../../actions/types';
import { AppError } from '../../errors';
import { L, localizedText } from '../../i18n/index';
import { assertPatientAccess, loadPatient, unitScope } from '../clinical/shared';
import { iso, isoOrNull, requireActor, S, zId, zIso } from '../shared';
import { clinicName } from './channel';
import { CHANNELS } from './filters';
import { MARKETING_PERMISSIONS as PERM } from './permissions';
import { TAGS } from './settings';

/**
 * Marketing opt-in and opt-out per channel (LGPD art. 7 I and 8: consent, free, informed, for a
 * purpose, and as easy to withdraw as to give). Every change records its source (in person, signed
 * form, phone, the patient portal, an e-mail unsubscribe link, WhatsApp's "PARAR"), who recorded it,
 * and evidence; the previous state is kept (soft-deleted), never overwritten. An opt-in rests on the
 * patient's general marketing consent (patient_consents, purpose `marketing`), recorded together
 * with it when missing. WhatsApp keyword opt-outs live on the messaging contact and only the patient
 * can lift them (by writing VOLTAR).
 */
export const MARKETING_CONSENT_VERSION = '2026-12';
export const CONSENT_TEXT = L(
  'Aceito receber comunicações de marketing da clínica (novidades, lembretes de manutenção e convites) pelo canal escolhido. Posso cancelar quando quiser, pelo link no e-mail, respondendo PARAR no WhatsApp ou na área do paciente.',
  'I agree to receive marketing communications from the clinic (news, maintenance reminders and invitations) on the chosen channel. I can cancel at any time through the link in the e-mail, by replying STOP on WhatsApp or in the patient area.',
  'Acepto recibir comunicaciones de marketing de la clínica (novedades, recordatorios de mantenimiento e invitaciones) por el canal elegido. Puedo cancelar cuando quiera, por el enlace del correo, respondiendo PARAR en WhatsApp o en el área del paciente.',
);

type PrefRow = typeof marketingPreferences.$inferSelect;
const STAFF_SOURCES = ['in_person', 'signed_form', 'phone', 'import'] as const;

export interface PrefChange {
  readonly orgId: string;
  readonly patientId: string;
  readonly channel: MarketingChannel;
  readonly status: MarketingPreferenceStatus;
  readonly source: MarketingPreferenceSource;
  readonly recordedBy: string | null;
  readonly note?: string | null;
  readonly evidence: Record<string, unknown>;
  readonly consentId?: string | null;
}

export async function currentPreference(tx: Tx, patientId: string, channel: MarketingChannel): Promise<PrefRow | null> {
  const [r] = await tx.select().from(marketingPreferences).where(and(eq(marketingPreferences.patientId, patientId), eq(marketingPreferences.channel, channel), isNull(marketingPreferences.deletedAt))).for('update');
  return r ?? null;
}

/** Replaces the current state of a channel (the old row is kept, soft-deleted, as history). */
export async function setPreference(tx: Tx, now: Date, c: PrefChange): Promise<{ before: PrefRow | null; after: PrefRow }> {
  const before = await currentPreference(tx, c.patientId, c.channel);
  if (before) await tx.update(marketingPreferences).set({ deletedAt: now, deletedBy: c.recordedBy, deletionReason: 'superseded' }).where(eq(marketingPreferences.id, before.id));
  const [after] = await tx
    .insert(marketingPreferences)
    .values({ id: newId(), organizationId: c.orgId, patientId: c.patientId, channel: c.channel, status: c.status, source: c.source, consentId: c.consentId ?? null, recordedBy: c.recordedBy, recordedAt: now, note: c.note ?? null, evidence: c.evidence })
    .returning();
  return { before, after: after! };
}

async function validConsent(tx: Tx, patientId: string, now: Date) {
  const [c] = await tx
    .select()
    .from(patientConsents)
    .where(and(eq(patientConsents.patientId, patientId), eq(patientConsents.purpose, 'marketing'), isNull(patientConsents.deletedAt), sql`${patientConsents.grantedAt} <= ${now}`, sql`(${patientConsents.revokedAt} is null or ${patientConsents.revokedAt} > ${now})`))
    .orderBy(desc(patientConsents.grantedAt))
    .limit(1);
  return c ?? null;
}

/** The patient's valid marketing consent, recorded now (with its evidence) when there is none. */
async function ensureConsent(
  tx: Tx,
  now: Date,
  p: { orgId: string; patientId: string; clinicId: string | null; recordedBy: string | null; method: 'attested' | 'signed' | 'portal'; textVersion: string; evidence: Record<string, unknown> },
): Promise<{ id: string; created: boolean }> {
  const existing = await validConsent(tx, p.patientId, now);
  if (existing) return { id: existing.id, created: false };
  const id = newId();
  await tx.insert(patientConsents).values({ id, patientId: p.patientId, organizationId: p.orgId, clinicId: p.clinicId, purpose: 'marketing', textVersion: p.textVersion, method: p.method, grantedAt: now, recordedBy: p.recordedBy, evidence: p.evidence });
  return { id, created: true };
}

const evidenceOf = (r: RequestMeta) => ({ ip: r.ip, userAgent: r.userAgent, deviceUuid: r.deviceUuid, requestId: r.requestId });

// ── Views ────────────────────────────────────────────────────────────────────────
const zChannelState = z.object({
  channel: z.enum(CHANNELS),
  status: z.enum(['opted_in', 'opted_out', 'none']),
  source: z.string().nullable(),
  recordedAt: zIso().nullable(),
  recordedBy: zId().nullable(),
  hasContact: z.boolean(),
  keywordOptOut: z.boolean(),
  reachable: z.boolean(),
});
const zPreferences = z.object({
  patientId: zId(),
  consent: z.object({ id: zId(), grantedAt: zIso(), method: z.string(), textVersion: z.string() }).nullable(),
  channels: z.array(zChannelState),
  history: z.array(z.object({ channel: z.enum(CHANNELS), status: z.enum(['opted_in', 'opted_out']), source: z.string(), recordedAt: zIso(), recordedBy: zId().nullable(), current: z.boolean() })),
  consentText: z.string(),
  consentVersion: z.string(),
});

export async function preferencesView(ctx: Pick<ActionContext, 'tx' | 'services' | 'locale'>, patientId: string) {
  const now = ctx.services.now();
  const [consent, rows, contacts, keyword] = await Promise.all([
    validConsent(ctx.tx, patientId, now),
    ctx.tx.select().from(marketingPreferences).where(eq(marketingPreferences.patientId, patientId)).orderBy(desc(marketingPreferences.recordedAt), desc(marketingPreferences.id)).limit(40),
    ctx.tx.select({ kind: patientContacts.kind, whatsapp: patientContacts.whatsapp }).from(patientContacts).where(and(eq(patientContacts.patientId, patientId), isNull(patientContacts.deletedAt))),
    ctx.tx.select({ id: messagingContacts.id }).from(messagingContacts).where(and(eq(messagingContacts.patientId, patientId), isNull(messagingContacts.deletedAt), sql`${messagingContacts.optedOutAt} is not null`)).limit(1),
  ]);
  const channels = CHANNELS.map((channel) => {
    const cur = rows.find((r) => r.channel === channel && !r.deletedAt) ?? null;
    const hasContact = channel === 'whatsapp' ? contacts.some((c) => c.kind === 'phone' && c.whatsapp) : contacts.some((c) => c.kind === 'email');
    const keywordOptOut = channel === 'whatsapp' && keyword.length > 0;
    return {
      channel,
      status: cur?.status ?? ('none' as const),
      source: cur?.source ?? null,
      recordedAt: isoOrNull(cur?.recordedAt),
      recordedBy: cur?.recordedBy ?? null,
      hasContact,
      keywordOptOut,
      reachable: !!consent && cur?.status === 'opted_in' && hasContact && !keywordOptOut,
    };
  });
  return {
    patientId,
    consent: consent ? { id: consent.id, grantedAt: iso(consent.grantedAt), method: consent.method, textVersion: consent.textVersion } : null,
    channels,
    history: rows.map((r) => ({ channel: r.channel, status: r.status, source: r.source, recordedAt: iso(r.recordedAt), recordedBy: r.recordedBy, current: !r.deletedAt })),
    consentText: localizedText(CONSENT_TEXT, ctx.locale),
    consentVersion: MARKETING_CONSENT_VERSION,
  };
}

// ── Staff ────────────────────────────────────────────────────────────────────────
const staff = { tags: TAGS, auth: 'session' as const, tenant: 'organization' as const, scope: unitScope };

export const getPreferences = defineAction({
  ...staff,
  id: 'marketing.preferences.get',
  method: 'GET',
  path: '/patients/{patientId}/marketing',
  summary: S('Preferências de marketing do paciente', 'The patient’s marketing preferences', 'Preferencias de marketing del paciente'),
  permission: PERM.PREFERENCE_READ,
  audit: 'read',
  ai: 'read',
  input: z.object({ patientId: zId() }),
  output: zPreferences,
  handler: async (ctx, input) => {
    const p = await loadPatient(ctx, input.patientId);
    await assertPatientAccess(ctx, PERM.PREFERENCE_READ, p);
    return preferencesView(ctx, p.id);
  },
});

export const setPreferenceAction = defineAction({
  ...staff,
  id: 'marketing.preferences.set',
  method: 'PUT',
  path: '/patients/{patientId}/marketing/{channel}',
  summary: S('Registrar aceite ou recusa de marketing por canal', 'Record marketing opt-in or opt-out for a channel', 'Registrar aceptación o rechazo de marketing por canal'),
  permission: PERM.PREFERENCE_MANAGE,
  audit: 'mutation',
  ai: 'never',
  input: z.object({
    patientId: zId(),
    channel: z.enum(CHANNELS),
    status: z.enum(['opted_in', 'opted_out']),
    source: z.enum(STAFF_SOURCES),
    note: z.string().trim().max(500).nullish(),
    /** Version of the consent text the patient agreed to (needed when there is no marketing consent yet). */
    textVersion: z.string().trim().min(1).max(40).optional(),
  }),
  output: zPreferences,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const p = await loadPatient(ctx, input.patientId, { lock: true });
    await assertPatientAccess(ctx, PERM.PREFERENCE_MANAGE, p);
    const now = ctx.services.now();
    const evidence = { ...evidenceOf(ctx.request), source: input.source, channel: input.channel };
    let consentId: string | null = null;
    if (input.status === 'opted_in') {
      const consent = await ensureConsent(ctx.tx, now, {
        orgId: p.organizationId,
        patientId: p.id,
        clinicId: ctx.tenant.clinicId,
        recordedBy: actor.userId,
        method: input.source === 'signed_form' ? 'signed' : 'attested',
        textVersion: input.textVersion ?? MARKETING_CONSENT_VERSION,
        evidence,
      });
      consentId = consent.id;
      if (consent.created) await ctx.audit({ action: 'consents.record', targetType: 'patient_consent', targetId: consent.id, after: { patientId: p.id, purpose: 'marketing', source: input.source, textVersion: input.textVersion ?? MARKETING_CONSENT_VERSION } });
    }
    const { before, after } = await setPreference(ctx.tx, now, { orgId: p.organizationId, patientId: p.id, channel: input.channel, status: input.status, source: input.source, recordedBy: actor.userId, note: input.note ?? null, evidence, consentId });
    await ctx.audit({ action: 'marketing.preferences.set', targetType: 'patient', targetId: p.id, before: before ? { channel: before.channel, status: before.status, source: before.source } : null, after: { channel: after.channel, status: after.status, source: after.source, consentId } });
    return preferencesView(ctx, p.id);
  },
});

// ── The patient portal (self-service) ────────────────────────────────────────────
const portal = { tags: ['portal'], auth: 'patient' as const, tenant: 'none' as const, permission: PERM.PORTAL_PREFERENCE, ai: 'never' as const };

export const portalPreferences = defineAction({
  ...portal,
  id: 'marketing.portal.preferences',
  method: 'GET',
  path: '/portal/patients/{patientId}/marketing',
  summary: S('Minhas preferências de comunicação', 'My communication preferences', 'Mis preferencias de comunicación'),
  audit: 'none',
  input: z.object({ patientId: zId() }),
  output: zPreferences,
  handler: async (ctx, input) => {
    const link = await enterPatientTenant(ctx, input.patientId);
    return preferencesView(ctx, link.patientId);
  },
});

export const portalSetPreference = defineAction({
  ...portal,
  id: 'marketing.portal.set_preference',
  method: 'PUT',
  path: '/portal/patients/{patientId}/marketing/{channel}',
  summary: S('Aceitar ou recusar comunicações de marketing', 'Accept or refuse marketing communications', 'Aceptar o rechazar comunicaciones de marketing'),
  audit: 'mutation',
  rateLimit: { max: 20, windowSeconds: 60, by: 'ip' },
  input: z.object({ patientId: zId(), channel: z.enum(CHANNELS), status: z.enum(['opted_in', 'opted_out']), textVersion: z.literal(MARKETING_CONSENT_VERSION).optional() }),
  output: zPreferences,
  handler: async (ctx, input) => {
    const link = await enterPatientTenant(ctx, input.patientId);
    const now = ctx.services.now();
    const evidence = { ...evidenceOf(ctx.request), source: 'patient_portal', channel: input.channel, portalAccountId: ctx.patient?.accountId ?? null };
    let consentId: string | null = null;
    if (input.status === 'opted_in') {
      if (!input.textVersion) throw new AppError('validation_failed', { details: { fields: { textVersion: 'validation.required' } } });
      consentId = (await ensureConsent(ctx.tx, now, { orgId: link.orgId, patientId: link.patientId, clinicId: null, recordedBy: null, method: 'portal', textVersion: input.textVersion, evidence })).id;
    }
    const { before, after } = await setPreference(ctx.tx, now, { orgId: link.orgId, patientId: link.patientId, channel: input.channel, status: input.status, source: 'patient_portal', recordedBy: null, evidence, consentId });
    await ctx.audit({ action: 'marketing.portal.set_preference', targetType: 'patient', targetId: link.patientId, before: before ? { status: before.status, source: before.source } : null, after: { channel: after.channel, status: after.status, consentId } });
    return preferencesView(ctx, link.patientId);
  },
});

// ── One-click unsubscribe from a campaign e-mail ────────────────────────────────
const tokenMac = (secret: Buffer, recipientId: string) => createHmac('sha256', secret).update(`marketing-unsubscribe:${recipientId}`).digest().subarray(0, 16);

/** An unguessable link token naming one campaign recipient (no storage: the MAC is the proof). */
export function unsubscribeToken(secret: Buffer, recipientId: string): string {
  const id = Buffer.from(recipientId.replace(/-/g, ''), 'hex');
  return Buffer.concat([id, tokenMac(secret, recipientId)]).toString('base64url');
}

export function recipientOfToken(secret: Buffer, token: string): string | null {
  const raw = Buffer.from(token, 'base64url');
  if (raw.length !== 32) return null;
  const hex = raw.subarray(0, 16).toString('hex');
  const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  return timingSafeEqual(raw.subarray(16), tokenMac(secret, id)) ? id : null;
}

const zToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const zUnsubscribe = z.object({ clinicName: z.string(), channel: z.enum(CHANNELS), optedOut: z.boolean() });

async function recipientByToken(ctx: ActionContext, token: string) {
  const id = recipientOfToken(ctx.services.config.secretKey, token);
  const [r] = id ? await ctx.tx.select().from(marketingCampaignRecipients).where(eq(marketingCampaignRecipients.id, id)) : [];
  if (!r) throw new AppError('not_found', { details: { resource: 'unsubscribe_link' } });
  return r;
}

const publicBase = { tags: ['public'], auth: 'public' as const, tenant: 'none' as const, permission: null, ai: 'never' as const, dbScope: 'system' as const };

export const unsubscribePreview = defineAction({
  ...publicBase,
  id: 'marketing.unsubscribe.preview',
  method: 'GET',
  path: '/public/marketing/unsubscribe/{token}',
  summary: S('Página para deixar de receber e-mails de marketing', 'Page to stop receiving marketing e-mails', 'Página para dejar de recibir correos de marketing'),
  audit: 'none',
  rateLimit: { max: 60, windowSeconds: 60, by: 'ip' },
  input: z.object({ token: zToken }),
  output: zUnsubscribe,
  handler: async (ctx, input) => {
    const r = await recipientByToken(ctx, input.token);
    const cur = await currentPreference(ctx.tx, r.patientId, 'email');
    return { clinicName: await clinicName(ctx.tx, r.clinicId), channel: 'email' as const, optedOut: cur?.status === 'opted_out' };
  },
});

export const unsubscribeConfirm = defineAction({
  ...publicBase,
  id: 'marketing.unsubscribe.confirm',
  method: 'POST',
  path: '/public/marketing/unsubscribe/{token}',
  summary: S('Deixar de receber e-mails de marketing', 'Stop receiving marketing e-mails', 'Dejar de recibir correos de marketing'),
  audit: 'mutation',
  successStatus: 200,
  rateLimit: { max: 20, windowSeconds: 60, by: 'ip' },
  input: z.object({ token: zToken }),
  output: zUnsubscribe,
  handler: async (ctx, input) => {
    const r = await recipientByToken(ctx, input.token);
    const cur = await currentPreference(ctx.tx, r.patientId, 'email');
    if (cur?.status !== 'opted_out') {
      await setPreference(ctx.tx, ctx.services.now(), { orgId: r.organizationId, patientId: r.patientId, channel: 'email', status: 'opted_out', source: 'unsubscribe_link', recordedBy: null, evidence: { ...evidenceOf(ctx.request), campaignId: r.campaignId, recipientId: r.id } });
    }
    await ctx.audit({ action: 'marketing.unsubscribe.confirm', organizationId: r.organizationId, clinicId: r.clinicId, targetType: 'patient', targetId: r.patientId, before: { status: cur?.status ?? 'none' }, after: { status: 'opted_out', source: 'unsubscribe_link', campaignId: r.campaignId } });
    return { clinicName: await clinicName(ctx.tx, r.clinicId), channel: 'email' as const, optedOut: true };
  },
});

export const preferenceActions = [getPreferences, setPreferenceAction, portalPreferences, portalSetPreference, unsubscribePreview, unsubscribeConfirm];
