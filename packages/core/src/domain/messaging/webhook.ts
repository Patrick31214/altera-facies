import { createHash } from 'node:crypto';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  clinics,
  conversations,
  messages,
  messagingContacts,
  newId,
  organizations,
  whatsappAccounts,
  whatsappTemplates,
  whatsappUnroutedMessages,
  whatsappWebhookEvents,
  withContext,
} from '@af/db';
import type { Services } from '../../actions/types';
import { auditDetached } from '../../actions/executor';
import { AppError } from '../../errors';
import { L } from '../../i18n/index';
import { notify } from '../../platform/notifications';
import { createTicketFromChannel, ticketFromChannel } from '../../support/service';
import { hintOf } from '../clinical/crypto';
import { verifyWebhookSignature, whatsAppConfig } from './graph';
import { afterInbound, MEDIA_FETCH_JOB } from './inbound';
import { CHANNEL_ISSUE, UNROUTED } from './notify';
import { queueOutbound } from './send';
import {
  appendMessage,
  contactByPhone,
  conversationFor,
  e164FromWaId,
  holders,
  open,
  phoneBidx,
  publishConversation,
  runSystem,
  seal,
  type AccountRow,
  type DbCtx,
} from './store';

/**
 * WhatsApp Cloud API webhooks. The API verifies `X-Hub-Signature-256` over the exact bytes,
 * stores the payload encrypted (deduplicated by its SHA-256) and hands its id to the worker,
 * which applies it idempotently: inbound messages (unique by WhatsApp message id), delivery and
 * read statuses (monotonic), template reviews and number quality changes.
 */
export const WEBHOOK_JOB = 'messaging.webhook_process';

export async function receiveWhatsAppWebhook(
  services: Services,
  rawBody: Buffer,
  signature: string | null,
): Promise<{ eventId: string; duplicate: boolean }> {
  const secret = whatsAppConfig().appSecret;
  if (!secret || !verifyWebhookSignature(secret, rawBody, signature))
    throw new AppError('webhook_invalid', { details: { reason: secret ? 'signature' : 'not_configured' } });
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody.toString('utf8'));
  } catch {
    throw new AppError('webhook_invalid', { details: { reason: 'json' } });
  }
  if ((parsed as { object?: string }).object !== 'whatsapp_business_account')
    throw new AppError('webhook_invalid', { details: { reason: 'object' } });
  const sha = createHash('sha256').update(rawBody).digest('hex');
  return withContext(services.db, { scope: 'system' }, async (tx) => {
    const id = newId();
    const [row] = await tx
      .insert(whatsappWebhookEvents)
      .values({
        id,
        bodySha256: sha,
        payloadCiphertext: seal(services, 'whatsapp_webhook_events', 'payload', id, rawBody.toString('utf8')),
      })
      .onConflictDoNothing()
      .returning({ id: whatsappWebhookEvents.id });
    if (row) return { eventId: row.id, duplicate: false };
    const [existing] = await tx
      .select({ id: whatsappWebhookEvents.id, status: whatsappWebhookEvents.status })
      .from(whatsappWebhookEvents)
      .where(eq(whatsappWebhookEvents.bodySha256, sha));
    return { eventId: existing!.id, duplicate: existing!.status === 'processed' };
  });
}

/** GET verification handshake (hub.mode=subscribe, hub.verify_token, hub.challenge). */
export function verifyWebhookSubscription(query: Record<string, unknown>): string {
  const token = whatsAppConfig().verifyToken;
  if (
    !token ||
    query['hub.mode'] !== 'subscribe' ||
    query['hub.verify_token'] !== token ||
    typeof query['hub.challenge'] !== 'string'
  ) {
    throw new AppError('webhook_invalid', { details: { reason: 'verify_token' } });
  }
  return query['hub.challenge'];
}

