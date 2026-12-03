import { and, desc, eq, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  conversations,
  encodeCursor,
  messages,
  messagingContacts,
  messagingSuggestions,
  newId,
  quickReplies,
} from '@af/db';
import { defineAction } from '../../actions/define';
import { executeAction } from '../../actions/executor';
import type { ActionContext } from '../../actions/types';
import { defineProposalEffects } from '../../ai/effects';
import { AppError, isAppError } from '../../errors';
import { L, type Locale } from '../../i18n/index';
import { notify } from '../../platform/notifications';
import { ownScope, orgOf, wide, loadPatient } from '../clinical/shared';
import { queryTerms } from '../clinical/crypto';
import { OK, S, iso, okOutput, pageLimit, readCursor, requireActor, zId, zIso, zPageInput } from '../shared';
import { draftSuggestion, openProposals, type StoredProposal } from './ai';
import { GraphClient, whatsAppConfig } from './graph';
import { ASSIGNED } from './notify';
import { queueOutbound, senderFor } from './send';
import {
  appendMessage,
  clinicAccount,
  contactForPatient,
  conversationFor,
  dbCtx,
  holders,
  open,
  publishConversation,
  seal,
  systemMessage,
  userNames,
} from './store';
import {
  assertPatientFor,
  canOnConversation,
  conversationViews,
  loadConversation,
  messageViews,
  ownConversationsSql,
  windowState,
  zConversation,
  zMessage,
  zPerson,
} from './views';

/**
 * Secretary AI inbox (screen 10): conversations, messages, owners, internal notes, quick replies
 * and the AI's suggestions. Conversations are per unit (X-Clinic-Id); people with an "own" grant
 * see the conversations assigned to them or of their own patients.
 */
const TAGS = ['messaging'];
const FILTERS = ['all', 'unassigned', 'mine', 'waiting', 'ai_handled', 'new', 'care', 'alerts'] as const;

function filterSql(ctx: ActionContext, filter: (typeof FILTERS)[number]) {
  const me = requireActor(ctx).userId;
  switch (filter) {
    case 'unassigned':
      return isNull(conversations.assignedTo);
    case 'mine':
      return eq(conversations.assignedTo, me);
    case 'waiting':
      return isNotNull(conversations.awaitingSince);
    case 'ai_handled':
      return eq(conversations.aiHandled, true);
    case 'new':
      return eq(conversations.firstContact, true);
    case 'care':
      return isNotNull(conversations.carePlanId);
    case 'alerts':
      return or(eq(conversations.alert, true), sql`${conversations.escalationLevel} > 0`);
    default:
      return undefined;
  }
}

