import { L } from '../../i18n/index';
import { defineNotificationCategory } from '../../platform/notifications';

/**
 * Notification categories of the inbox (law 10: nobody is left unanswered). Message contents
 * are health data: pushes are generic on lock screens; the app shows the details after sign-in.
 */
export const NEW_CONVERSATION = defineNotificationCategory({
  key: 'messaging.new_conversation',
  label: L(
    'Novas mensagens sem responsável',
    'New messages without an owner',
    'Mensajes nuevos sin responsable',
  ),
  description: L(
    'Quando um paciente ou contato escreve e a conversa ainda não tem responsável.',
    'When a patient or contact writes and the conversation has no owner yet.',
    'Cuando un paciente o contacto escribe y la conversación aún no tiene responsable.',
  ),
  audience: 'staff',
  defaults: { inApp: true, push: true, email: false },
  pushPrivacy: 'generic',
});

export const ASSIGNED = defineNotificationCategory({
  key: 'messaging.assigned',
  label: L(
    'Conversas atribuídas a você',
    'Conversations assigned to you',
    'Conversaciones asignadas a usted',
  ),
  description: L(
    'Quando alguém (ou a regra da clínica) atribui uma conversa a você.',
    'When someone (or the clinic’s rule) assigns a conversation to you.',
    'Cuando alguien (o la regla de la clínica) le asigna una conversación.',
  ),
  audience: 'staff',
  defaults: { inApp: true, push: true, email: false },
  pushPrivacy: 'generic',
});

export const INBOUND = defineNotificationCategory({
  key: 'messaging.inbound',
  label: L(
    'Novas mensagens nas suas conversas',
    'New messages in your conversations',
    'Mensajes nuevos en sus conversaciones',
  ),
  description: L(
    'Quando um paciente responde em uma conversa sob sua responsabilidade.',
    'When a patient answers in a conversation you own.',
    'Cuando un paciente responde en una conversación bajo su responsabilidad.',
  ),
  audience: 'staff',
  defaults: { inApp: true, push: true, email: false },
  pushPrivacy: 'generic',
});

export const SLA_ESCALATED = defineNotificationCategory({
  key: 'messaging.sla_escalated',
  label: L(
    'Mensagens sem resposta (escalonamento)',
    'Unanswered messages (escalation)',
    'Mensajes sin respuesta (escalamiento)',
  ),
  description: L(
    'Quando uma conversa passa do prazo de resposta e é escalada a você.',
    'When a conversation passes its response time and is escalated to you.',
    'Cuando una conversación supera su plazo de respuesta y se le escala.',
  ),
  audience: 'staff',
  defaults: { inApp: true, push: true, email: true },
  required: true,
  pushPrivacy: 'generic',
});

export const CHANNEL_ISSUE = defineNotificationCategory({
  key: 'messaging.channel_issue',
  label: L('Problemas no canal de WhatsApp', 'WhatsApp channel issues', 'Problemas en el canal de WhatsApp'),
  description: L(
    'Número desconectado, token expirado ou modelo de mensagem recusado pela Meta.',
    'Number disconnected, token expired or message template rejected by Meta.',
    'Número desconectado, token vencido o plantilla rechazada por Meta.',
  ),
  audience: 'staff',
  defaults: { inApp: true, push: true, email: true },
  pushPrivacy: 'full',
});

export const UNROUTED = defineNotificationCategory({
  key: 'messaging.unrouted',
  label: L(
    'Mensagens no número da plataforma sem clínica',
    'Platform-number messages without a clinic',
    'Mensajes en el número de la plataforma sin clínica',
  ),
  description: L(
    'Alguém escreveu para o número compartilhado e nenhuma clínica foi identificada.',
    'Someone wrote to the shared number and no clinic was identified.',
    'Alguien escribió al número compartido y no se identificó ninguna clínica.',
  ),
  audience: 'platform',
  defaults: { inApp: true, push: true, email: true },
  required: true,
  pushPrivacy: 'generic',
});