// ── Payload shapes (the parts we read) ────────────────────────────────────────────
interface WaInbound {
  id: string;
  from: string;
  timestamp: string;
  type: string;
  text?: { body: string };
  image?: { id: string; mime_type?: string; caption?: string };
  video?: { id: string; mime_type?: string; caption?: string };
  audio?: { id: string; mime_type?: string };
  document?: { id: string; mime_type?: string; caption?: string; filename?: string };
  sticker?: { id: string; mime_type?: string };
  location?: { latitude: number; longitude: number; name?: string; address?: string };
  interactive?: {
    type: string;
    button_reply?: { id: string; title: string };
    list_reply?: { id: string; title: string };
  };
  button?: { text: string; payload?: string };
  reaction?: { message_id: string; emoji?: string };
  context?: { id?: string };
}
interface WaStatus {
  id: string;
  status: 'sent' | 'delivered' | 'read' | 'failed';
  timestamp: string;
  recipient_id?: string;
  errors?: { code: number; title?: string; message?: string }[];
}
interface WaValue {
  messaging_product?: string;
  metadata?: { phone_number_id?: string; display_phone_number?: string };
  contacts?: { wa_id: string; profile?: { name?: string } }[];
  messages?: WaInbound[];
  statuses?: WaStatus[];
  // template review
  event?: string;
  message_template_id?: number | string;
  message_template_name?: string;
  message_template_language?: string;
  reason?: string | null;
  // quality / account updates
  current_limit?: string;
  display_phone_number?: string;
}
interface WaPayload {
  entry?: { id: string; changes?: { field: string; value: WaValue }[] }[];
}

export async function processWebhookEvent(
  services: Services,
  eventId: string,
): Promise<{ status: 'processed' | 'skipped'; messages: number; statuses: number }> {
  const [ev] = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx.select().from(whatsappWebhookEvents).where(eq(whatsappWebhookEvents.id, eventId)),
  );
  if (!ev || ev.status === 'processed') return { status: 'skipped', messages: 0, statuses: 0 };
  const payload = JSON.parse(
    (await open(services, 'whatsapp_webhook_events', 'payload', ev.id, ev.payloadCiphertext))!,
  ) as WaPayload;
  let m = 0;
  let s = 0;
  try {
    for (const entry of payload.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const v = change.value;
        if (change.field === 'messages') {
          const route = await routeFor(services, v.metadata?.phone_number_id ?? null);
          const profiles = new Map((v.contacts ?? []).map((x) => [x.wa_id, x.profile?.name ?? null]));
          for (const msg of v.messages ?? []) {
            await handleInbound(services, route, msg, profiles.get(msg.from) ?? null);
            m++;
          }
          for (const st of v.statuses ?? []) {
            await handleStatus(services, st);
            s++;
          }
        } else if (change.field === 'message_template_status_update') {
          await handleTemplateStatus(services, entry.id, v);
        } else if (change.field === 'phone_number_quality_update' || change.field === 'account_update') {
          await handleAccountUpdate(services, entry.id, v);
        }
      }
    }
  } catch (error) {
    await withContext(services.db, { scope: 'system' }, (tx) =>
      tx
        .update(whatsappWebhookEvents)
        .set({
          status: 'failed',
          attempts: sql`${whatsappWebhookEvents.attempts} + 1`,
          lastError: (error as Error).message.slice(0, 500),
        })
        .where(eq(whatsappWebhookEvents.id, ev.id)),
    );
    throw error;
  }
  await withContext(services.db, { scope: 'system' }, (tx) =>
    tx
      .update(whatsappWebhookEvents)
      .set({
        status: 'processed',
        processedAt: services.now(),
        attempts: sql`${whatsappWebhookEvents.attempts} + 1`,
        lastError: null,
      })
      .where(eq(whatsappWebhookEvents.id, ev.id)),
  );
  return { status: 'processed', messages: m, statuses: s };
}

type Route = { kind: 'own'; account: AccountRow } | { kind: 'platform' } | { kind: 'unknown' };

async function routeFor(services: Services, phoneNumberId: string | null): Promise<Route> {
  if (!phoneNumberId) return { kind: 'unknown' };
  const platform = whatsAppConfig().platform;
  if (platform && platform.phoneNumberId === phoneNumberId) return { kind: 'platform' };
  const [a] = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx
      .select()
      .from(whatsappAccounts)
      .where(
        and(
          eq(whatsappAccounts.phoneNumberId, phoneNumberId),
          eq(whatsappAccounts.mode, 'own'),
          inArray(whatsappAccounts.status, ['connected', 'error']),
          isNull(whatsappAccounts.deletedAt),
        ),
      ),
  );
  return a ? { kind: 'own', account: a } : { kind: 'unknown' };
}

