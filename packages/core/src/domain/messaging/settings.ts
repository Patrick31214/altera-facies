import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  clinics,
  encodeCursor,
  messagingSettings,
  newId,
  whatsappAccounts,
  whatsappTemplates,
  whatsappUnroutedMessages,
} from '@af/db';
import { defineAction } from '../../actions/define';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import type { ScopeTarget } from '../../permissions/scope';
import { fold } from '../clinical/crypto';
import { orgOf, unitScope } from '../clinical/shared';
import { S, iso, isoOrNull, pageLimit, readCursor, requireActor, zId, zIso, zPageInput } from '../shared';
import { GraphApiError, GraphClient, whatsAppConfig } from './graph';
import { routeUnrouted, unroutedToSupportTicket } from './webhook';
import { clinicAccount, dbCtx, loadSettings, open, seal, userNames, type AccountRow } from './store';

/**
 * Messaging configuration a human owns: the clinic's WhatsApp channel (the platform's shared
 * number, or the clinic's own number connected with Meta's Embedded Signup), message templates
 * (per language, submitted to Meta for approval, status from webhooks), and the inbox settings —
 * owners, SLA and escalation contacts, opening hours, and the only automations allowed.
 */
const TAGS = ['messaging'];
const zHHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const zRanges = z.array(z.tuple([zHHMM, zHHMM]).refine(([a, b]) => a < b, 'validation.range')).max(4);
const zOpening = z
  .object({
    mon: zRanges,
    tue: zRanges,
    wed: zRanges,
    thu: zRanges,
    fri: zRanges,
    sat: zRanges,
    sun: zRanges,
  })
  .partial();
const zFaq = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/),
  question: z.string().trim().min(3).max(200),
  answer: z.string().trim().min(3).max(1000),
  keywords: z.array(z.string().trim().min(3).max(40)).max(20).default([]),
  autoAnswer: z.boolean().default(false),
});

const zSettings = z.object({
  assignmentMode: z.enum(['manual', 'round_robin', 'default_user']),
  defaultAssignee: z.object({ id: zId(), name: z.string() }).nullable(),
  slaFirstResponseMinutes: z.number().int(),
  slaEscalationMinutes: z.number().int(),
  escalationUsers: z.array(z.object({ id: zId(), name: z.string() })),
  openingHours: zOpening,
  autoDraft: z.boolean(),
  outsideHoursAckEnabled: z.boolean(),
  outsideHoursAckText: z.string().nullable(),
  faqs: z.array(zFaq),
  emergencyPhone: z.string().nullable(),
  addressText: z.string().nullable(),
  emailFallback: z.boolean(),
  portalFallback: z.boolean(),
  updatedAt: zIso().nullable(),
});

async function settingsOut(ctx: ActionContext, s: Awaited<ReturnType<typeof loadSettings>>) {
  const names = await userNames(ctx.tx, [...s.escalationUserIds, s.defaultAssigneeId ?? ''].filter(Boolean));
  return {
    assignmentMode: s.assignmentMode,
    defaultAssignee: s.defaultAssigneeId
      ? { id: s.defaultAssigneeId, name: names.get(s.defaultAssigneeId) ?? '' }
      : null,
    slaFirstResponseMinutes: s.slaFirstResponseMinutes,
    slaEscalationMinutes: s.slaEscalationMinutes,
    escalationUsers: s.escalationUserIds.map((id) => ({ id, name: names.get(id) ?? '' })),
    openingHours: s.openingHours,
    autoDraft: s.autoDraft,
    outsideHoursAckEnabled: s.outsideHoursAckEnabled,
    outsideHoursAckText: s.outsideHoursAckText,
    faqs: s.faqs.map((f) => ({ ...f, keywords: [...f.keywords] })),
    emergencyPhone: s.emergencyPhone,
    addressText: s.addressText,
    emailFallback: s.emailFallback,
    portalFallback: s.portalFallback,
    updatedAt: s.createdAt.getTime() === 0 ? null : iso(s.updatedAt),
  };
}

