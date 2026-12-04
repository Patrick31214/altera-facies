import { and, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import {
  conversations,
  messages,
  messagingContacts,
  patients,
  storedObjects,
  whatsappAccounts,
  whatsappTemplates,
  withContext,
  type TemplateCategory,
} from '@af/db';
import type { Services } from '../../actions/types';
import { AppError, isAppError } from '../../errors';
import { notify } from '../../platform/notifications';
import { patientNotifier } from '../../platform/patient-notifier';
import {
  registerPatientMessenger,
  type MessagePurpose,
  type PatientMessage,
  type SentMessage,
} from '../../platform/patient-messenger';
import { hasConsent } from '../clinical/patients';
import { GraphApiError, GraphClient, whatsAppConfig, type OutboundPayload } from './graph';
import { readStoredObject, whatsappMediaType } from './media';
import { CHANNEL_ISSUE } from './notify';
import {
  appendMessage,
  clinicAccount,
  clinicInfo,
  contactForPatient,
  conversationFor,
  holders,
  loadSettings,
  messageBody,
  open,
  patientEmail,
  publishConversation,
  runSystem,
  waIdFromE164,
  type AccountRow,
  type ContactRow,
  type ConversationRow,
  type DbCtx,
  type MessageRow,
} from './store';

/**
 * Outbound messages. Every send is decided here, inside the caller's transaction:
 * consent for the purpose, the contact's opt-out, WhatsApp's 24-hour customer service window
 * (outside it only approved templates), the clinic's channel (its own number, or the platform's
 * shared number — billed to the clinic per message, so the Founder's kill switch and limits are
 * checked before and the spend ledger records it after), a per-conversation rate limit, and the
 * e-mail / portal-inbox fallbacks. The message is stored first; the worker delivers it (job
 * `messaging.send`) with retries; delivery statuses arrive by webhook.
 */
export const SEND_JOB = 'messaging.send';
export const WINDOW_MS = 24 * 3_600_000;
const BURST_PER_MINUTE = 20;

const CONSENT_FOR: Partial<Record<MessagePurpose, string>> = {
  care_followup: 'care_followup',
  media: 'media_sharing',
  campaign: 'marketing',
  beauty_plan: 'messaging',
  appointment: 'messaging',
  document: 'messaging',
  passport: 'messaging',
};

export const windowOpen = (contact: Pick<ContactRow, 'lastInboundAt'>, now: Date) =>
  !!contact.lastInboundAt && now.getTime() - contact.lastInboundAt.getTime() < WINDOW_MS;

export type Sender =
  | {
      readonly kind: 'own';
      readonly account: AccountRow;
      readonly phoneNumberId: string;
      readonly token: string;
    }
  | {
      readonly kind: 'platform';
      readonly account: AccountRow | null;
      readonly phoneNumberId: string;
      readonly token: string;
    };

/** Who sends WhatsApp for a clinic right now (null = no connected channel). */
export async function senderFor(services: Services, account: AccountRow | null): Promise<Sender | null> {
  if (!account || account.status !== 'connected') return null;
  if (account.mode === 'own') {
    if (!account.phoneNumberId || !account.accessTokenCiphertext) return null;
    const token = await open(
      services,
      'whatsapp_accounts',
      'access_token',
      account.id,
      account.accessTokenCiphertext,
    );
    return token ? { kind: 'own', account, phoneNumberId: account.phoneNumberId, token } : null;
  }
  const platform = whatsAppConfig().platform;
  return platform
    ? { kind: 'platform', account, phoneNumberId: platform.phoneNumberId, token: platform.accessToken }
    : null;
}

export const meterFor = (category: TemplateCategory | null) => `whatsapp.message.${category ?? 'service'}`;

export interface OutboundRequest {
  readonly conversation: ConversationRow;
  readonly contact: ContactRow;
  readonly text: string | null;
  readonly template?: { readonly key: string; readonly params: readonly string[] } | null;
  readonly mediaObjectId?: string | null;
  readonly authorType: 'user' | 'auto_rule' | 'care_ai' | 'system';
  readonly authorUserId: string | null;
  readonly purpose: MessagePurpose;
  readonly source?: { readonly type: string; readonly id: string } | null;
  readonly preferredChannel?: 'whatsapp' | 'email' | 'portal' | null;
  /** Inbox replies: report why WhatsApp cannot send instead of falling back. */
  readonly strict?: boolean;
  readonly autoRule?: string | null;
  readonly replyTo?: string | null;
  readonly portalLink?: string | null;
  /** Whether this outbound answers the contact (clears the unanswered timer). */
  readonly answers?: boolean;
}

export async function approvedTemplate(c: Pick<DbCtx, 'tx'>, sender: Sender, key: string, locale: string) {
  const lang = locale.replace('-', '_');
  const base = lang.split('_')[0]!;
  const owner =
    sender.kind === 'own'
      ? eq(whatsappTemplates.whatsappAccountId, sender.account.id)
      : isNull(whatsappTemplates.whatsappAccountId);
  const rows = await c.tx
    .select()
    .from(whatsappTemplates)
    .where(
      and(
        owner,
        eq(whatsappTemplates.key, key),
        eq(whatsappTemplates.status, 'approved'),
        isNull(whatsappTemplates.deletedAt),
      ),
    );
  return (
    rows.find((t) => t.language === lang) ??
    rows.find((t) => t.language === base) ??
    rows.find((t) => t.language.startsWith(base)) ??
    rows[0] ??
    null
  );
}

async function mediaRow(c: Pick<DbCtx, 'tx'>, orgId: string, objectId: string) {
  const [o] = await c.tx
    .select()
    .from(storedObjects)
    .where(
      and(
        eq(storedObjects.id, objectId),
        eq(storedObjects.organizationId, orgId),
        isNull(storedObjects.deletedAt),
      ),
    );
  if (!o) throw new AppError('not_found', { details: { resource: 'file' } });
  if (o.status === 'processing') throw new AppError('file_not_ready');
  if (o.status !== 'available') throw new AppError('file_rejected', { details: { status: o.status } });
  return o;
}

/** Stores an outbound message and schedules its delivery. Throws when nothing can carry it. */
export async function queueOutbound(
  c: DbCtx,
  req: OutboundRequest,
): Promise<{ message: MessageRow; channel: 'whatsapp' | 'email' | 'portal' }> {
  const { conversation: conv, contact } = req;
  // Portal conversations (patients without WhatsApp) are answered in the portal inbox.
  if (!req.preferredChannel && conv.channel === 'portal' && contact.patientId)
    req = { ...req, preferredChannel: 'portal' };
  const now = c.services.now();
  if (!req.text?.trim() && !req.template && !req.mediaObjectId)
    throw new AppError('validation_failed', { details: { fields: { text: 'required' } } });
  const settings = await loadSettings(c.tx, conv.organizationId, conv.clinicId);
  // Consent for the purpose (law 17). Replies inside a conversation the contact started need none.
  const consentPurpose = CONSENT_FOR[req.purpose];
  if (
    consentPurpose &&
    contact.patientId &&
    !(await hasConsent(c, conv.organizationId, contact.patientId, consentPurpose, now))
  ) {
    throw new AppError('consent_required', { details: { purpose: consentPurpose } });
  }
  const media = req.mediaObjectId ? await mediaRow(c, conv.organizationId, req.mediaObjectId) : null;
  const [patient] = contact.patientId
    ? await c.tx
        .select({ id: patients.id, locale: patients.preferredLocale })
        .from(patients)
        .where(eq(patients.id, contact.patientId))
    : [];
  const locale = patient?.locale ?? 'pt-BR';

  // 1. WhatsApp
  const whyNot = ((): string | null => {
    if (req.preferredChannel === 'email' || req.preferredChannel === 'portal') return 'preferred_other';
    if (!contact.phoneBidx) return 'no_whatsapp';
    if (contact.optedOutAt && !(req.purpose === 'secretary' && windowOpen(contact, now))) return 'opted_out';
    return null;
  })();
  const account = await clinicAccount(c.tx, conv.clinicId);
  const sender = whyNot ? null : await senderFor(c.services, account);
  let reason = whyNot ?? (sender ? null : 'channel_not_connected');
  if (sender) {
    const open24 = windowOpen(contact, now);
    let template: Awaited<ReturnType<typeof approvedTemplate>> = null;
    if (!open24 || (req.template && !req.text)) {
      template = req.template ? await approvedTemplate(c, sender, req.template.key, locale) : null;
      if (!template) reason = 'window_closed';
      else if (template.paramCount !== (req.template?.params.length ?? 0))
        throw new AppError('validation_failed', {
          details: { fields: { template: 'param_count' }, expected: template.paramCount },
        });
    }
    if (!reason) {
      // Per-conversation burst limit (protects patients from loops and mistakes).
      const [{ n } = { n: 0 }] = await c.tx
        .select({ n: sql<number>`count(*)::int` })
        .from(messages)
        .where(
          and(
            eq(messages.conversationId, conv.id),
            eq(messages.direction, 'outbound'),
            eq(messages.channel, 'whatsapp'),
            gt(messages.createdAt, new Date(now.getTime() - 60_000)),
          ),
        );
      if (n >= BURST_PER_MINUTE)
        throw new AppError('rate_limited', { details: { retryAfterSeconds: 60, scope: 'conversation' } });
      const meter = sender.kind === 'platform' ? meterFor(template?.category ?? null) : null;
      // Law 15: the platform number is billed per message — guard before anything is queued.
      if (meter) {
        try {
          await c.services.spend.assertAllowed({ orgId: conv.organizationId, meter });
        } catch (error) {
          if (req.strict || !isAppError(error)) throw error;
          reason = error.code;
        }
      }
      if (!reason) {
        const row = await appendMessage(c, conv, {
          direction: 'outbound',
          kind: template ? 'template' : media ? 'media' : 'text',
          authorType: req.authorType,
          authorUserId: req.authorUserId,
          channel: 'whatsapp',
          body: template
            ? (req.text ?? renderTemplate(template.bodyText, req.template?.params ?? []))
            : req.text,
          templateId: template?.id ?? null,
          templateParams: template ? (req.template?.params ?? []) : null,
          mediaObjectId: media?.id ?? null,
          mediaKind: media ? mediaKindOf(media.contentType ?? media.declaredContentType) : null,
          mediaStatus: media ? 'available' : null,
          purpose: req.purpose,
          sourceType: req.source?.type ?? null,
          sourceId: req.source?.id ?? null,
          status: 'queued',
          meterKey: meter,
          autoRule: req.autoRule ?? null,
          replyToMessageId: req.replyTo ?? null,
        });
        await afterOutbound(c, conv, req);
        c.afterCommit(async () => {
          await c.services.jobs.enqueue(SEND_JOB, { messageId: row!.id });
        });
        return { message: row!, channel: 'whatsapp' };
      }
    }
  }
  if (req.strict) {
    if (reason === 'window_closed')
      throw new AppError('messaging_window_closed', {
        details: { lastInboundAt: contact.lastInboundAt?.toISOString() ?? null },
      });
    if (reason === 'opted_out') throw new AppError('consent_required', { details: { reason: 'opted_out' } });
    if (reason !== 'preferred_other') throw new AppError('channel_not_connected', { details: { reason } });
  }
  return fallback(c, req, settings, reason ?? 'preferred_other', media?.id ?? null);
}

/** E-mail, then the patient portal's inbox (law 10: the message still reaches the patient). */
async function fallback(
  c: DbCtx,
  req: OutboundRequest,
  settings: Awaited<ReturnType<typeof loadSettings>>,
  reason: string,
  mediaObjectId: string | null,
): Promise<{ message: MessageRow; channel: 'email' | 'portal' }> {
  const { conversation: conv, contact } = req;
  const text = req.text?.trim() ? req.text : null;
  if (!text) throw new AppError('channel_not_connected', { details: { reason } });
  const portalOk = settings.portalFallback && !!contact.patientId;
  const email =
    req.preferredChannel !== 'portal' && settings.emailFallback && contact.patientId
      ? await patientEmail(c, contact.patientId)
      : null;
  const channel: 'email' | 'portal' | null =
    req.preferredChannel === 'portal' && portalOk ? 'portal' : email ? 'email' : portalOk ? 'portal' : null;
  if (!channel) throw new AppError('channel_not_connected', { details: { reason } });
  const row = await appendMessage(c, conv, {
    direction: 'outbound',
    kind: mediaObjectId ? 'media' : 'text',
    authorType: req.authorType,
    authorUserId: req.authorUserId,
    channel,
    body: text,
    mediaObjectId,
    mediaStatus: mediaObjectId ? 'available' : null,
    purpose: req.purpose,
    sourceType: req.source?.type ?? null,
    sourceId: req.source?.id ?? null,
    status: 'sent',
    sentAt: c.services.now(),
    errorCode: reason,
    autoRule: req.autoRule ?? null,
  });
  await afterOutbound(c, conv, req);
  if (channel === 'email' && email) {
    const clinic = await clinicInfo(c, conv.clinicId);
    const link = req.portalLink
      ? new URL(req.portalLink, c.services.config.portalUrl ?? c.services.config.appUrl).toString()
      : null;
    c.afterCommit(async () => {
      await c.services.mailer.send({
        to: email,
        subject: clinic?.name ?? '',
        text: link ? `${text}\n\n${link}` : text,
        kind: 'notification',
      });
    });
  }
  return { message: row!, channel };
}

async function afterOutbound(c: DbCtx, conv: ConversationRow, req: OutboundRequest) {
  const answers = req.answers ?? (req.authorType === 'user' || req.authorType === 'auto_rule');
  if (!answers) return;
  await c.tx
    .update(conversations)
    .set({
      awaitingSince: null,
      slaDueAt: null,
      escalationLevel: 0,
      unreadCount: 0,
      firstContact: false,
      suggestionReady: false,
      aiHandled: req.authorType === 'auto_rule',
      ...(conv.status === 'closed' ? { status: 'open' as const, closedAt: null, closedBy: null } : {}),
    })
    .where(eq(conversations.id, conv.id));
}

export function renderTemplate(body: string, params: readonly string[]): string {
  return body.replace(/\{\{(\d+)\}\}/g, (m, n: string) => params[Number(n) - 1] ?? m);
}

export function mediaKindOf(contentType: string): 'image' | 'video' | 'audio' | 'document' {
  if (contentType.startsWith('image/')) return 'image';
  if (contentType.startsWith('video/')) return 'video';
  if (contentType.startsWith('audio/')) return 'audio';
  return 'document';
}

// ── Delivery (worker) ────────────────────────────────────────────────────────────
export class TransientSendError extends Error {}
const MAX_ATTEMPTS = 8;

/**
 * Delivers one queued WhatsApp message. Idempotent: anything not queued is left alone, and the
 * spend ledger entry is keyed by the message. Transient provider errors throw (the job retries
 * with backoff); permanent ones mark the message failed and, for messages a module sent (not a
 * person's inbox reply), fall back to e-mail or the portal.
 */
export async function deliverMessage(
  services: Services,
  messageId: string,
): Promise<{ status: 'sent' | 'failed' | 'skipped'; reason?: string }> {
  const loaded = await withContext(services.db, { scope: 'system' }, async (tx) => {
    const [m] = await tx.select().from(messages).where(eq(messages.id, messageId)).for('update');
    if (!m || m.channel !== 'whatsapp' || !(m.status === 'queued' || m.status === 'sending')) return null;
    await tx
      .update(messages)
      .set({ status: 'sending', attempts: sql`${messages.attempts} + 1` })
      .where(eq(messages.id, m.id));
    const [conv] = await tx.select().from(conversations).where(eq(conversations.id, m.conversationId));
    const [contact] = await tx
      .select()
      .from(messagingContacts)
      .where(eq(messagingContacts.id, conv!.contactId));
    const account = await clinicAccount(tx, m.clinicId);
    const [template] = m.templateId
      ? await tx.select().from(whatsappTemplates).where(eq(whatsappTemplates.id, m.templateId))
      : [];
    return { m, conv: conv!, contact: contact!, account, template: template ?? null };
  });
  if (!loaded) return { status: 'skipped' };
  const { m, conv, contact, account, template } = loaded;
  const fail = (reason: string, detail: string | null) => failMessage(services, m, reason, detail);
  const sender = await senderFor(services, account);
  if (!sender) return fail('channel_not_connected', null);
  if (!contact.phoneCiphertext) return fail('no_whatsapp', null);
  const to = waIdFromE164(
    (await open(services, 'messaging_contacts', 'phone', contact.id, contact.phoneCiphertext))!,
  );
  if (m.meterKey) {
    try {
      await services.spend.assertAllowed({ orgId: m.organizationId, meter: m.meterKey });
    } catch (error) {
      if (isAppError(error)) return fail(error.code, null);
      throw error;
    }
  }
  const client = new GraphClient(whatsAppConfig(), sender.token);
  let wamid: string;
  try {
    let payload: OutboundPayload;
    if (template) {
      const params = m.templateParamsCiphertext
        ? (JSON.parse(
            (await open(services, 'messages', 'template_params', m.id, m.templateParamsCiphertext))!,
          ) as string[])
        : [];
      payload = { type: 'template', name: template.name, language: template.language, params };
    } else if (m.mediaObjectId) {
      const file = await readStoredObject(services, m.mediaObjectId, m.organizationId);
      if (!file) return fail('media_unavailable', null);
      const type = whatsappMediaType(file.contentType, file.bytes.length);
      const mediaId = await client.uploadMedia(
        sender.phoneNumberId,
        file.bytes,
        file.contentType,
        file.filename,
      );
      payload = { type, mediaId, caption: await messageBody(services, m), filename: file.filename };
    } else {
      const replyTo = m.replyToMessageId
        ? (
            await withContext(services.db, { scope: 'system' }, (tx) =>
              tx
                .select({ p: messages.providerMessageId })
                .from(messages)
                .where(eq(messages.id, m.replyToMessageId!)),
            )
          )[0]?.p
        : null;
      payload = { type: 'text', text: (await messageBody(services, m)) ?? '', replyTo: replyTo ?? null };
    }
    wamid = await client.sendMessage(sender.phoneNumberId, to, payload);
  } catch (error) {
    if (error instanceof GraphApiError) {
      if (error.transient && m.attempts + 1 < MAX_ATTEMPTS) {
        await withContext(services.db, { scope: 'system' }, (tx) =>
          tx
            .update(messages)
            .set({ status: 'queued', errorCode: error.reason, errorDetail: error.detail.slice(0, 300) })
            .where(eq(messages.id, m.id)),
        );
        throw new TransientSendError(error.message);
      }
      if (error.reason === 'token_invalid' && account) await channelBroken(services, account, error.detail);
      return fail(error.reason, error.detail);
    }
    throw error;
  }
  await runSystem(services, async (c) => {
    await c.tx
      .update(messages)
      .set({
        status: 'sent',
        providerMessageId: wamid,
        sentAt: services.now(),
        errorCode: null,
        errorDetail: null,
        meteredAt: m.meterKey ? services.now() : null,
      })
      .where(eq(messages.id, m.id));
    // Law 15: the platform number's message is recorded in the spend ledger (idempotent by message).
    if (m.meterKey) {
      await services.spend.record(c.tx, {
        orgId: m.organizationId,
        clinicId: m.clinicId,
        meter: m.meterKey,
        quantity: 1,
        idempotencyKey: `whatsapp:${m.id}`,
        sourceType: 'job',
        sourceId: m.id,
        actorUserId: m.authorUserId,
      });
    }
    publishConversation(c, conv, 'message.status', { messageId: m.id, status: 'sent' });
  });
  return { status: 'sent' };
}

async function failMessage(
  services: Services,
  m: MessageRow,
  reason: string,
  detail: string | null,
): Promise<{ status: 'failed'; reason: string }> {
  await runSystem(services, async (c) => {
    await c.tx
      .update(messages)
      .set({
        status: 'failed',
        errorCode: reason,
        errorDetail: detail?.slice(0, 300) ?? null,
        failedAt: services.now(),
      })
      .where(eq(messages.id, m.id));
    const [conv] = await c.tx.select().from(conversations).where(eq(conversations.id, m.conversationId));
    publishConversation(c, conv!, 'message.status', { messageId: m.id, status: 'failed' });
    // A module's message (check-in, plan, document…) still reaches the patient another way.
    if (m.purpose && m.purpose !== 'secretary' && m.authorType !== 'user') {
      const [contact] = await c.tx
        .select()
        .from(messagingContacts)
        .where(eq(messagingContacts.id, conv!.contactId));
      const text = await messageBody(services, m);
      try {
        await queueOutbound(c, {
          conversation: conv!,
          contact: contact!,
          text,
          authorType: m.authorType === 'contact' ? 'system' : m.authorType,
          authorUserId: m.authorUserId,
          purpose: m.purpose as MessagePurpose,
          source: m.sourceType && m.sourceId ? { type: m.sourceType, id: m.sourceId } : null,
          preferredChannel: 'email',
          answers: false,
        });
      } catch (error) {
        if (!isAppError(error)) throw error;
      }
    }
  });
  return { status: 'failed', reason };
}

/** A clinic's own number stopped working (token revoked…): marked and the managers are told. */
export async function channelBroken(services: Services, account: AccountRow, detail: string): Promise<void> {
  const people = await holders(
    services,
    'messaging.channel.manage',
    account.organizationId,
    account.clinicId,
  );
  await runSystem(services, async (c) => {
    await c.tx
      .update(whatsappAccounts)
      .set({ status: 'error', lastError: detail.slice(0, 300) })
      .where(eq(whatsappAccounts.id, account.id));
    await notify(c, {
      userIds: people,
      category: CHANNEL_ISSUE.key,
      orgId: account.organizationId,
      clinicId: account.clinicId,
      title: {
        'pt-BR': 'O número de WhatsApp da clínica parou de funcionar',
        en: 'The clinic’s WhatsApp number stopped working',
        es: 'El número de WhatsApp de la clínica dejó de funcionar',
      },
      body: {
        'pt-BR': 'Reconecte o número para voltar a enviar mensagens.',
        en: 'Reconnect the number to send messages again.',
        es: 'Vuelva a conectar el número para enviar mensajes.',
      },
      link: '/mensagens/configuracoes?secao=canal',
      priority: 'high',
      source: { type: 'whatsapp_account_error', id: account.id },
    });
  });
}

// ── The patient messenger every module sends through ──────────────────────────────
registerPatientMessenger({
  async send(ctx, message: PatientMessage): Promise<SentMessage> {
    const c: DbCtx = { tx: ctx.tx, services: ctx.services, afterCommit: (f) => ctx.afterCommit(f) };
    const [p] = await c.tx
      .select()
      .from(patients)
      .where(
        and(
          eq(patients.id, message.patientId),
          eq(patients.organizationId, message.orgId),
          isNull(patients.deletedAt),
        ),
      );
    if (!p) throw new AppError('not_found', { details: { resource: 'patient' } });
    const clinicId = message.clinicId ?? p.primaryClinicId;
    if (!clinicId) throw new AppError('channel_not_connected', { details: { reason: 'no_clinic' } });
    const contact = await contactForPatient(c, message.orgId, clinicId, p.id);
    const account = await clinicAccount(c.tx, clinicId);
    const channel =
      contact.phoneBidx && account?.status === 'connected'
        ? account.mode === 'own'
          ? 'whatsapp_own'
          : 'whatsapp_platform'
        : 'portal';
    const { conversation } = await conversationFor(c, { orgId: message.orgId, clinicId, contact, channel });
    const out = await queueOutbound(c, {
      conversation,
      contact,
      text: message.text,
      template: message.template ?? null,
      mediaObjectId: message.mediaObjectId ?? null,
      authorType: message.actorUserId ? 'user' : message.purpose === 'care_followup' ? 'care_ai' : 'system',
      authorUserId: message.actorUserId,
      purpose: message.purpose,
      source: message.source,
      preferredChannel: message.preferredChannel ?? null,
      portalLink: message.portalLink ?? null,
      answers: message.purpose === 'secretary',
    });
    // Build 2 · portal: a message only the portal inbox carries is announced on the patient's devices.
    if (out.channel === 'portal')
      await patientNotifier()?.notify(ctx, {
        orgId: message.orgId,
        clinicId,
        patientId: p.id,
        purpose: message.purpose,
        link: message.portalLink ?? null,
        source: { type: 'message', id: out.message.id },
      });
    return {
      channel: out.channel,
      messageId: out.message.id,
      status: out.message.status === 'queued' ? 'queued' : 'sent',
    };
  },
});

/** Pending deliveries older than a few minutes are re-enqueued (lost jobs, restarts). */
export async function requeueStuck(services: Services): Promise<number> {
  const rows = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          inArray(messages.status, ['queued', 'sending']),
          eq(messages.channel, 'whatsapp'),
          sql`${messages.updatedAt} < now() - interval '5 minutes'`,
          sql`${messages.attempts} < ${MAX_ATTEMPTS}`,
        ),
      )
      .limit(500),
  );
  for (const r of rows)
    await services.jobs.enqueue(SEND_JOB, { messageId: r.id, retry: Math.floor(Date.now() / 300_000) });
  return rows.length;
}