function inboundContent(msg: WaInbound): {
  kind: 'text' | 'media' | 'interactive' | 'reaction' | 'location' | 'unsupported';
  text: string | null;
  media: {
    id: string;
    kind: 'image' | 'video' | 'audio' | 'document' | 'sticker';
    mime: string | null;
    filename: string | null;
  } | null;
} {
  switch (msg.type) {
    case 'text':
      return { kind: 'text', text: msg.text?.body ?? '', media: null };
    case 'image':
    case 'video':
    case 'audio':
    case 'document':
    case 'sticker': {
      const part = msg[msg.type]!;
      return {
        kind: 'media',
        text: ('caption' in part ? part.caption : null) ?? null,
        media: {
          id: part.id,
          kind: msg.type,
          mime: part.mime_type ?? null,
          filename: 'filename' in part ? (part.filename ?? null) : null,
        },
      };
    }
    case 'interactive':
      return {
        kind: 'interactive',
        text: msg.interactive?.button_reply?.title ?? msg.interactive?.list_reply?.title ?? null,
        media: null,
      };
    case 'button':
      return { kind: 'interactive', text: msg.button?.text ?? null, media: null };
    case 'reaction':
      return { kind: 'reaction', text: msg.reaction?.emoji ?? null, media: null };
    case 'location': {
      const l = msg.location!;
      return {
        kind: 'location',
        text: [l.name, l.address, `${l.latitude},${l.longitude}`].filter(Boolean).join(' · '),
        media: null,
      };
    }
    default:
      return { kind: 'unsupported', text: null, media: null };
  }
}

const ROUTING_CODE = /\b([A-Z0-9]{2,12}-[A-Z0-9]{3,8})\b/;

/** The clinic a message to the shared platform number is for (law 10: or a platform person routes it). */
async function platformClinic(
  services: Services,
  e164: string,
  text: string | null,
): Promise<AccountRow | null> {
  return withContext(services.db, { scope: 'system' }, async (tx) => {
    const code = text ? ROUTING_CODE.exec(text.toUpperCase())?.[1] : undefined;
    if (code) {
      const [a] = await tx
        .select()
        .from(whatsappAccounts)
        .where(
          and(
            eq(whatsappAccounts.routingCode, code),
            eq(whatsappAccounts.mode, 'platform'),
            isNull(whatsappAccounts.deletedAt),
          ),
        );
      if (a) return a;
    }
    const bidx = phoneBidx(services, e164);
    // The clinic that talked with this number most recently on the platform number.
    const recent = await tx
      .select({ clinicId: conversations.clinicId })
      .from(conversations)
      .innerJoin(messagingContacts, eq(messagingContacts.id, conversations.contactId))
      .where(
        and(
          eq(messagingContacts.phoneBidx, bidx),
          eq(conversations.channel, 'whatsapp_platform'),
          isNull(conversations.deletedAt),
        ),
      )
      .orderBy(desc(conversations.lastMessageAt))
      .limit(1);
    const clinicId = recent[0]?.clinicId ?? null;
    if (clinicId) {
      const [a] = await tx
        .select()
        .from(whatsappAccounts)
        .where(
          and(
            eq(whatsappAccounts.clinicId, clinicId),
            eq(whatsappAccounts.mode, 'platform'),
            isNull(whatsappAccounts.deletedAt),
          ),
        );
      if (a) return a;
    }
    // A patient of exactly one platform-number clinic.
    const r = await tx.execute<{ clinic_id: string }>(sql`
      select distinct a.clinic_id from patient_contacts pc
      join patients p on p.id = pc.patient_id and p.deleted_at is null
      join whatsapp_accounts a on a.organization_id = p.organization_id and a.mode = 'platform' and a.deleted_at is null
        and (p.primary_clinic_id is null or a.clinic_id = p.primary_clinic_id)
      where pc.kind = 'phone' and pc.value_bidx = ${bidx} and pc.deleted_at is null
      limit 2`);
    if (r.rows.length === 1) {
      const [a] = await tx
        .select()
        .from(whatsappAccounts)
        .where(and(eq(whatsappAccounts.clinicId, r.rows[0]!.clinic_id), isNull(whatsappAccounts.deletedAt)));
      return a ?? null;
    }
    return null;
  });
}