export const getSettings = defineAction({
  id: 'messaging.settings.get',
  method: 'GET',
  path: '/messaging/settings',
  summary: S(
    'Configurações de mensagens da unidade',
    'The unit’s messaging settings',
    'Configuración de mensajes de la unidad',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'messaging.settings.read',
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: zSettings,
  handler: async (ctx) => settingsOut(ctx, await loadSettings(ctx.tx, orgOf(ctx), ctx.tenant.clinicId!)),
});

export const updateSettings = defineAction({
  id: 'messaging.settings.update',
  method: 'PATCH',
  path: '/messaging/settings',
  summary: S(
    'Alterar configurações de mensagens',
    'Change messaging settings',
    'Cambiar configuración de mensajes',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'messaging.settings.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    assignmentMode: z.enum(['manual', 'round_robin', 'default_user']).optional(),
    defaultAssigneeId: zId().nullable().optional(),
    slaFirstResponseMinutes: z.number().int().min(1).max(1440).optional(),
    slaEscalationMinutes: z.number().int().min(1).max(1440).optional(),
    escalationUserIds: z.array(zId()).max(10).optional(),
    openingHours: zOpening.optional(),
    autoDraft: z.boolean().optional(),
    outsideHoursAckEnabled: z.boolean().optional(),
    outsideHoursAckText: z.string().trim().min(3).max(1000).nullable().optional(),
    faqs: z.array(zFaq).max(30).optional(),
    emergencyPhone: z
      .string()
      .trim()
      .regex(/^\+[1-9]\d{6,14}$/)
      .nullable()
      .optional(),
    addressText: z.string().trim().max(500).nullable().optional(),
    emailFallback: z.boolean().optional(),
    portalFallback: z.boolean().optional(),
  }),
  output: zSettings,
  handler: async (ctx, input) => {
    const orgId = orgOf(ctx);
    const clinicId = ctx.tenant.clinicId!;
    const before = await loadSettings(ctx.tx, orgId, clinicId);
    const people = [
      ...(input.escalationUserIds ?? []),
      ...(input.defaultAssigneeId ? [input.defaultAssigneeId] : []),
    ];
    for (const userId of people) {
      const p = await ctx.services.permissions.forUser(userId);
      if (!p.can('messaging.conversation.read', { kind: 'clinic', orgId, clinicId }))
        throw new AppError('validation_failed', {
          details: { fields: { escalationUserIds: 'not_in_inbox' }, userId },
        });
    }
    const next = {
      ...before,
      ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)),
    };
    if (next.assignmentMode === 'default_user' && !next.defaultAssigneeId)
      throw new AppError('validation_failed', { details: { fields: { defaultAssigneeId: 'required' } } });
    if (next.outsideHoursAckEnabled && !next.outsideHoursAckText)
      throw new AppError('validation_failed', { details: { fields: { outsideHoursAckText: 'required' } } });
    if (new Set(next.faqs.map((f) => f.id)).size !== next.faqs.length)
      throw new AppError('validation_failed', { details: { fields: { faqs: 'duplicate_id' } } });
    if (next.faqs.some((f) => f.autoAnswer && f.keywords.length === 0 && !next.autoDraft))
      throw new AppError('validation_failed', { details: { fields: { faqs: 'keywords_or_ai_required' } } });
    const values = {
      assignmentMode: next.assignmentMode,
      defaultAssigneeId: next.defaultAssigneeId,
      slaFirstResponseMinutes: next.slaFirstResponseMinutes,
      slaEscalationMinutes: next.slaEscalationMinutes,
      escalationUserIds: next.escalationUserIds,
      openingHours: next.openingHours,
      autoDraft: next.autoDraft,
      outsideHoursAckEnabled: next.outsideHoursAckEnabled,
      outsideHoursAckText: next.outsideHoursAckText,
      faqs: next.faqs,
      emergencyPhone: next.emergencyPhone,
      addressText: next.addressText,
      emailFallback: next.emailFallback,
      portalFallback: next.portalFallback,
    };
    const existing = before.createdAt.getTime() !== 0;
    const [row] = existing
      ? await ctx.tx
          .update(messagingSettings)
          .set(values)
          .where(eq(messagingSettings.id, before.id))
          .returning()
      : await ctx.tx
          .insert(messagingSettings)
          .values({ id: newId(), organizationId: orgId, clinicId, ...values })
          .returning();
    await ctx.audit({
      action: 'messaging.settings.update',
      targetType: 'messaging_settings',
      targetId: row!.id,
      before: existing
        ? Object.fromEntries(Object.keys(input).map((k) => [k, (before as Record<string, unknown>)[k]]))
        : null,
      after: input,
    });
    return settingsOut(ctx, row!);
  },
});

// ── Channel ──────────────────────────────────────────────────────────────────────
const zChannel = z.object({
  mode: z.enum(['platform', 'own']).nullable(),
  status: z.enum(['pending', 'connected', 'disconnected', 'error']).nullable(),
  displayPhoneNumber: z.string().nullable(),
  verifiedName: z.string().nullable(),
  qualityRating: z.string().nullable(),
  messagingLimit: z.string().nullable(),
  routingCode: z.string().nullable(),
  /** Platform mode: the wa.me link patients use to reach this clinic on the shared number. */
  startLink: z.string().nullable(),
  candidateNumbers: z.array(z.object({ id: z.string(), display: z.string(), name: z.string().nullable() })),
  connectedAt: zIso().nullable(),
  lastError: z.string().nullable(),
  platformAvailable: z.boolean(),
  embeddedSignupAvailable: z.boolean(),
});

function channelOut(a: AccountRow | null) {
  const cfg = whatsAppConfig();
  const platformDigits = cfg.platform?.displayPhoneNumber?.replace(/\D/g, '') ?? null;
  return {
    mode: a?.mode ?? null,
    status: a?.status ?? null,
    displayPhoneNumber:
      a?.mode === 'platform' ? (cfg.platform?.displayPhoneNumber ?? null) : (a?.displayPhoneNumber ?? null),
    verifiedName: a?.verifiedName ?? null,
    qualityRating: a?.qualityRating ?? null,
    messagingLimit: a?.messagingLimit ?? null,
    routingCode: a?.routingCode ?? null,
    startLink:
      a?.mode === 'platform' && a.routingCode && platformDigits
        ? `https://wa.me/${platformDigits}?text=${encodeURIComponent(`${a.routingCode} Olá!`)}`
        : null,
    candidateNumbers: a?.candidateNumbers ?? [],
    connectedAt: isoOrNull(a?.connectedAt),
    lastError: a?.lastError ?? null,
    platformAvailable: !!cfg.platform,
    embeddedSignupAvailable: !!(cfg.appId && cfg.appSecret && cfg.configId),
  };
}

