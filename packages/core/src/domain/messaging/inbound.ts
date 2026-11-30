import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { conversations, messagingContacts, type Tx } from '@af/db';
import { L } from '../../i18n/index';
import { notify } from '../../platform/notifications';
import { ASSIGNED, INBOUND, NEW_CONVERSATION } from './notify';
import {
  clinicInfo,
  holders,
  loadSettings,
  slaDue,
  systemMessage,
  userNames,
  type ContactRow,
  type ConversationRow,
  type DbCtx,
  type MessageRow,
} from './store';

/**
 * What happens after a real inbound message (law 10: nobody is left unanswered): the
 * conversation reopens, its unanswered timer starts (opening hours respected), it gets an owner
 * by the clinic's rule (or the inbox team is told), people are notified, other modules (Care AI)
 * look at it, and the automations a human configured run in the worker.
 */
export const AUTOMATION_JOB = 'messaging.automation';
export const MEDIA_FETCH_JOB = 'messaging.media_fetch';

export type InboundHook = (
  c: DbCtx,
  conv: ConversationRow,
  message: MessageRow,
  contact: ContactRow,
) => Promise<void>;
const HOOKS: InboundHook[] = [];
/** Other modules look at inbound messages (Care AI follow-up replies). */
export function onInboundMessage(hook: InboundHook): void {
  HOOKS.push(hook);
}

const OPT_OUT = /^(stop|parar|pare|sair|cancelar|descadastrar|unsubscribe|baja|no más mensajes)\.?!?$/i;
const OPT_IN = /^(voltar|start|ativar|alta|reactivar)\.?!?$/i;

export async function afterInbound(
  c: DbCtx,
  conv: ConversationRow,
  message: MessageRow,
  contact: ContactRow,
  text: string | null,
): Promise<void> {
  const now = message.createdAt;
  // WhatsApp's 24-hour customer service window opens only with a WhatsApp message.
  if (message.channel === 'whatsapp')
    await c.tx
      .update(messagingContacts)
      .set({ lastInboundAt: now })
      .where(eq(messagingContacts.id, contact.id));
  if (text && OPT_OUT.test(text.trim()) && !contact.optedOutAt) {
    await c.tx
      .update(messagingContacts)
      .set({ optedOutAt: now, optOutSource: 'keyword' })
      .where(eq(messagingContacts.id, contact.id));
    await systemMessage(c, conv, 'opted_out');
  } else if (text && OPT_IN.test(text.trim()) && contact.optedOutAt) {
    await c.tx
      .update(messagingContacts)
      .set({ optedOutAt: null, optOutSource: null })
      .where(eq(messagingContacts.id, contact.id));
    await systemMessage(c, conv, 'opted_in');
  }
  if (message.kind === 'reaction') return;
  const settings = await loadSettings(c.tx, conv.organizationId, conv.clinicId);
  const clinic = await clinicInfo(c, conv.clinicId);
  const tz = clinic?.timeZone ?? 'America/Sao_Paulo';
  const [fresh] = await c.tx.select().from(conversations).where(eq(conversations.id, conv.id)).for('update');
  let current = fresh!;
  const startsWaiting = !current.awaitingSince;
  const patch: Partial<ConversationRow> = { aiHandled: false };
  if (current.status === 'closed') Object.assign(patch, { status: 'open', closedAt: null, closedBy: null });
  if (startsWaiting)
    Object.assign(patch, { awaitingSince: now, slaDueAt: slaDue(settings, tz, now), escalationLevel: 0 });
  // Owner by the clinic's rule (never the AI: a named human).
  let assignedNow: string | null = null;
  if (!current.assignedTo && settings.assignmentMode !== 'manual') {
    assignedNow =
      settings.assignmentMode === 'default_user'
        ? settings.defaultAssigneeId
        : await nextInRotation(
            c.tx,
            conv,
            await holders(c.services, 'messaging.conversation.reply', conv.organizationId, conv.clinicId),
          );
    if (assignedNow) Object.assign(patch, { assignedTo: assignedNow, assignedAt: now, assignedBy: null });
  }
  const [u] = await c.tx.update(conversations).set(patch).where(eq(conversations.id, conv.id)).returning();
  current = u!;
  if (assignedNow) {
    const names = await userNames(c.tx, [assignedNow]);
    await systemMessage(c, current, 'assigned_by_rule', {
      user: names.get(assignedNow) ?? null,
      userId: assignedNow,
    });
  }
  const link = `/mensagens/${conv.id}`;
  const who = { 'pt-BR': 'Nova mensagem', en: 'New message', es: 'Mensaje nuevo' };
  if (current.assignedTo) {
    await notify(c, {
      userIds: [current.assignedTo],
      category: assignedNow ? ASSIGNED.key : INBOUND.key,
      orgId: conv.organizationId,
      clinicId: conv.clinicId,
      title: assignedNow
        ? L(
            'Uma conversa foi atribuída a você',
            'A conversation was assigned to you',
            'Se le asignó una conversación',
          )
        : who,
      body: L(
        'Abra a conversa para responder.',
        'Open the conversation to answer.',
        'Abra la conversación para responder.',
      ),
      link,
      topic: `conversation:${conv.id}`,
      source: { type: 'conversation_message', id: message.id },
    });
  } else if (startsWaiting) {
    const team = await holders(
      c.services,
      'messaging.conversation.reply',
      conv.organizationId,
      conv.clinicId,
    );
    await notify(c, {
      userIds: team,
      category: NEW_CONVERSATION.key,
      orgId: conv.organizationId,
      clinicId: conv.clinicId,
      title: current.firstContact
        ? L(
            'Primeiro contato de um novo número',
            'First contact from a new number',
            'Primer contacto de un número nuevo',
          )
        : L('Mensagem sem responsável', 'Message without an owner', 'Mensaje sin responsable'),
      body: L(
        'Alguém da equipe precisa responder.',
        'Someone on the team needs to answer.',
        'Alguien del equipo debe responder.',
      ),
      link,
      topic: `conversation:${conv.id}`,
      source: { type: 'conversation_wait', id: `${conv.id}:${now.getTime()}` },
    });
  }
  for (const hook of HOOKS) await hook(c, current, message, contact);
  const automations =
    settings.autoDraft || settings.outsideHoursAckEnabled || settings.faqs.some((f) => f.autoAnswer);
  if (automations) {
    c.afterCommit(async () => {
      await c.services.jobs.enqueue(AUTOMATION_JOB, { messageId: message.id });
    });
  }
}

/** Round robin: the reply-capable member who was given a conversation least recently. */
async function nextInRotation(tx: Tx, conv: ConversationRow, people: string[]): Promise<string | null> {
  if (people.length === 0) return null;
  const rows = await tx
    .select({ userId: conversations.assignedTo, last: sql<Date>`max(${conversations.assignedAt})` })
    .from(conversations)
    .where(
      and(
        eq(conversations.clinicId, conv.clinicId),
        isNull(conversations.deletedAt),
        sql`${conversations.assignedTo} = any(${sql`array[${sql.join(
          people.map((p) => sql`${p}::uuid`),
          sql`, `,
        )}]`})`,
      ),
    )
    .groupBy(conversations.assignedTo)
    .orderBy(asc(sql`max(${conversations.assignedAt})`));
  const seen = new Map(rows.map((r) => [r.userId, r.last]));
  const never = people.find((p) => !seen.has(p));
  return never ?? rows[0]?.userId ?? people[0]!;
}