async function handleInbound(
  services: Services,
  route: Route,
  msg: WaInbound,
  profileName: string | null,
): Promise<void> {
  const e164 = e164FromWaId(msg.from);
  const content = inboundContent(msg);
  const at = new Date(Number(msg.timestamp) * 1000 || services.now().getTime());
  let account: AccountRow | null = route.kind === 'own' ? route.account : null;
  if (route.kind === 'platform') account = await platformClinic(services, e164, content.text);
  if (!account) {
    // A clinic writing to the platform from its registered phone is asking the platform for help.
    if (route.kind === 'platform' && (await supportTicketFromClinicPhone(services, e164, content, msg.id))) return;
    await storeUnrouted(services, e164, profileName, msg, at);
    return;
  }
  const acc = account;
  await runSystem(services, async (c) => {
    const { contact, created } = await contactByPhone(c, acc.organizationId, acc.clinicId, e164, profileName);
    const channel = acc.mode === 'own' ? 'whatsapp_own' : 'whatsapp_platform';
    const { conversation } = await conversationFor(c, {
      orgId: acc.organizationId,
      clinicId: acc.clinicId,
      contact,
      channel,
      firstContact: created && !contact.patientId,
    });
    const replyTo = msg.context?.id
      ? ((
          await c.tx
            .select({ id: messages.id })
            .from(messages)
            .where(eq(messages.providerMessageId, msg.context.id))
        )[0]?.id ?? null)
      : null;
    const row = await appendMessage(c, conversation, {
      direction: 'inbound',
      kind: content.kind,
      authorType: 'contact',
      channel: 'whatsapp',
      body: content.text,
      providerMessageId: msg.id,
      providerMediaId: content.media?.id ?? null,
      mediaKind: content.media?.kind ?? null,
      mediaStatus: content.media ? 'pending' : null,
      systemParams: content.media ? { mime: content.media.mime, filename: content.media.filename } : {},
      replyToMessageId: replyTo,
      status: 'received',
      createdAt: at,
    });
    if (!row) return; // already applied (webhooks are delivered at least once)
    if (content.media) {
      c.afterCommit(async () => {
        await services.jobs.enqueue(MEDIA_FETCH_JOB, { messageId: row.id });
      });
    }
    await afterInbound(c, conversation, row, contact, content.text);
  });
}

/** The subject and body of a support ticket made from a WhatsApp message. */
export function supportTicketText(content: { kind: string; text: string | null }): { subject: string; body: string } {
  const text = content.text?.trim() || `[${content.kind}]`;
  const firstLine = text.split('\n')[0]!.trim();
  return { subject: firstLine.length > 120 ? `${firstLine.slice(0, 117)}…` : firstLine, body: text.slice(0, 20_000) };
}

/** The open support thread of one phone on the platform number (a blind index: no phone in clear). */
const supportThreadRef = (services: Services, e164: string) => `wa:${phoneBidx(services, e164).toString('hex')}`;

async function supportTicketFromClinicPhone(services: Services, e164: string, content: { kind: string; text: string | null }, providerMessageId: string): Promise<boolean> {
  const clinic = await withContext(services.db, { scope: 'system' }, async (tx) => {
    const rows = await tx
      .select({ id: clinics.id, organizationId: clinics.organizationId })
      .from(clinics)
      .where(and(eq(clinics.phoneBidx, phoneBidx(services, e164)), isNull(clinics.deletedAt)))
      .limit(2);
    return rows.length === 1 ? rows[0]! : null;
  });
  if (!clinic) return false;
  const { subject, body } = supportTicketText(content);
  await createTicketFromChannel(services, { organizationId: clinic.organizationId, clinicId: clinic.id, channel: 'whatsapp', subject, body, externalRef: providerMessageId, threadRef: supportThreadRef(services, e164) });
  return true;
}

/** A platform person decided an unrouted message is a clinic asking for help: it becomes a support ticket. */
export async function unroutedToSupportTicket(c: DbCtx, unroutedId: string, organizationId: string | null, userId: string): Promise<{ ticketId: string; number: number }> {
  const [u] = await c.tx.select().from(whatsappUnroutedMessages).where(eq(whatsappUnroutedMessages.id, unroutedId)).for('update');
  if (!u || u.deletedAt) throw new AppError('not_found', { details: { resource: 'unrouted_message' } });
  if (u.routedAt) throw new AppError('invalid_state', { details: { reason: 'already_routed' } });
  if (organizationId) {
    const [org] = await c.tx.select({ id: organizations.id }).from(organizations).where(and(eq(organizations.id, organizationId), isNull(organizations.deletedAt)));
    if (!org) throw new AppError('not_found', { details: { resource: 'organization' } });
  }
  const msg = JSON.parse((await open(c.services, 'whatsapp_unrouted_messages', 'payload', u.id, u.payloadCiphertext))!) as WaInbound;
  const e164 = (await open(c.services, 'whatsapp_unrouted_messages', 'phone', u.id, u.phoneCiphertext))!;
  const { subject, body } = supportTicketText(inboundContent(msg));
  const t = await ticketFromChannel(c.tx, c.services, { organizationId, channel: 'whatsapp', subject, body, externalRef: msg.id, threadRef: supportThreadRef(c.services, e164) });
  await c.tx
    .update(whatsappUnroutedMessages)
    .set({ organizationId, routedBy: userId, routedAt: c.services.now(), supportTicketId: t.ticketId })
    .where(eq(whatsappUnroutedMessages.id, u.id));
  return { ticketId: t.ticketId, number: t.number };
}