export const getChannel = defineAction({
  id: 'messaging.channel.get',
  method: 'GET',
  path: '/messaging/channel',
  summary: S('Canal de WhatsApp da unidade', 'The unit’s WhatsApp channel', 'Canal de WhatsApp de la unidad'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'messaging.settings.read',
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: zChannel,
  handler: async (ctx) => channelOut(await clinicAccount(ctx.tx, ctx.tenant.clinicId!)),
});

/** Channels are configured at the organization level for a unit. */
const channelScope = (_i: unknown, ctx: Pick<ActionContext, 'tenant'>): ScopeTarget => ({
  kind: 'organization',
  orgId: ctx.tenant.orgId as string,
});

async function upsertAccount(
  ctx: ActionContext,
  values: Partial<typeof whatsappAccounts.$inferInsert> & { mode: 'platform' | 'own' },
) {
  const existing = await clinicAccount(ctx.tx, ctx.tenant.clinicId!);
  if (existing) {
    const [row] = await ctx.tx
      .update(whatsappAccounts)
      .set(values)
      .where(eq(whatsappAccounts.id, existing.id))
      .returning();
    return { before: existing, row: row! };
  }
  const [row] = await ctx.tx
    .insert(whatsappAccounts)
    .values({ id: newId(), organizationId: orgOf(ctx), clinicId: ctx.tenant.clinicId!, ...values })
    .returning();
  return { before: null, row: row! };
}

export const usePlatformNumber = defineAction({
  id: 'messaging.channel.use_platform',
  method: 'POST',
  path: '/messaging/channel/platform',
  summary: S(
    'Usar o número de WhatsApp da plataforma (cobrado por mensagem)',
    'Use the platform’s WhatsApp number (billed per message)',
    'Usar el número de WhatsApp de la plataforma (cobrado por mensaje)',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'messaging.channel.manage',
  scope: channelScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({}),
  output: zChannel,
  handler: async (ctx) => {
    const actor = requireActor(ctx);
    if (!whatsAppConfig().platform)
      throw new AppError('channel_not_connected', { details: { reason: 'platform_number_not_configured' } });
    const [clinic] = await ctx.tx
      .select({ name: clinics.name })
      .from(clinics)
      .where(eq(clinics.id, ctx.tenant.clinicId!));
    const stem =
      fold(clinic?.name ?? 'clinica')
        .replace(/[^a-z0-9]/g, '')
        .toUpperCase()
        .slice(0, 8) || 'CLINICA';
    const current = await clinicAccount(ctx.tx, ctx.tenant.clinicId!);
    const code =
      current?.routingCode ?? `${stem}-${randomBytes(3).toString('hex').toUpperCase().slice(0, 4)}`;
    const { before, row } = await upsertAccount(ctx, {
      mode: 'platform',
      status: 'connected',
      routingCode: code,
      wabaId: null,
      phoneNumberId: null,
      accessTokenCiphertext: null,
      registrationPinCiphertext: null,
      candidateNumbers: [],
      connectedBy: actor.userId,
      connectedAt: ctx.services.now(),
      disconnectedAt: null,
      lastError: null,
    });
    await ctx.audit({
      action: 'messaging.channel.use_platform',
      targetType: 'whatsapp_account',
      targetId: row.id,
      before: before ? { mode: before.mode, status: before.status } : null,
      after: { mode: 'platform', routingCode: code },
    });
    return channelOut(row);
  },
});

// Embedded Signup: OAuth dialog → code → business token → WABA → number → register → subscribe.
const redirectUri = (ctx: ActionContext) =>
  new URL('/mensagens/canal/meta', ctx.services.config.appUrl).toString();

function signState(ctx: ActionContext, payload: Record<string, string | number>): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${createHmac('sha256', ctx.services.config.secretKey).update(`wa-signup:${body}`).digest('base64url')}`;
}

function readState(ctx: ActionContext, state: string): { o: string; c: string; u: string; e: number } {
  const [body = '', sig = ''] = state.split('.');
  const expected = createHmac('sha256', ctx.services.config.secretKey).update(`wa-signup:${body}`).digest();
  const given = Buffer.from(sig, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected))
    throw new AppError('token_invalid');
  const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as {
    o: string;
    c: string;
    u: string;
    e: number;
  };
  if (p.e < ctx.services.now().getTime()) throw new AppError('link_expired');
  return p;
}

export const startEmbeddedSignup = defineAction({
  id: 'messaging.channel.signup_start',
  method: 'POST',
  path: '/messaging/channel/embedded-signup',
  summary: S(
    'Conectar o número próprio da clínica (Meta)',
    'Connect the clinic’s own number (Meta)',
    'Conectar el número propio de la clínica (Meta)',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'messaging.channel.manage',
  scope: channelScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({}),
  output: z.object({ url: z.string(), expiresAt: zIso() }),
  handler: (ctx) => {
    const actor = requireActor(ctx);
    const cfg = whatsAppConfig();
    if (!cfg.appId || !cfg.appSecret || !cfg.configId)
      throw new AppError('channel_not_connected', { details: { reason: 'embedded_signup_not_configured' } });
    const expires = new Date(ctx.services.now().getTime() + 30 * 60_000);
    const state = signState(ctx, {
      o: orgOf(ctx),
      c: ctx.tenant.clinicId!,
      u: actor.userId,
      e: expires.getTime(),
      n: randomBytes(8).toString('hex'),
    });
    const url = new URL(`https://www.facebook.com/${cfg.apiVersion}/dialog/oauth`);
    url.searchParams.set('client_id', cfg.appId);
    url.searchParams.set('config_id', cfg.configId);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('override_default_response_type', 'true');
    url.searchParams.set('redirect_uri', redirectUri(ctx));
    url.searchParams.set('state', state);
    url.searchParams.set('extras', JSON.stringify({ setup: {}, featureType: '', sessionInfoVersion: '3' }));
    return Promise.resolve({ url: url.toString(), expiresAt: iso(expires) });
  },
});

