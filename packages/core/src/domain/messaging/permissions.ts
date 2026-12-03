import { ALL, ALL_OWN, C, L, O, OWN, P, at, type ModulePermissions } from '../../permissions/build2-types';

/**
 * WhatsApp (Cloud API) and the Secretary AI inbox: permissions (merged into the catalog by
 * catalog-build2.ts). "own" conversations are the ones assigned to the person or of patients
 * they are responsible for.
 */
export const permissions: ModulePermissions = {
  defs: [
    [
      'messaging.conversation.read',
      ALL_OWN,
      L(
        'Ver conversas da caixa de mensagens',
        'View inbox conversations',
        'Ver conversaciones de la bandeja de mensajes',
      ),
    ],
    [
      'messaging.conversation.reply',
      ALL_OWN,
      L(
        'Responder pacientes e contatos',
        'Reply to patients and contacts',
        'Responder a pacientes y contactos',
      ),
    ],
    [
      'messaging.conversation.assign',
      ALL,
      L(
        'Atribuir conversas a outra pessoa',
        'Assign conversations to someone else',
        'Asignar conversaciones a otra persona',
      ),
    ],
    [
      'messaging.conversation.manage',
      ALL,
      L(
        'Encerrar, reabrir e vincular conversas a pacientes',
        'Close, reopen and link conversations to patients',
        'Cerrar, reabrir y vincular conversaciones a pacientes',
      ),
    ],
    [
      'messaging.note.write',
      ALL_OWN,
      L(
        'Escrever notas internas nas conversas',
        'Write internal notes in conversations',
        'Escribir notas internas en conversaciones',
      ),
    ],
    [
      'messaging.suggestion.use',
      ALL_OWN,
      L(
        'Pedir e usar sugestões da Secretária IA',
        'Request and use Secretary AI suggestions',
        'Pedir y usar sugerencias de la Secretaria IA',
      ),
    ],
    [
      'messaging.media.send',
      ALL_OWN,
      L(
        'Enviar fotos, vídeos e documentos ao paciente',
        'Send photos, videos and documents to the patient',
        'Enviar fotos, videos y documentos al paciente',
      ),
    ],
    [
      'messaging.quick_reply.manage',
      [P, O, C],
      L('Gerenciar respostas rápidas', 'Manage quick replies', 'Gestionar respuestas rápidas'),
    ],
    [
      'messaging.template.manage',
      [P, O, C],
      L(
        'Gerenciar modelos de mensagem do WhatsApp',
        'Manage WhatsApp message templates',
        'Gestionar plantillas de mensajes de WhatsApp',
      ),
    ],
    [
      'messaging.settings.read',
      [P, O, C],
      L('Ver configurações de mensagens', 'View messaging settings', 'Ver configuración de mensajes'),
    ],
    [
      'messaging.settings.manage',
      [P, O, C],
      L(
        'Configurar automações, horários e escalonamento das mensagens',
        'Configure messaging automations, hours and escalation',
        'Configurar automatizaciones, horarios y escalamiento de mensajes',
      ),
      { sensitive: true },
    ],
    [
      'messaging.channel.manage',
      [P, O],
      L(
        'Conectar e desconectar números de WhatsApp',
        'Connect and disconnect WhatsApp numbers',
        'Conectar y desconectar números de WhatsApp',
      ),
      { sensitive: true },
    ],
    [
      'messaging.unrouted.manage',
      [P],
      L(
        'Encaminhar mensagens do número da plataforma sem clínica',
        'Route platform-number messages without a clinic',
        'Encaminar mensajes del número de la plataforma sin clínica',
      ),
    ],
    // The patient portal (self-service, every signed-in patient over their own messages).
    [
      'messaging.portal.use',
      [OWN],
      L(
        'Ler e responder às próprias mensagens no portal',
        'Read and answer own messages in the portal',
        'Leer y responder los propios mensajes en el portal',
      ),
      { selfService: true },
    ],
  ],
  roles: {
    unit_manager: at(C, [
      'messaging.conversation.read',
      'messaging.conversation.reply',
      'messaging.conversation.assign',
      'messaging.conversation.manage',
      'messaging.note.write',
      'messaging.suggestion.use',
      'messaging.media.send',
      'messaging.quick_reply.manage',
      'messaging.template.manage',
      'messaging.settings.read',
      'messaging.settings.manage',
    ]),
    professional: [
      ...at(OWN, [
        'messaging.conversation.read',
        'messaging.conversation.reply',
        'messaging.note.write',
        'messaging.suggestion.use',
        'messaging.media.send',
      ]),
    ],
    reception: at(C, [
      'messaging.conversation.read',
      'messaging.conversation.reply',
      'messaging.conversation.assign',
      'messaging.conversation.manage',
      'messaging.note.write',
      'messaging.suggestion.use',
      'messaging.media.send',
      'messaging.quick_reply.manage',
      'messaging.settings.read',
    ]),
    platform_support: at(P, ['messaging.unrouted.manage']),
  },
};