async function storeUnrouted(
  services: Services,
  e164: string,
  profileName: string | null,
  msg: WaInbound,
  at: Date,
) {
  const people = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx.execute<{ user_id: string }>(sql`
      select distinct g.user_id from grants g join users u on u.id = g.user_id and u.status = 'active' and u.deleted_at is null
      where g.permission_key = 'messaging.unrouted.manage' and g.scope_type = 'platform' and g.deleted_at is null and (g.expires_at is null or g.expires_at > now())
      union select user_id from founder`),
  );
  await runSystem(services, async (c) => {
    const id = newId();
    const [row] = await c.tx
      .insert(whatsappUnroutedMessages)
      .values({
        id,
        phoneCiphertext: seal(services, 'whatsapp_unrouted_messages', 'phone', id, e164),
        phoneBidx: phoneBidx(services, e164),
        phoneHint: hintOf(e164),
        profileNameCiphertext: profileName
          ? seal(services, 'whatsapp_unrouted_messages', 'profile_name', id, profileName)
          : null,
        payloadCiphertext: seal(services, 'whatsapp_unrouted_messages', 'payload', id, JSON.stringify(msg)),
        providerMessageId: msg.id,
        receivedAt: at,
      })
      .onConflictDoNothing()
      .returning({ id: whatsappUnroutedMessages.id });
    if (!row) return;
    await notify(c, {
      userIds: people.rows.map((r) => r.user_id),
      category: UNROUTED.key,
      orgId: null,
      title: L(
        'Mensagem no número da plataforma sem clínica',
        'Platform-number message without a clinic',
        'Mensaje en el número de la plataforma sin clínica',
      ),
      body: L(
        'Encaminhe para a clínica certa para que a pessoa seja respondida.',
        'Route it to the right clinic so the person gets an answer.',
        'Encamínelo a la clínica correcta para que la persona reciba respuesta.',
      ),
      link: `/mensagens/nao-encaminhadas?mensagem=${row.id}`,
      priority: 'high',
      source: { type: 'whatsapp_unrouted', id: row.id },
    });
  });
}