async function connectNumber(ctx: ActionContext, account: AccountRow, token: string, phoneNumberId: string) {
  const client = new GraphClient(whatsAppConfig(), token);
  const numbers = await client.phoneNumbers(account.wabaId!);
  const n = numbers.find((x) => x.id === phoneNumberId);
  if (!n) throw new AppError('validation_failed', { details: { fields: { phoneNumberId: 'unknown' } } });
  const pin = String(randomInt(0, 1_000_000)).padStart(6, '0');
  await client.registerNumber(phoneNumberId, pin);
  await client.subscribeApp(account.wabaId!);
  const now = ctx.services.now();
  const [row] = await ctx.tx
    .update(whatsappAccounts)
    .set({
      status: 'connected',
      phoneNumberId,
      displayPhoneNumber: n.display_phone_number,
      verifiedName: n.verified_name ?? null,
      qualityRating: n.quality_rating ?? null,
      messagingLimit: n.messaging_limit_tier ?? null,
      registrationPinCiphertext: seal(ctx.services, 'whatsapp_accounts', 'registration_pin', account.id, pin),
      registeredAt: now,
      subscribedAt: now,
      connectedAt: now,
      candidateNumbers: [],
      lastError: null,
      lastSyncedAt: now,
    })
    .where(eq(whatsappAccounts.id, account.id))
    .returning();
  return row!;
}

const graphError = (error: unknown) =>
  error instanceof GraphApiError
    ? new AppError('provider_error', {
        details: { provider: 'whatsapp', reason: error.reason, code: error.code },
      })
    : error;

export const completeEmbeddedSignup = defineAction({
  id: 'messaging.channel.signup_complete',
  method: 'POST',
  path: '/messaging/channel/embedded-signup/complete',
  summary: S(
    'Concluir a conexão do número próprio',
    'Finish connecting the own number',
    'Finalizar la conexión del número propio',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'messaging.channel.manage',
  scope: channelScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ code: z.string().min(4).max(2000), state: z.string().min(10).max(2000) }),
  output: zChannel,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const st = readState(ctx, input.state);
    if (st.o !== orgOf(ctx) || st.c !== ctx.tenant.clinicId || st.u !== actor.userId)
      throw new AppError('token_invalid');
    const cfg = whatsAppConfig();
    try {
      const app = new GraphClient(cfg, null);
      const exchanged = await app.exchangeCode(input.code, redirectUri(ctx));
      const wabaIds = await app.grantedWabaIds(exchanged.access_token);
      if (wabaIds.length === 0)
        throw new AppError('validation_failed', {
          details: { fields: { code: 'no_whatsapp_business_account' } },
        });
      const wabaId = wabaIds[0]!;
      const numbers = await new GraphClient(cfg, exchanged.access_token).phoneNumbers(wabaId);
      if (numbers.length === 0)
        throw new AppError('validation_failed', { details: { fields: { code: 'no_phone_number' } } });
      const id = (await clinicAccount(ctx.tx, ctx.tenant.clinicId))?.id ?? newId();
      const { before, row } = await upsertAccount(ctx, {
        id,
        mode: 'own',
        status: 'pending',
        wabaId,
        routingCode: null,
        accessTokenCiphertext: seal(
          ctx.services,
          'whatsapp_accounts',
          'access_token',
          id,
          exchanged.access_token,
        ),
        tokenExpiresAt: exchanged.expires_in
          ? new Date(ctx.services.now().getTime() + exchanged.expires_in * 1000)
          : null,
        candidateNumbers: numbers.map((n) => ({
          id: n.id,
          display: n.display_phone_number,
          name: n.verified_name ?? null,
        })),
        connectedBy: actor.userId,
        disconnectedAt: null,
        lastError: null,
      } as never);
      const out =
        numbers.length === 1 ? await connectNumber(ctx, row, exchanged.access_token, numbers[0]!.id) : row;
      await ctx.audit({
        action: 'messaging.channel.signup_complete',
        targetType: 'whatsapp_account',
        targetId: out.id,
        before: before
          ? { mode: before.mode, status: before.status, phoneNumberId: before.phoneNumberId }
          : null,
        after: { mode: 'own', status: out.status, wabaId, phoneNumberId: out.phoneNumberId },
      });
      return channelOut(out);
    } catch (error) {
      throw graphError(error);
    }
  },
});