export const listConversations = defineAction({
  id: 'messaging.conversations.list',
  method: 'GET',
  path: '/messaging/conversations',
  summary: S('Conversas da caixa de mensagens', 'Inbox conversations', 'Conversaciones de la bandeja'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'messaging.conversation.read',
  scope: ownScope,
  audit: 'none',
  ai: 'read',
  input: z.object({
    ...zPageInput,
    filter: z.enum(FILTERS).default('all'),
    status: z.enum(['open', 'closed', 'any']).default('open'),
    q: z.string().trim().max(80).optional(),
  }),
  output: z.object({ items: z.array(zConversation), nextCursor: z.string().nullable() }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const terms = input.q ? queryTerms(ctx.services.crypto, orgOf(ctx), input.q) : [];
    const sortKey = sql`coalesce(${conversations.lastMessageAt}, ${conversations.createdAt})`;
    const rows = await ctx.tx
      .select()
      .from(conversations)
      .where(
        and(
          eq(conversations.clinicId, ctx.tenant.clinicId!),
          isNull(conversations.deletedAt),
          input.status === 'any' ? undefined : eq(conversations.status, input.status),
          filterSql(ctx, input.filter),
          wide(ctx, 'messaging.conversation.read') ? undefined : ownConversationsSql(actor.userId),
          terms.length
            ? sql`${conversations.patientId} in (select t.patient_id from patient_search_terms t where t.organization_id = ${orgOf(ctx)} and t.term in (${sql.join(
                terms.map((t) => sql`${t}`),
                sql`, `,
              )}) group by t.patient_id having count(distinct t.term) = ${terms.length})`
            : undefined,
          cursor
            ? sql`(${sortKey}, ${conversations.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)`
            : undefined,
        ),
      )
      .orderBy(desc(sortKey), desc(conversations.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: await conversationViews(ctx, page),
      nextCursor:
        rows.length > limit && last
          ? encodeCursor([iso(last.lastMessageAt ?? last.createdAt), last.id])
          : null,
    };
  },
});

export const inboxCounts = defineAction({
  id: 'messaging.inbox.counts',
  method: 'GET',
  path: '/messaging/inbox/counts',
  summary: S('Contadores da caixa de mensagens', 'Inbox counters', 'Contadores de la bandeja'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'messaging.conversation.read',
  scope: ownScope,
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: z.object({
    all: z.number().int(),
    unassigned: z.number().int(),
    mine: z.number().int(),
    waiting: z.number().int(),
    aiHandled: z.number().int(),
    new: z.number().int(),
    care: z.number().int(),
    alerts: z.number().int(),
  }),
  handler: async (ctx) => {
    const me = requireActor(ctx).userId;
    const r = await ctx.tx.execute<Record<string, number>>(sql`
      select count(*)::int as "all",
        count(*) filter (where assigned_to is null)::int as unassigned,
        count(*) filter (where assigned_to = ${me})::int as mine,
        count(*) filter (where awaiting_since is not null)::int as waiting,
        count(*) filter (where ai_handled)::int as "aiHandled",
        count(*) filter (where first_contact)::int as "new",
        count(*) filter (where care_plan_id is not null)::int as care,
        count(*) filter (where alert or escalation_level > 0)::int as alerts
      from conversations
      where clinic_id = ${ctx.tenant.clinicId} and deleted_at is null and status = 'open'
        ${wide(ctx, 'messaging.conversation.read') ? sql`` : sql`and (assigned_to = ${me} or patient_id in (select id from patients where responsible_professional_id = ${me}))`}`);
    const row = r.rows[0]!;
    return {
      all: row.all!,
      unassigned: row.unassigned!,
      mine: row.mine!,
      waiting: row.waiting!,
      aiHandled: row.aiHandled!,
      new: row.new!,
      care: row.care!,
      alerts: row.alerts!,
    };
  },
});

const zDetail = zConversation.extend({
  window: z.object({ open: z.boolean(), closesAt: zIso().nullable() }),
  channelInfo: z.object({
    mode: z.enum(['platform', 'own']).nullable(),
    status: z.string().nullable(),
    displayPhoneNumber: z.string().nullable(),
    billedByPlatform: z.boolean(),
  }),
  contactPhone: z.string().nullable(),
  can: z.object({
    reply: z.boolean(),
    assign: z.boolean(),
    manage: z.boolean(),
    note: z.boolean(),
    suggest: z.boolean(),
  }),
});

export const getConversation = defineAction({
  id: 'messaging.conversations.get',
  method: 'GET',
  path: '/messaging/conversations/{conversationId}',
  summary: S('Uma conversa', 'A conversation', 'Una conversación'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'messaging.conversation.read',
  scope: ownScope,
  audit: 'read',
  ai: 'read',
  input: z.object({ conversationId: zId() }),
  output: zDetail,
  handler: async (ctx, input) => {
    const conv = await loadConversation(ctx, input.conversationId, 'messaging.conversation.read');
    const [view] = await conversationViews(ctx, [conv]);
    const [contact] = await ctx.tx
      .select()
      .from(messagingContacts)
      .where(eq(messagingContacts.id, conv.contactId));
    const account = await clinicAccount(ctx.tx, conv.clinicId);
    const fullPhone =
      contact!.phoneCiphertext && (wide(ctx, 'patients.contact.read', conv.clinicId) || !contact!.patientId)
        ? await open(ctx.services, 'messaging_contacts', 'phone', contact!.id, contact!.phoneCiphertext)
        : null;
    return {
      ...view!,
      window: windowState(contact!.lastInboundAt, ctx.services.now()),
      channelInfo: {
        mode: account?.mode ?? null,
        status: account?.status ?? null,
        displayPhoneNumber:
          account?.mode === 'own'
            ? account.displayPhoneNumber
            : (whatsAppConfig().platform?.displayPhoneNumber ?? null),
        billedByPlatform: account?.mode === 'platform',
      },
      contactPhone: fullPhone,
      can: {
        reply: await canOnConversation(ctx, 'messaging.conversation.reply', conv),
        assign: wide(ctx, 'messaging.conversation.assign', conv.clinicId),
        manage: wide(ctx, 'messaging.conversation.manage', conv.clinicId),
        note: await canOnConversation(ctx, 'messaging.note.write', conv),
        suggest: await canOnConversation(ctx, 'messaging.suggestion.use', conv),
      },
    };
  },
});

export const listMessages = defineAction({
  id: 'messaging.messages.list',
  method: 'GET',
  path: '/messaging/conversations/{conversationId}/messages',
  summary: S('Mensagens de uma conversa', 'Messages of a conversation', 'Mensajes de una conversación'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'messaging.conversation.read',
  scope: ownScope,
  audit: 'read',
  ai: 'read',
  input: z.object({ conversationId: zId(), ...zPageInput }),
  output: z.object({ items: z.array(zMessage), nextCursor: z.string().nullable() }),
  handler: async (ctx, input) => {
    const conv = await loadConversation(ctx, input.conversationId, 'messaging.conversation.read');
    const limit = pageLimit(input.limit);
    const cursor = readCursor(input.cursor, 2);
    const rows = await ctx.tx
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.conversationId, conv.id),
          isNull(messages.deletedAt),
          cursor
            ? sql`(${messages.createdAt}, ${messages.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)`
            : undefined,
        ),
      )
      .orderBy(desc(messages.createdAt), desc(messages.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: await messageViews(ctx, page),
      nextCursor: rows.length > limit && last ? encodeCursor([iso(last.createdAt), last.id]) : null,
    };
  },
});

const zSendInput = z.object({
  conversationId: zId(),
  text: z.string().trim().min(1).max(4096).optional(),
  mediaObjectId: zId().optional(),
  template: z
    .object({
      key: z.string().regex(/^[a-z][a-z0-9_]*$/),
      params: z.array(z.string().max(1024)).max(20).default([]),
    })
    .optional(),
  replyToMessageId: zId().optional(),
});

export const sendMessage = defineAction({
  id: 'messaging.messages.send',
  method: 'POST',
  path: '/messaging/conversations/{conversationId}/messages',
  summary: S('Enviar mensagem ao paciente', 'Send a message to the patient', 'Enviar mensaje al paciente'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'messaging.conversation.reply',
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  rateLimit: { max: 60, windowSeconds: 60, by: 'user' },
  input: zSendInput,
  output: z.object({
    messageId: zId(),
    channel: z.enum(['whatsapp', 'email', 'portal']),
    status: z.string(),
  }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const conv = await loadConversation(ctx, input.conversationId, 'messaging.conversation.reply', {
      lock: true,
    });
    if (input.mediaObjectId && !(await canOnConversation(ctx, 'messaging.media.send', conv)))
      throw new AppError('permission_denied', { details: { permission: 'messaging.media.send' } });
    const [contact] = await ctx.tx
      .select()
      .from(messagingContacts)
      .where(eq(messagingContacts.id, conv.contactId));
    const out = await queueOutbound(dbCtx(ctx), {
      conversation: conv,
      contact: contact!,
      text: input.text ?? null,
      template: input.template ?? null,
      mediaObjectId: input.mediaObjectId ?? null,
      authorType: 'user',
      authorUserId: actor.userId,
      purpose: input.mediaObjectId ? 'media' : 'secretary',
      strict: true,
      replyTo: input.replyToMessageId ?? null,
    });
    // Whoever answers an unowned conversation owns it from now on (a named human).
    if (!conv.assignedTo)
      await ctx.tx
        .update(conversations)
        .set({ assignedTo: actor.userId, assignedAt: ctx.services.now(), assignedBy: actor.userId })
        .where(eq(conversations.id, conv.id));
    await ctx.audit({
      action: 'messaging.messages.send',
      targetType: 'message',
      targetId: out.message.id,
      metadata: {
        conversationId: conv.id,
        channel: out.channel,
        template: input.template?.key ?? null,
        media: !!input.mediaObjectId,
      },
    });
    return { messageId: out.message.id, channel: out.channel, status: out.message.status };
  },
});

defineProposalEffects('messaging.messages.send', (input, locale: Locale) => {
  const text = typeof input.text === 'string' ? input.text : null;
  const label = {
    'pt-BR': 'Mensagem enviada ao paciente',
    en: 'Message sent to the patient',
    es: 'Mensaje enviado al paciente',
  }[locale];
  return [text ? `${label}: “${text.slice(0, 80)}${text.length > 80 ? '…' : ''}”` : label];
});

export const createNote = defineAction({
  id: 'messaging.notes.create',
  method: 'POST',
  path: '/messaging/conversations/{conversationId}/notes',
  summary: S(
    'Nota interna na conversa',
    'Internal note in the conversation',
    'Nota interna en la conversación',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'messaging.note.write',
  scope: ownScope,
  audit: 'mutation',
  ai: 'never',
  input: z.object({ conversationId: zId(), text: z.string().trim().min(1).max(4000) }),
  output: zMessage,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const conv = await loadConversation(ctx, input.conversationId, 'messaging.note.write');
    const row = await appendMessage(dbCtx(ctx), conv, {
      direction: 'internal',
      kind: 'note',
      authorType: 'user',
      authorUserId: actor.userId,
      channel: 'internal',
      body: input.text,
      status: 'received',
    });
    await ctx.audit({
      action: 'messaging.notes.create',
      targetType: 'message',
      targetId: row!.id,
      metadata: { conversationId: conv.id },
    });
    return (await messageViews(ctx, [row!]))[0]!;
  },
});

export const listAssignees = defineAction({
  id: 'messaging.assignees.list',
  method: 'GET',
  path: '/messaging/assignees',
  summary: S(
    'Quem pode responder nesta unidade',
    'Who can answer in this unit',
    'Quién puede responder en esta unidad',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'messaging.conversation.read',
  scope: ownScope,
  audit: 'none',
  ai: 'read',
  input: z.object({}),
  output: z.object({ items: z.array(zPerson) }),
  handler: async (ctx) => {
    const ids = await holders(ctx.services, 'messaging.conversation.reply', orgOf(ctx), ctx.tenant.clinicId);
    const names = await userNames(ctx.tx, ids);
    return {
      items: ids
        .map((id) => ({ id, name: names.get(id) ?? '' }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  },
});

export const assignConversation = defineAction({
  id: 'messaging.conversations.assign',
  method: 'POST',
  path: '/messaging/conversations/{conversationId}/assign',
  summary: S(
    'Atribuir a conversa a uma pessoa',
    'Assign the conversation to a person',
    'Asignar la conversación a una persona',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'messaging.conversation.reply',
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ conversationId: zId(), userId: zId().nullable() }),
  output: zConversation,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const conv = await loadConversation(ctx, input.conversationId, 'messaging.conversation.read', {
      lock: true,
    });
    // Taking a conversation needs reply rights on it; giving it to someone else (or unassigning) needs assign rights.
    if (input.userId === actor.userId) {
      if (
        !wide(ctx, 'messaging.conversation.reply', conv.clinicId) &&
        !(await canOnConversation(ctx, 'messaging.conversation.reply', conv))
      )
        throw new AppError('permission_denied', { details: { permission: 'messaging.conversation.reply' } });
    } else if (!wide(ctx, 'messaging.conversation.assign', conv.clinicId)) {
      throw new AppError('permission_denied', { details: { permission: 'messaging.conversation.assign' } });
    }
    if (input.userId) {
      const theirs = await ctx.services.permissions.forUser(input.userId);
      if (
        !theirs.can('messaging.conversation.reply', {
          kind: 'clinic',
          orgId: conv.organizationId,
          clinicId: conv.clinicId,
        })
      )
        throw new AppError('validation_failed', { details: { fields: { userId: 'cannot_reply_here' } } });
    }
    if (conv.assignedTo === input.userId) return (await conversationViews(ctx, [conv]))[0]!;
    const [row] = await ctx.tx
      .update(conversations)
      .set({
        assignedTo: input.userId,
        assignedAt: input.userId ? ctx.services.now() : null,
        assignedBy: actor.userId,
      })
      .where(eq(conversations.id, conv.id))
      .returning();
    const names = await userNames(ctx.tx, [input.userId ?? '', actor.userId].filter(Boolean));
    const c = dbCtx(ctx);
    await systemMessage(
      c,
      row!,
      input.userId ? 'assigned' : 'unassigned',
      {
        user: input.userId ? (names.get(input.userId) ?? null) : null,
        userId: input.userId,
        by: names.get(actor.userId) ?? null,
      },
      actor.userId,
    );
    if (input.userId && input.userId !== actor.userId) {
      await notify(c, {
        userIds: [input.userId],
        category: ASSIGNED.key,
        orgId: conv.organizationId,
        clinicId: conv.clinicId,
        title: L(
          '{by} atribuiu uma conversa a você',
          '{by} assigned a conversation to you',
          '{by} le asignó una conversación',
        ),
        params: { by: names.get(actor.userId) ?? '' },
        link: `/mensagens/${conv.id}`,
        topic: `conversation:${conv.id}`,
        source: { type: 'conversation_assignment', id: `${conv.id}:${ctx.services.now().getTime()}` },
      });
    }
    await ctx.audit({
      action: 'messaging.conversations.assign',
      targetType: 'conversation',
      targetId: conv.id,
      before: { assignedTo: conv.assignedTo },
      after: { assignedTo: input.userId },
    });
    return (await conversationViews(ctx, [row!]))[0]!;
  },
});

export const markRead = defineAction({
  id: 'messaging.conversations.read',
  method: 'POST',
  path: '/messaging/conversations/{conversationId}/read',
  summary: S(
    'Marcar conversa como lida',
    'Mark the conversation as read',
    'Marcar la conversación como leída',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'messaging.conversation.read',
  scope: ownScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ conversationId: zId() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const conv = await loadConversation(ctx, input.conversationId, 'messaging.conversation.read');
    if (conv.unreadCount === 0) return OK;
    await ctx.tx.update(conversations).set({ unreadCount: 0 }).where(eq(conversations.id, conv.id));
    // Blue ticks for the patient (no cost): the latest inbound WhatsApp message.
    const [lastIn] = await ctx.tx
      .select({ p: messages.providerMessageId })
      .from(messages)
      .where(
        and(
          eq(messages.conversationId, conv.id),
          eq(messages.direction, 'inbound'),
          eq(messages.channel, 'whatsapp'),
          isNotNull(messages.providerMessageId),
        ),
      )
      .orderBy(desc(messages.createdAt))
      .limit(1);
    const account = await clinicAccount(ctx.tx, conv.clinicId);
    if (lastIn?.p && conv.channel !== 'portal') {
      ctx.afterCommit(async () => {
        const sender = await senderFor(ctx.services, account);
        if (sender)
          await new GraphClient(whatsAppConfig(), sender.token)
            .markRead(sender.phoneNumberId, lastIn.p!)
            .catch(() => undefined);
      });
    }
    publishConversation(dbCtx(ctx), conv, 'conversation.read');
    return OK;
  },
});

export const closeConversation = defineAction({
  id: 'messaging.conversations.close',
  method: 'POST',
  path: '/messaging/conversations/{conversationId}/close',
  summary: S('Encerrar a conversa', 'Close the conversation', 'Cerrar la conversación'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'messaging.conversation.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ conversationId: zId(), reason: z.string().trim().min(3).max(300).optional() }),
  output: zConversation,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const conv = await loadConversation(ctx, input.conversationId, 'messaging.conversation.manage', {
      lock: true,
    });
    // An unanswered message can be closed only with a reason (a person decided no answer is needed).
    if (conv.awaitingSince && !input.reason)
      throw new AppError('validation_failed', {
        details: { fields: { reason: 'required_when_unanswered' } },
      });
    const [row] = await ctx.tx
      .update(conversations)
      .set({
        status: 'closed',
        closedAt: ctx.services.now(),
        closedBy: actor.userId,
        awaitingSince: null,
        slaDueAt: null,
        escalationLevel: 0,
        unreadCount: 0,
      })
      .where(eq(conversations.id, conv.id))
      .returning();
    await systemMessage(dbCtx(ctx), row!, 'closed', { reason: input.reason ?? null }, actor.userId);
    await ctx.audit({
      action: 'messaging.conversations.close',
      targetType: 'conversation',
      targetId: conv.id,
      reason: input.reason ?? null,
      before: { status: conv.status, awaitingSince: conv.awaitingSince },
    });
    return (await conversationViews(ctx, [row!]))[0]!;
  },
});

export const reopenConversation = defineAction({
  id: 'messaging.conversations.reopen',
  method: 'POST',
  path: '/messaging/conversations/{conversationId}/reopen',
  summary: S('Reabrir a conversa', 'Reopen the conversation', 'Reabrir la conversación'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'messaging.conversation.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ conversationId: zId() }),
  output: zConversation,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const conv = await loadConversation(ctx, input.conversationId, 'messaging.conversation.manage', {
      lock: true,
    });
    const [row] = await ctx.tx
      .update(conversations)
      .set({ status: 'open', closedAt: null, closedBy: null })
      .where(eq(conversations.id, conv.id))
      .returning();
    await systemMessage(dbCtx(ctx), row!, 'reopened', {}, actor.userId);
    return (await conversationViews(ctx, [row!]))[0]!;
  },
});

export const linkPatient = defineAction({
  id: 'messaging.conversations.link_patient',
  method: 'POST',
  path: '/messaging/conversations/{conversationId}/patient',
  summary: S(
    'Vincular o contato a um paciente',
    'Link the contact to a patient',
    'Vincular el contacto a un paciente',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'messaging.conversation.manage',
  audit: 'mutation',
  ai: 'propose',
  successStatus: 200,
  input: z.object({ conversationId: zId(), patientId: zId() }),
  output: zConversation,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const conv = await loadConversation(ctx, input.conversationId, 'messaging.conversation.manage', {
      lock: true,
    });
    const p = await loadPatient(ctx, input.patientId);
    await assertPatientFor(ctx, 'patients.patient.read', p);
    await ctx.tx
      .update(messagingContacts)
      .set({ patientId: p.id })
      .where(eq(messagingContacts.id, conv.contactId));
    const [row] = await ctx.tx
      .update(conversations)
      .set({ patientId: p.id, firstContact: false })
      .where(eq(conversations.id, conv.id))
      .returning();
    await systemMessage(dbCtx(ctx), row!, 'patient_linked', { patientId: p.id }, actor.userId);
    await ctx.audit({
      action: 'messaging.conversations.link_patient',
      targetType: 'conversation',
      targetId: conv.id,
      before: { patientId: conv.patientId },
      after: { patientId: p.id },
    });
    return (await conversationViews(ctx, [row!]))[0]!;
  },
});

export const startConversation = defineAction({
  id: 'messaging.conversations.start',
  method: 'POST',
  path: '/messaging/conversations',
  summary: S(
    'Abrir conversa com um paciente',
    'Open a conversation with a patient',
    'Abrir conversación con un paciente',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'messaging.conversation.reply',
  scope: ownScope,
  audit: 'mutation',
  ai: 'propose',
  input: z.object({ patientId: zId() }),
  output: zConversation,
  handler: async (ctx, input) => {
    const p = await loadPatient(ctx, input.patientId);
    await assertPatientFor(ctx, 'messaging.conversation.reply', p);
    const c = dbCtx(ctx);
    const contact = await contactForPatient(c, orgOf(ctx), ctx.tenant.clinicId!, p.id);
    const account = await clinicAccount(ctx.tx, ctx.tenant.clinicId!);
    const channel =
      contact.phoneBidx && account?.status === 'connected'
        ? account.mode === 'own'
          ? 'whatsapp_own'
          : 'whatsapp_platform'
        : 'portal';
    const { conversation, created } = await conversationFor(c, {
      orgId: orgOf(ctx),
      clinicId: ctx.tenant.clinicId!,
      contact,
      channel,
    });
    if (created)
      await ctx.audit({
        action: 'messaging.conversations.start',
        targetType: 'conversation',
        targetId: conversation.id,
        metadata: { patientId: p.id },
      });
    return (await conversationViews(ctx, [conversation]))[0]!;
  },
});

// ── Secretary AI suggestions ─────────────────────────────────────────────────────
const zProposalOut = z.object({
  id: z.string(),
  actionId: z.string(),
  summary: z.string(),
  effects: z.array(z.string()),
  input: z.unknown(),
  rationale: z.string(),
  status: z.enum(['pending', 'executed', 'rejected', 'failed']),
  errorCode: z.string().nullable(),
});
const zSuggestion = z.object({
  id: zId(),
  conversationId: zId(),
  status: z.enum(['ready', 'sent', 'dismissed', 'superseded']),
  text: z.string().nullable(),
  intent: z.string().nullable(),
  proposals: z.array(zProposalOut),
  requestedBy: zId().nullable(),
  cost: z.object({ amountCents: z.number().int(), currency: z.string() }),
  createdAt: zIso(),
});

async function suggestionOut(ctx: ActionContext, s: typeof messagingSuggestions.$inferSelect) {
  const { proposalEffects } = await import('../../ai/effects');
  const { registry } = await import('../../registry');
  const proposals = await openProposals(ctx.services, s);
  return {
    id: s.id,
    conversationId: s.conversationId,
    status: s.status,
    text: await open(ctx.services, 'messaging_suggestions', 'draft', s.id, s.draftCiphertext),
    intent: s.intent,
    proposals: proposals.map((p) => ({
      id: p.id,
      actionId: p.actionId,
      summary: registry.get(p.actionId)?.summary[ctx.locale] ?? p.actionId,
      effects: proposalEffects(p.actionId, p.input, ctx.locale),
      input: p.input,
      rationale: p.rationale,
      status: p.status,
      errorCode: p.errorCode,
    })),
    requestedBy: s.requestedBy,
    cost: { amountCents: s.costCents, currency: s.currency },
    createdAt: iso(s.createdAt),
  };
}

async function loadSuggestion(ctx: ActionContext, id: string) {
  const [s] = await ctx.tx
    .select()
    .from(messagingSuggestions)
    .where(
      and(
        eq(messagingSuggestions.id, id),
        eq(messagingSuggestions.organizationId, orgOf(ctx)),
        isNull(messagingSuggestions.deletedAt),
      ),
    )
    .for('update');
  if (!s) throw new AppError('not_found', { details: { resource: 'suggestion' } });
  const conv = await loadConversation(ctx, s.conversationId, 'messaging.suggestion.use');
  return { s, conv };
}

export const latestSuggestion = defineAction({
  id: 'messaging.suggestions.latest',
  method: 'GET',
  path: '/messaging/conversations/{conversationId}/suggestion',
  summary: S(
    'Sugestão de resposta da Secretária IA',
    'The Secretary AI’s suggested reply',
    'Sugerencia de respuesta de la Secretaria IA',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'messaging.suggestion.use',
  scope: ownScope,
  audit: 'none',
  ai: 'never',
  input: z.object({ conversationId: zId() }),
  output: z.object({ suggestion: zSuggestion.nullable() }),
  handler: async (ctx, input) => {
    const conv = await loadConversation(ctx, input.conversationId, 'messaging.suggestion.use');
    const [s] = await ctx.tx
      .select()
      .from(messagingSuggestions)
      .where(
        and(
          eq(messagingSuggestions.conversationId, conv.id),
          eq(messagingSuggestions.status, 'ready'),
          isNull(messagingSuggestions.deletedAt),
        ),
      )
      .orderBy(desc(messagingSuggestions.createdAt))
      .limit(1);
    return { suggestion: s ? await suggestionOut(ctx, s) : null };
  },
});

export const requestSuggestion = defineAction({
  id: 'messaging.suggestions.create',
  method: 'POST',
  path: '/messaging/conversations/{conversationId}/suggestions',
  summary: S(
    'Pedir uma sugestão à Secretária IA',
    'Ask the Secretary AI for a suggestion',
    'Pedir una sugerencia a la Secretaria IA',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'messaging.suggestion.use',
  scope: ownScope,
  audit: 'mutation',
  spend: { meter: 'ai.tokens.output' },
  ai: 'never',
  rateLimit: { max: 20, windowSeconds: 60, by: 'user' },
  input: z.object({ conversationId: zId() }),
  output: zSuggestion,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const conv = await loadConversation(ctx, input.conversationId, 'messaging.suggestion.use');
    const d = await draftSuggestion(ctx.services, conv.id, { requestedBy: actor.userId });
    const [s] = await ctx.tx
      .select()
      .from(messagingSuggestions)
      .where(eq(messagingSuggestions.id, d.suggestion.id));
    return suggestionOut(ctx, s ?? d.suggestion);
  },
});

export const sendSuggestion = defineAction({
  id: 'messaging.suggestions.send',
  method: 'POST',
  path: '/messaging/suggestions/{suggestionId}/send',
  summary: S(
    'Enviar a resposta sugerida (você aprova)',
    'Send the suggested reply (you approve)',
    'Enviar la respuesta sugerida (usted aprueba)',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'messaging.conversation.reply',
  scope: ownScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ suggestionId: zId(), text: z.string().trim().min(1).max(4096).optional() }),
  output: z.object({
    messageId: zId(),
    channel: z.enum(['whatsapp', 'email', 'portal']),
    edited: z.boolean(),
  }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const { s, conv } = await loadSuggestion(ctx, input.suggestionId);
    if (!(await canOnConversation(ctx, 'messaging.conversation.reply', conv)))
      throw new AppError('permission_denied', { details: { permission: 'messaging.conversation.reply' } });
    if (s.status !== 'ready') throw new AppError('invalid_state', { details: { status: s.status } });
    const draft = (await open(ctx.services, 'messaging_suggestions', 'draft', s.id, s.draftCiphertext)) ?? '';
    const text = input.text ?? draft;
    const [contact] = await ctx.tx
      .select()
      .from(messagingContacts)
      .where(eq(messagingContacts.id, conv.contactId));
    const out = await queueOutbound(dbCtx(ctx), {
      conversation: conv,
      contact: contact!,
      text,
      authorType: 'user',
      authorUserId: actor.userId,
      purpose: 'secretary',
      strict: true,
      source: { type: 'messaging_suggestion', id: s.id },
    });
    await ctx.tx
      .update(messagingSuggestions)
      .set({
        status: 'sent',
        decidedBy: actor.userId,
        decidedAt: ctx.services.now(),
        sentMessageId: out.message.id,
      })
      .where(eq(messagingSuggestions.id, s.id));
    if (!conv.assignedTo)
      await ctx.tx
        .update(conversations)
        .set({ assignedTo: actor.userId, assignedAt: ctx.services.now(), assignedBy: actor.userId })
        .where(eq(conversations.id, conv.id));
    const edited = text !== draft;
    await ctx.audit({
      action: 'messaging.suggestions.send',
      targetType: 'messaging_suggestion',
      targetId: s.id,
      metadata: { conversationId: conv.id, messageId: out.message.id, edited },
    });
    return { messageId: out.message.id, channel: out.channel, edited };
  },
});

export const dismissSuggestion = defineAction({
  id: 'messaging.suggestions.dismiss',
  method: 'POST',
  path: '/messaging/suggestions/{suggestionId}/dismiss',
  summary: S('Descartar a sugestão', 'Dismiss the suggestion', 'Descartar la sugerencia'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'messaging.suggestion.use',
  scope: ownScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ suggestionId: zId() }),
  output: okOutput,
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const { s, conv } = await loadSuggestion(ctx, input.suggestionId);
    if (s.status !== 'ready') throw new AppError('invalid_state', { details: { status: s.status } });
    await ctx.tx
      .update(messagingSuggestions)
      .set({ status: 'dismissed', decidedBy: actor.userId, decidedAt: ctx.services.now() })
      .where(eq(messagingSuggestions.id, s.id));
    await ctx.tx.update(conversations).set({ suggestionReady: false }).where(eq(conversations.id, conv.id));
    publishConversation(dbCtx(ctx), conv, 'suggestion.dismissed', { suggestionId: s.id });
    return OK;
  },
});

/** Runs a proposed action as the confirming person (their permissions, step-up and spend checks apply). */
export const decideProposal = defineAction({
  id: 'messaging.suggestions.decide',
  method: 'POST',
  path: '/messaging/suggestions/{suggestionId}/proposals/{proposalId}',
  summary: S(
    'Confirmar ou recusar uma ação proposta pela Secretária IA',
    'Confirm or reject an action the Secretary AI proposed',
    'Confirmar o rechazar una acción propuesta por la Secretaria IA',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'messaging.suggestion.use',
  scope: ownScope,
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ suggestionId: zId(), proposalId: z.uuid(), decision: z.enum(['confirm', 'reject']) }),
  output: z.object({
    status: z.enum(['executed', 'rejected', 'failed']),
    errorCode: z.string().nullable(),
    result: z.unknown(),
  }),
  handler: async (ctx, input) => {
    const actor = requireActor(ctx);
    const { s } = await loadSuggestion(ctx, input.suggestionId);
    const proposals = await openProposals(ctx.services, s);
    const p = proposals.find((x) => x.id === input.proposalId);
    if (!p) throw new AppError('not_found', { details: { resource: 'proposal' } });
    if (p.status !== 'pending') throw new AppError('proposal_not_pending');
    let result: unknown = null;
    let status: StoredProposal['status'] = input.decision === 'reject' ? 'rejected' : 'executed';
    if (input.decision === 'confirm') {
      const { registry } = await import('../../registry');
      const action = registry.get(p.actionId);
      if (!action || action.ai !== 'propose')
        throw new AppError('ai_not_allowed', { details: { actionId: p.actionId } });
      try {
        result = (
          await executeAction(action, p.input, {
            services: ctx.services,
            actor,
            tenant: ctx.tenant,
            request: ctx.request,
            locale: ctx.locale,
          })
        ).output;
      } catch (error) {
        if (!isAppError(error)) throw error;
        if (error.code === 'step_up_required' || error.code === 'permission_denied') throw error;
        status = 'failed';
        p.errorCode = error.code;
      }
    }
    p.status = status;
    p.decidedBy = actor.userId;
    p.decidedAt = iso(ctx.services.now());
    await ctx.tx
      .update(messagingSuggestions)
      .set({
        proposalsCiphertext: seal(
          ctx.services,
          'messaging_suggestions',
          'proposals',
          s.id,
          JSON.stringify(proposals),
        ),
      })
      .where(eq(messagingSuggestions.id, s.id));
    await ctx.audit({
      action: `messaging.suggestions.${input.decision}`,
      targetType: 'messaging_suggestion',
      targetId: s.id,
      metadata: { proposalId: p.id, actionId: p.actionId, status, errorCode: p.errorCode },
    });
    return { status, errorCode: p.errorCode, result };
  },
});

// ── Quick replies ────────────────────────────────────────────────────────────────
const zQuickReply = z.object({
  id: zId(),
  clinicId: zId().nullable(),
  title: z.string(),
  body: z.string(),
  icon: z.string().nullable(),
  position: z.number().int(),
  archived: z.boolean(),
});
const qrOut = (q: typeof quickReplies.$inferSelect) => ({
  id: q.id,
  clinicId: q.clinicId,
  title: q.title,
  body: q.body,
  icon: q.icon,
  position: q.position,
  archived: !!q.deletedAt,
});

export const listQuickReplies = defineAction({
  id: 'messaging.quick_replies.list',
  method: 'GET',
  path: '/messaging/quick-replies',
  summary: S('Respostas rápidas', 'Quick replies', 'Respuestas rápidas'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'messaging.conversation.reply',
  scope: ownScope,
  audit: 'none',
  ai: 'read',
  input: z.object({ includeArchived: z.coerce.boolean().default(false) }),
  output: z.object({ items: z.array(zQuickReply) }),
  handler: async (ctx, input) => {
    const rows = await ctx.tx
      .select()
      .from(quickReplies)
      .where(
        and(
          eq(quickReplies.organizationId, orgOf(ctx)),
          or(isNull(quickReplies.clinicId), eq(quickReplies.clinicId, ctx.tenant.clinicId!)),
          input.includeArchived ? undefined : isNull(quickReplies.deletedAt),
        ),
      )
      .orderBy(quickReplies.position, quickReplies.title);
    return { items: rows.map(qrOut) };
  },
});

const zQrIn = {
  title: z.string().trim().min(1).max(60),
  body: z.string().trim().min(1).max(4000),
  icon: z.string().max(40).nullish(),
  position: z.number().int().min(0).max(1000).default(0),
  allUnits: z.boolean().default(false),
};

export const createQuickReply = defineAction({
  id: 'messaging.quick_replies.create',
  method: 'POST',
  path: '/messaging/quick-replies',
  summary: S('Criar resposta rápida', 'Create a quick reply', 'Crear respuesta rápida'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'messaging.quick_reply.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object(zQrIn),
  output: zQuickReply,
  handler: async (ctx, input) => {
    if (
      input.allUnits &&
      !ctx.perms!.can('messaging.quick_reply.manage', { kind: 'organization', orgId: orgOf(ctx) })
    )
      throw new AppError('permission_denied', { details: { permission: 'messaging.quick_reply.manage' } });
    const [row] = await ctx.tx
      .insert(quickReplies)
      .values({
        organizationId: orgOf(ctx),
        clinicId: input.allUnits ? null : ctx.tenant.clinicId,
        title: input.title,
        body: input.body,
        icon: input.icon ?? null,
        position: input.position,
        id: newId(),
      })
      .returning();
    return qrOut(row!);
  },
});

async function loadQr(ctx: ActionContext, id: string) {
  const [q] = await ctx.tx
    .select()
    .from(quickReplies)
    .where(and(eq(quickReplies.id, id), eq(quickReplies.organizationId, orgOf(ctx))));
  if (!q || (q.clinicId && q.clinicId !== ctx.tenant.clinicId))
    throw new AppError('not_found', { details: { resource: 'quick_reply' } });
  if (
    !q.clinicId &&
    !ctx.perms!.can('messaging.quick_reply.manage', { kind: 'organization', orgId: orgOf(ctx) })
  )
    throw new AppError('permission_denied', { details: { permission: 'messaging.quick_reply.manage' } });
  return q;
}

export const updateQuickReply = defineAction({
  id: 'messaging.quick_replies.update',
  method: 'PATCH',
  path: '/messaging/quick-replies/{quickReplyId}',
  summary: S('Editar resposta rápida', 'Edit a quick reply', 'Editar respuesta rápida'),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'messaging.quick_reply.manage',
  audit: 'mutation',
  ai: 'propose',
  input: z.object({
    quickReplyId: zId(),
    title: zQrIn.title.optional(),
    body: zQrIn.body.optional(),
    icon: zQrIn.icon,
    position: z.number().int().min(0).max(1000).optional(),
  }),
  output: zQuickReply,
  handler: async (ctx, input) => {
    const q = await loadQr(ctx, input.quickReplyId);
    const [row] = await ctx.tx
      .update(quickReplies)
      .set({
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.body !== undefined ? { body: input.body } : {}),
        ...(input.icon !== undefined ? { icon: input.icon ?? null } : {}),
        ...(input.position !== undefined ? { position: input.position } : {}),
      })
      .where(eq(quickReplies.id, q.id))
      .returning();
    await ctx.audit({
      action: 'messaging.quick_replies.update',
      targetType: 'quick_reply',
      targetId: q.id,
      before: qrOut(q),
      after: qrOut(row!),
    });
    return qrOut(row!);
  },
});

export const archiveQuickReply = defineAction({
  id: 'messaging.quick_replies.archive',
  method: 'POST',
  path: '/messaging/quick-replies/{quickReplyId}/archive',
  summary: S(
    'Arquivar ou restaurar resposta rápida',
    'Archive or restore a quick reply',
    'Archivar o restaurar respuesta rápida',
  ),
  tags: TAGS,
  auth: 'session',
  tenant: 'clinic',
  permission: 'messaging.quick_reply.manage',
  audit: 'mutation',
  ai: 'never',
  successStatus: 200,
  input: z.object({ quickReplyId: zId(), archived: z.boolean() }),
  output: zQuickReply,
  handler: async (ctx, input) => {
    const q = await loadQr(ctx, input.quickReplyId);
    const [row] = await ctx.tx
      .update(quickReplies)
      .set(
        input.archived ? { deletedAt: ctx.services.now(), deletedBy: ctx.actor?.userId ?? null, deletionReason: 'archived' } : { deletedAt: null },
      )
      .where(eq(quickReplies.id, q.id))
      .returning();
    return qrOut(row!);
  },
});