/** Routes a stored unrouted message into a clinic's inbox (a platform person decided). */
export async function routeUnrouted(
  c: DbCtx,
  unroutedId: string,
  clinicId: string,
  userId: string,
): Promise<{ conversationId: string }> {
  const [u] = await c.tx
    .select()
    .from(whatsappUnroutedMessages)
    .where(eq(whatsappUnroutedMessages.id, unroutedId))
    .for('update');
  if (!u || u.deletedAt) throw new AppError('not_found', { details: { resource: 'unrouted_message' } });
  if (u.routedAt) throw new AppError('invalid_state', { details: { reason: 'already_routed' } });
  const [acc] = await c.tx
    .select()
    .from(whatsappAccounts)
    .where(
      and(
        eq(whatsappAccounts.clinicId, clinicId),
        eq(whatsappAccounts.mode, 'platform'),
        isNull(whatsappAccounts.deletedAt),
      ),
    );
  if (!acc)
    throw new AppError('channel_not_connected', { details: { reason: 'clinic_not_on_platform_number' } });
  const e164 = (await open(c.services, 'whatsapp_unrouted_messages', 'phone', u.id, u.phoneCiphertext))!;
  const profile = await open(
    c.services,
    'whatsapp_unrouted_messages',
    'profile_name',
    u.id,
    u.profileNameCiphertext,
  );
  const msg = JSON.parse(
    (await open(c.services, 'whatsapp_unrouted_messages', 'payload', u.id, u.payloadCiphertext))!,
  ) as WaInbound;
  const content = inboundContent(msg);
  const { contact, created } = await contactByPhone(c, acc.organizationId, acc.clinicId, e164, profile);
  const { conversation } = await conversationFor(c, {
    orgId: acc.organizationId,
    clinicId: acc.clinicId,
    contact,
    channel: 'whatsapp_platform',
    firstContact: created && !contact.patientId,
  });
  const row = await appendMessage(c, conversation, {
    direction: 'inbound',
    kind: content.kind,
    authorType: 'contact',
    channel: 'whatsapp',
    body: content.text,
    providerMessageId: msg.id,
    providerMediaId: content.media?.id ?? null,
    mediaKind: content.media?.kind ?? null,
    mediaStatus: content.media ? 'pending' : null,
    systemParams: content.media ? { mime: content.media.mime, filename: content.media.filename } : {},
    status: 'received',
    createdAt: u.receivedAt,
  });
  if (!row) throw new AppError('already_exists', { details: { resource: 'message' } });
  if (content.media) {
    c.afterCommit(async () => {
      await c.services.jobs.enqueue(MEDIA_FETCH_JOB, { messageId: row.id });
    });
  }
  await c.tx
    .update(whatsappUnroutedMessages)
    .set({
      organizationId: acc.organizationId,
      routedClinicId: clinicId,
      routedBy: userId,
      routedAt: c.services.now(),
      routedMessageId: row.id,
    })
    .where(eq(whatsappUnroutedMessages.id, u.id));
  await afterInbound(c, conversation, row, contact, content.text);
  return { conversationId: conversation.id };
}

const RANK: Record<string, number> = { queued: 0, sending: 1, sent: 2, delivered: 3, read: 4 };

async function handleStatus(services: Services, st: WaStatus): Promise<void> {
  await runSystem(services, async (c) => {
    const [m] = await c.tx.select().from(messages).where(eq(messages.providerMessageId, st.id)).for('update');
    if (!m) return;
    const at = new Date(Number(st.timestamp) * 1000 || services.now().getTime());
    if (st.status === 'failed') {
      if (m.status === 'read' || m.status === 'failed') return;
      const code = st.errors?.[0]?.code ?? null;
      const reason =
        code === 131047
          ? 'window_closed'
          : code === 131026
            ? 'undeliverable'
            : code === 131050
              ? 'recipient_opted_out'
              : 'provider_rejected';
      await c.tx
        .update(messages)
        .set({
          status: 'failed',
          failedAt: at,
          errorCode: reason,
          errorDetail: (st.errors?.[0]?.message ?? st.errors?.[0]?.title ?? '').slice(0, 300),
        })
        .where(eq(messages.id, m.id));
      const [conv] = await c.tx.select().from(conversations).where(eq(conversations.id, m.conversationId));
      publishConversation(c, conv!, 'message.status', { messageId: m.id, status: 'failed' });
      // Messages a module sent still reach the patient by e-mail or the portal.
      if (m.purpose && m.purpose !== 'secretary' && m.authorType !== 'user') {
        const [contact] = await c.tx
          .select()
          .from(messagingContacts)
          .where(eq(messagingContacts.id, conv!.contactId));
        const text = m.bodyCiphertext
          ? await open(services, 'messages', 'body', m.id, m.bodyCiphertext)
          : null;
        try {
          await queueOutbound(c, {
            conversation: conv!,
            contact: contact!,
            text,
            authorType: m.authorType === 'care_ai' ? 'care_ai' : 'system',
            authorUserId: null,
            purpose: m.purpose as 'care_followup',
            source: m.sourceType && m.sourceId ? { type: m.sourceType, id: m.sourceId } : null,
            preferredChannel: 'email',
            answers: false,
          });
        } catch {
          // no other channel: the failure stays visible in the conversation
        }
      }
      return;
    }
    if ((RANK[st.status] ?? 0) <= (RANK[m.status] ?? -1) || m.status === 'failed') return;
    await c.tx
      .update(messages)
      .set({
        status: st.status,
        ...(st.status === 'delivered' ? { deliveredAt: at } : {}),
        ...(st.status === 'read' ? { readAt: at, deliveredAt: m.deliveredAt ?? at } : {}),
        ...(st.status === 'sent' && !m.sentAt ? { sentAt: at } : {}),
      })
      .where(eq(messages.id, m.id));
    const [conv] = await c.tx.select().from(conversations).where(eq(conversations.id, m.conversationId));
    publishConversation(c, conv!, 'message.status', { messageId: m.id, status: st.status });
  });
}