export const selectNumber = defineAction({
  id: 'messaging.channel.select_number',
  method: 'POST',
  path: '/messaging/channel/number',
  summary: S('Escolher o número a conectar', 'Choose the number to connect', 'Elegir el número a conectar'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'messaging.channel.manage',
  scope: channelScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ phoneNumberId: z.string().regex(/^\d{5,30}$/) }),
  output: zChannel,
  handler: async (ctx, input) => {
    const account = await clinicAccount(ctx.tx, ctx.tenant.clinicId!);
    if (!account || account.mode !== 'own' || account.status !== 'pending' || !account.accessTokenCiphertext)
      throw new AppError('invalid_state', { details: { reason: 'no_pending_signup' } });
    if (!account.candidateNumbers.some((n) => n.id === input.phoneNumberId))
      throw new AppError('validation_failed', { details: { fields: { phoneNumberId: 'unknown' } } });
    try {
      const token = (await open(
        ctx.services,
        'whatsapp_accounts',
        'access_token',
        account.id,
        account.accessTokenCiphertext,
      ))!;
      const row = await connectNumber(ctx, account, token, input.phoneNumberId);
      return channelOut(row);
    } catch (error) {
      throw graphError(error);
    }
  },
});

export const disconnectChannel = defineAction({
  id: 'messaging.channel.disconnect',
  method: 'POST',
  path: '/messaging/channel/disconnect',
  summary: S(
    'Desconectar o WhatsApp da unidade',
    'Disconnect the unit’s WhatsApp',
    'Desconectar el WhatsApp de la unidad',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'messaging.channel.manage',
  scope: channelScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ reason: z.string().trim().min(3).max(300) }),
  output: zChannel,
  handler: async (ctx, input) => {
    const account = await clinicAccount(ctx.tx, ctx.tenant.clinicId!);
    if (!account || account.status === 'disconnected')
      throw new AppError('invalid_state', { details: { reason: 'not_connected' } });
    if (account.mode === 'own' && account.wabaId && account.accessTokenCiphertext) {
      const token = await open(
        ctx.services,
        'whatsapp_accounts',
        'access_token',
        account.id,
        account.accessTokenCiphertext,
      );
      await new GraphClient(whatsAppConfig(), token).unsubscribeApp(account.wabaId).catch(() => undefined);
    }
    // Secrets are truly deleted (law 3 exception); the record stays.
    const [row] = await ctx.tx
      .update(whatsappAccounts)
      .set({
        status: 'disconnected',
        disconnectedAt: ctx.services.now(),
        accessTokenCiphertext: null,
        registrationPinCiphertext: null,
        lastError: null,
      })
      .where(eq(whatsappAccounts.id, account.id))
      .returning();
    await ctx.audit({
      action: 'messaging.channel.disconnect',
      targetType: 'whatsapp_account',
      targetId: account.id,
      reason: input.reason,
      before: { mode: account.mode, status: account.status },
    });
    return channelOut(row!);
  },
});

// ── Templates ────────────────────────────────────────────────────────────────────
const zTemplate = z.object({
  id: zId(),
  key: z.string(),
  name: z.string(),
  language: z.string(),
  category: z.enum(['marketing', 'utility', 'authentication']),
  bodyText: z.string(),
  headerText: z.string().nullable(),
  footerText: z.string().nullable(),
  paramCount: z.number().int(),
  status: z.enum(['draft', 'pending', 'approved', 'rejected', 'paused', 'disabled']),
  rejectionReason: z.string().nullable(),
  owner: z.enum(['platform', 'clinic']),
  updatedAt: zIso(),
});
const tplOut = (t: typeof whatsappTemplates.$inferSelect) => ({
  id: t.id,
  key: t.key,
  name: t.name,
  language: t.language,
  category: t.category,
  bodyText: t.bodyText,
  headerText: t.headerText,
  footerText: t.footerText,
  paramCount: t.paramCount,
  status: t.status,
  rejectionReason: t.rejectionReason,
  owner: t.whatsappAccountId ? ('clinic' as const) : ('platform' as const),
  updatedAt: iso(t.updatedAt),
});

/** Templates belong to the unit's own number, or (no organization header) to the platform number. */
const templateScope = (_i: unknown, ctx: Pick<ActionContext, 'tenant'>): ScopeTarget =>
  ctx.tenant.orgId ? unitScope(_i, ctx) : { kind: 'platform' };

async function templateOwner(
  ctx: ActionContext,
): Promise<{ account: AccountRow | null; wabaId: string | null; token: string | null }> {
  if (!ctx.tenant.orgId) {
    const p = whatsAppConfig().platform;
    return { account: null, wabaId: p?.wabaId ?? null, token: p?.accessToken ?? null };
  }
  if (!ctx.tenant.clinicId) throw new AppError('tenant_invalid', { details: { header: 'X-Clinic-Id' } });
  const account = await clinicAccount(ctx.tx, ctx.tenant.clinicId);
  if (!account || account.mode !== 'own')
    throw new AppError('channel_not_connected', { details: { reason: 'own_number_required' } });
  const token = account.accessTokenCiphertext
    ? await open(ctx.services, 'whatsapp_accounts', 'access_token', account.id, account.accessTokenCiphertext)
    : null;
  return { account, wabaId: account.wabaId, token };
}