const TEMPLATE_STATUS: Record<string, 'approved' | 'rejected' | 'paused' | 'disabled' | 'pending'> = {
  APPROVED: 'approved',
  REJECTED: 'rejected',
  PAUSED: 'paused',
  DISABLED: 'disabled',
  PENDING: 'pending',
  PENDING_DELETION: 'disabled',
  FLAGGED: 'paused',
  REINSTATED: 'approved',
};

async function handleTemplateStatus(services: Services, wabaId: string, v: WaValue): Promise<void> {
  const status = TEMPLATE_STATUS[(v.event ?? '').toUpperCase()];
  if (!status) return;
  const metaId = v.message_template_id !== undefined ? String(v.message_template_id) : null;
  await runSystem(services, async (c) => {
    const rows = await c.tx
      .select()
      .from(whatsappTemplates)
      .where(
        and(
          isNull(whatsappTemplates.deletedAt),
          metaId
            ? eq(whatsappTemplates.metaTemplateId, metaId)
            : and(
                eq(whatsappTemplates.name, v.message_template_name ?? ''),
                eq(whatsappTemplates.language, v.message_template_language ?? ''),
              ),
        ),
      );
    for (const t of rows) {
      await c.tx
        .update(whatsappTemplates)
        .set({
          status,
          rejectionReason: status === 'rejected' ? (v.reason ?? 'rejected') : null,
          approvedAt: status === 'approved' ? services.now() : t.approvedAt,
          lastSyncedAt: services.now(),
        })
        .where(eq(whatsappTemplates.id, t.id));
      await auditDetached(services, {
        action: 'messaging.template.review',
        outcome: 'success',
        actorType: 'system',
        organizationId: t.organizationId,
        targetType: 'whatsapp_template',
        targetId: t.id,
        after: { status, reason: v.reason ?? null, wabaId },
      });
      if (
        (status === 'rejected' || status === 'paused' || status === 'disabled') &&
        t.organizationId &&
        t.whatsappAccountId
      ) {
        const [acc] = await c.tx
          .select()
          .from(whatsappAccounts)
          .where(eq(whatsappAccounts.id, t.whatsappAccountId));
        const people = await holders(
          services,
          'messaging.template.manage',
          t.organizationId,
          acc?.clinicId ?? null,
        );
        await notify(c, {
          userIds: people,
          category: CHANNEL_ISSUE.key,
          orgId: t.organizationId,
          clinicId: acc?.clinicId ?? null,
          title: L(
            'Um modelo de mensagem não foi aprovado pela Meta',
            'A message template was not approved by Meta',
            'Meta no aprobó una plantilla de mensaje',
          ),
          body: {
            'pt-BR': `Modelo “${t.name}” (${t.language}).`,
            en: `Template “${t.name}” (${t.language}).`,
            es: `Plantilla “${t.name}” (${t.language}).`,
          },
          link: `/mensagens/configuracoes?secao=modelos&modelo=${t.id}`,
          source: { type: 'whatsapp_template_review', id: `${t.id}:${status}` },
        });
      }
    }
  });
}

async function handleAccountUpdate(services: Services, wabaId: string, v: WaValue): Promise<void> {
  await withContext(services.db, { scope: 'system' }, (tx) =>
    tx
      .update(whatsappAccounts)
      .set({
        ...(v.current_limit ? { messagingLimit: v.current_limit } : {}),
        ...(v.event ? { qualityRating: v.event } : {}),
        lastSyncedAt: services.now(),
      })
      .where(and(eq(whatsappAccounts.wabaId, wabaId), isNull(whatsappAccounts.deletedAt))),
  );
}

/** Retries webhook events that failed or were never handed to the worker. */
export async function pendingWebhookEvents(services: Services): Promise<string[]> {
  const rows = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx
      .select({ id: whatsappWebhookEvents.id })
      .from(whatsappWebhookEvents)
      .where(
        and(
          sql`${whatsappWebhookEvents.status} <> 'processed'`,
          sql`${whatsappWebhookEvents.receivedAt} < now() - interval '2 minutes'`,
          sql`${whatsappWebhookEvents.attempts} < 20`,
        ),
      )
      .limit(500),
  );
  return rows.map((r) => r.id);
}