export const listTemplates = defineAction({
  id: 'messaging.templates.list',
  method: 'GET',
  path: '/messaging/templates',
  summary: S(
    'Modelos de mensagem do WhatsApp',
    'WhatsApp message templates',
    'Plantillas de mensajes de WhatsApp',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'messaging.conversation.read',
  scope: (_i, ctx) =>
    ctx.tenant.orgId
      ? {
          kind: 'own',
          orgId: ctx.tenant.orgId,
          clinicId: ctx.tenant.clinicId,
          ownerUserId: ctx.actor?.userId ?? '',
        }
      : { kind: 'platform' },
  audit: 'none',
  ai: 'read',
  input: z.object({
    status: z.enum(['draft', 'pending', 'approved', 'rejected', 'paused', 'disabled']).optional(),
  }),
  output: z.object({ items: z.array(zTemplate) }),
  handler: async (ctx, input) => {
    const account = ctx.tenant.clinicId ? await clinicAccount(ctx.tx, ctx.tenant.clinicId) : null;
    const owner =
      !ctx.tenant.orgId || account?.mode === 'platform'
        ? isNull(whatsappTemplates.whatsappAccountId)
        : account
          ? eq(whatsappTemplates.whatsappAccountId, account.id)
          : sql`false`;
    const rows = await ctx.tx
      .select()
      .from(whatsappTemplates)
      .where(
        and(
          owner,
          isNull(whatsappTemplates.deletedAt),
          input.status ? eq(whatsappTemplates.status, input.status) : undefined,
        ),
      )
      .orderBy(whatsappTemplates.key, whatsappTemplates.language);
    return { items: rows.map(tplOut) };
  },
});

const paramCountOf = (body: string) =>
  Math.max(0, ...[...body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1])));

export const createTemplate = defineAction({
  id: 'messaging.templates.create',
  method: 'POST',
  path: '/messaging/templates',
  summary: S('Criar modelo de mensagem', 'Create a message template', 'Crear plantilla de mensaje'),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'messaging.template.manage',
  scope: templateScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    key: z.string().regex(/^[a-z][a-z0-9_]{1,60}$/),
    name: z.string().regex(/^[a-z0-9_]{1,512}$/),
    language: z.string().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/),
    category: z.enum(['marketing', 'utility', 'authentication']),
    bodyText: z.string().trim().min(1).max(1024),
    headerText: z.string().trim().max(60).nullish(),
    footerText: z.string().trim().max(60).nullish(),
    buttons: z
      .array(
        z.object({ type: z.enum(['QUICK_REPLY', 'URL']), text: z.string().max(25), url: z.url().optional() }),
      )
      .max(3)
      .default([]),
    submit: z.boolean().default(false),
  }),
  output: zTemplate,
  handler: async (ctx, input) => {
    const owner = await templateOwner(ctx);
    const n = paramCountOf(input.bodyText);
    const id = newId();
    const [row] = await ctx.tx
      .insert(whatsappTemplates)
      .values({
        id,
        organizationId: owner.account?.organizationId ?? null,
        whatsappAccountId: owner.account?.id ?? null,
        key: input.key,
        name: input.name,
        language: input.language,
        category: input.category,
        bodyText: input.bodyText,
        headerText: input.headerText ?? null,
        footerText: input.footerText ?? null,
        buttons: input.buttons,
        paramCount: n,
      })
      .returning();
    const out = input.submit ? await submit(ctx, row!, owner) : row!;
    return tplOut(out);
  },
});

async function submit(
  ctx: ActionContext,
  t: typeof whatsappTemplates.$inferSelect,
  owner: Awaited<ReturnType<typeof templateOwner>>,
) {
  if (!owner.wabaId || !owner.token)
    throw new AppError('channel_not_connected', { details: { reason: 'no_business_account' } });
  const components: unknown[] = [];
  if (t.headerText) components.push({ type: 'HEADER', format: 'TEXT', text: t.headerText });
  components.push({
    type: 'BODY',
    text: t.bodyText,
    ...(t.paramCount
      ? { example: { body_text: [Array.from({ length: t.paramCount }, (_, i) => `exemplo ${i + 1}`)] } }
      : {}),
  });
  if (t.footerText) components.push({ type: 'FOOTER', text: t.footerText });
  if (t.buttons.length)
    components.push({
      type: 'BUTTONS',
      buttons: t.buttons.map((b) =>
        b.type === 'URL' ? { type: 'URL', text: b.text, url: b.url } : { type: 'QUICK_REPLY', text: b.text },
      ),
    });
  try {
    const r = await new GraphClient(whatsAppConfig(), owner.token).createTemplate(owner.wabaId, {
      name: t.name,
      language: t.language,
      category: t.category,
      components,
    });
    const status =
      (
        { APPROVED: 'approved', REJECTED: 'rejected', PENDING: 'pending' } as Record<
          string,
          'approved' | 'rejected' | 'pending'
        >
      )[r.status] ?? 'pending';
    const [row] = await ctx.tx
      .update(whatsappTemplates)
      .set({
        status,
        metaTemplateId: r.id,
        submittedAt: ctx.services.now(),
        approvedAt: status === 'approved' ? ctx.services.now() : null,
        rejectionReason: null,
      })
      .where(eq(whatsappTemplates.id, t.id))
      .returning();
    await ctx.audit({
      action: 'messaging.templates.submit',
      targetType: 'whatsapp_template',
      targetId: t.id,
      after: { status, metaTemplateId: r.id },
    });
    return row!;
  } catch (error) {
    throw graphError(error);
  }
}

async function loadTemplate(ctx: ActionContext, id: string) {
  const owner = await templateOwner(ctx);
  const [t] = await ctx.tx
    .select()
    .from(whatsappTemplates)
    .where(and(eq(whatsappTemplates.id, id), isNull(whatsappTemplates.deletedAt)));
  if (!t || (t.whatsappAccountId ?? null) !== (owner.account?.id ?? null))
    throw new AppError('not_found', { details: { resource: 'template' } });
  return { t, owner };
}

export const submitTemplate = defineAction({
  id: 'messaging.templates.submit',
  method: 'POST',
  path: '/messaging/templates/{templateId}/submit',
  summary: S(
    'Enviar modelo para aprovação da Meta',
    'Submit the template to Meta for approval',
    'Enviar la plantilla a Meta para aprobación',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'messaging.template.manage',
  scope: templateScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ templateId: zId() }),
  output: zTemplate,
  handler: async (ctx, input) => {
    const { t, owner } = await loadTemplate(ctx, input.templateId);
    if (!['draft', 'rejected'].includes(t.status))
      throw new AppError('invalid_state', { details: { status: t.status } });
    return tplOut(await submit(ctx, t, owner));
  },
});

export const archiveTemplate = defineAction({
  id: 'messaging.templates.archive',
  method: 'POST',
  path: '/messaging/templates/{templateId}/archive',
  summary: S('Arquivar modelo de mensagem', 'Archive a message template', 'Archivar plantilla de mensaje'),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'messaging.template.manage',
  scope: templateScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ templateId: zId(), reason: z.string().trim().min(3).max(300) }),
  output: zTemplate,
  handler: async (ctx, input) => {
    const { t } = await loadTemplate(ctx, input.templateId);
    const [row] = await ctx.tx
      .update(whatsappTemplates)
      .set({ deletedAt: ctx.services.now(), deletedBy: ctx.actor?.userId ?? null, deletionReason: input.reason })
      .where(eq(whatsappTemplates.id, t.id))
      .returning();
    return tplOut(row!);
  },
});

export const syncTemplates = defineAction({
  id: 'messaging.templates.sync',
  method: 'POST',
  path: '/messaging/templates/sync',
  summary: S('Sincronizar modelos com a Meta', 'Sync templates with Meta', 'Sincronizar plantillas con Meta'),
  tags: TAGS,
  auth: 'session',
  tenant: 'optional',
  permission: 'messaging.template.manage',
  scope: templateScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({}),
  output: z.object({ items: z.array(zTemplate), updated: z.number().int(), created: z.number().int() }),
  handler: async (ctx) => {
    const owner = await templateOwner(ctx);
    if (!owner.wabaId || !owner.token)
      throw new AppError('channel_not_connected', { details: { reason: 'no_business_account' } });
    let remote;
    try {
      remote = await new GraphClient(whatsAppConfig(), owner.token).listTemplates(owner.wabaId);
    } catch (error) {
      throw graphError(error);
    }
    const ownerCond = owner.account
      ? eq(whatsappTemplates.whatsappAccountId, owner.account.id)
      : isNull(whatsappTemplates.whatsappAccountId);
    const local = await ctx.tx
      .select()
      .from(whatsappTemplates)
      .where(and(ownerCond, isNull(whatsappTemplates.deletedAt)));
    let updated = 0;
    let created = 0;
    const now = ctx.services.now();
    for (const r of remote) {
      const status =
        (
          {
            APPROVED: 'approved',
            REJECTED: 'rejected',
            PENDING: 'pending',
            PAUSED: 'paused',
            DISABLED: 'disabled',
          } as Record<string, 'approved' | 'rejected' | 'pending' | 'paused' | 'disabled'>
        )[r.status] ?? 'pending';
      const category = (r.category.toLowerCase() as 'marketing' | 'utility' | 'authentication') ?? 'utility';
      const body = r.components?.find((c) => c.type === 'BODY')?.text ?? '';
      const l = local.find(
        (x) => x.metaTemplateId === r.id || (x.name === r.name && x.language === r.language),
      );
      if (l) {
        await ctx.tx
          .update(whatsappTemplates)
          .set({
            status,
            category,
            metaTemplateId: r.id,
            rejectionReason: r.rejected_reason && r.rejected_reason !== 'NONE' ? r.rejected_reason : null,
            quality: r.quality_score?.score ?? null,
            lastSyncedAt: now,
            ...(body ? { bodyText: body, paramCount: paramCountOf(body) } : {}),
            ...(status === 'approved' && !l.approvedAt ? { approvedAt: now } : {}),
          })
          .where(eq(whatsappTemplates.id, l.id));
        updated++;
      } else if (body && ['marketing', 'utility', 'authentication'].includes(category)) {
        await ctx.tx.insert(whatsappTemplates).values({
          id: newId(),
          organizationId: owner.account?.organizationId ?? null,
          whatsappAccountId: owner.account?.id ?? null,
          key: r.name.replace(/[^a-z0-9_]/g, '_').replace(/^[^a-z]+/, 't_') || 'template',
          name: r.name,
          language: r.language,
          category,
          bodyText: body.slice(0, 1024),
          headerText: r.components?.find((c) => c.type === 'HEADER' && c.format === 'TEXT')?.text ?? null,
          footerText: r.components?.find((c) => c.type === 'FOOTER')?.text ?? null,
          paramCount: paramCountOf(body),
          status,
          metaTemplateId: r.id,
          approvedAt: status === 'approved' ? now : null,
          lastSyncedAt: now,
        });
        created++;
      }
    }
    if (owner.account)
      await ctx.tx
        .update(whatsappAccounts)
        .set({ lastSyncedAt: now })
        .where(eq(whatsappAccounts.id, owner.account.id));
    const rows = await ctx.tx
      .select()
      .from(whatsappTemplates)
      .where(and(ownerCond, isNull(whatsappTemplates.deletedAt)))
      .orderBy(whatsappTemplates.key);
    return { items: rows.map(tplOut), updated, created };
  },
});

// ── The platform number's messages without a clinic ───────────────────────────────
const zUnrouted = z.object({
  id: zId(),
  phoneHint: z.string().nullable(),
  profileName: z.string().nullable(),
  text: z.string().nullable(),
  receivedAt: zIso(),
});

export const listUnrouted = defineAction({
  id: 'messaging.unrouted.list',
  method: 'GET',
  path: '/messaging/unrouted',
  summary: S(
    'Mensagens do número da plataforma sem clínica',
    'Platform-number messages without a clinic',
    'Mensajes del número de la plataforma sin clínica',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'none',
  permission: 'messaging.unrouted.manage',
  audit: 'read',
  ai: 'never',
  input: z.object({ ...zPageInput }),
  output: z.object({ items: z.array(zUnrouted), nextCursor: z.string().nullable() }),
  handler: async (ctx, input) => {
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const rows = await ctx.tx
      .select()
      .from(whatsappUnroutedMessages)
      .where(
        and(
          isNull(whatsappUnroutedMessages.routedAt),
          isNull(whatsappUnroutedMessages.deletedAt),
          cursor
            ? sql`(${whatsappUnroutedMessages.receivedAt}, ${whatsappUnroutedMessages.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)`
            : undefined,
        ),
      )
      .orderBy(desc(whatsappUnroutedMessages.receivedAt), desc(whatsappUnroutedMessages.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const items = [];
    for (const r of page) {
      const payload = JSON.parse(
        (await open(ctx.services, 'whatsapp_unrouted_messages', 'payload', r.id, r.payloadCiphertext))!,
      ) as { text?: { body?: string }; type?: string };
      items.push({
        id: r.id,
        phoneHint: r.phoneHint,
        profileName: await open(
          ctx.services,
          'whatsapp_unrouted_messages',
          'profile_name',
          r.id,
          r.profileNameCiphertext,
        ),
        text: payload.text?.body ?? (payload.type ? `[${payload.type}]` : null),
        receivedAt: iso(r.receivedAt),
      });
    }
    const last = page[page.length - 1];
    return {
      items,
      nextCursor: rows.length > limit && last ? encodeCursor([iso(last.receivedAt), last.id]) : null,
    };
  },
});

export const routeUnroutedAction = defineAction({
  id: 'messaging.unrouted.route',
  method: 'POST',
  path: '/messaging/unrouted/{unroutedId}/route',
  summary: S(
    'Encaminhar a mensagem para uma clínica',
    'Route the message to a clinic',
    'Encaminar el mensaje a una clínica',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'none',
  permission: 'messaging.unrouted.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ unroutedId: zId(), clinicId: zId() }),
  output: z.object({ conversationId: zId() }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const out = await routeUnrouted(dbCtx(ctx), input.unroutedId, input.clinicId, actor.userId);
    await ctx.audit({
      action: 'messaging.unrouted.route',
      targetType: 'whatsapp_unrouted_message',
      targetId: input.unroutedId,
      after: { clinicId: input.clinicId, conversationId: out.conversationId },
    });
    return out;
  },
});

export const unroutedToTicketAction = defineAction({
  id: 'messaging.unrouted.to_support_ticket',
  method: 'POST',
  path: '/messaging/unrouted/{unroutedId}/support-ticket',
  summary: S(
    'Transformar a mensagem em chamado de suporte da plataforma',
    'Turn the message into a platform support ticket',
    'Convertir el mensaje en una solicitud de soporte de la plataforma',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'none',
  permission: 'messaging.unrouted.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ unroutedId: zId(), organizationId: zId().nullable().default(null) }),
  output: z.object({ ticketId: zId(), number: z.number().int() }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const out = await unroutedToSupportTicket(dbCtx(ctx), input.unroutedId, input.organizationId, actor.userId);
    await ctx.audit({
      action: 'messaging.unrouted.to_support_ticket',
      targetType: 'whatsapp_unrouted_message',
      targetId: input.unroutedId,
      after: { organizationId: input.organizationId, ticketId: out.ticketId },
    });
    return out;
  },
});
