import { L, registerMessages } from '../../i18n/index';
import { defineNotificationCategory } from '../../platform/notifications';
import { defineRealtimeTopic } from '../../platform/realtime';

/** Server texts, notification categories and the realtime topic of Emergency Assist. */
registerMessages({
  'permissions.module.emergency': L('Assistência de emergência', 'Emergency Assist', 'Asistencia de emergencia'),
  'errors.protocol_not_approved': L(
    'Este protocolo ainda não foi aprovado pelo responsável técnico da clínica.',
    'This protocol has not been approved by the clinic’s medical lead yet.',
    'Este protocolo aún no fue aprobado por el responsable técnico de la clínica.',
  ),
});

/** An incident started: the named responders are called, with escalation until someone takes over. */
export const INCIDENT_CATEGORY = defineNotificationCategory({
  key: 'emergency.incident',
  label: L('Intercorrências (emergência)', 'Incidents (emergency)', 'Incidentes (emergencia)'),
  description: L(
    'Quando uma intercorrência começa na unidade e você está na escala de atendimento.',
    'When an incident starts in the unit and you are on the response rota.',
    'Cuando un incidente empieza en la unidad y usted está en la escala de atención.',
  ),
  audience: 'staff',
  defaults: { inApp: true, push: true, email: false },
  required: true,
  urgent: true,
  pushPrivacy: 'generic',
});

/** A protocol version waits for the medical lead's approval. */
export const PROTOCOL_REVIEW_CATEGORY = defineNotificationCategory({
  key: 'emergency.protocol_review',
  label: L('Protocolos de emergência para aprovar', 'Emergency protocols to approve', 'Protocolos de emergencia por aprobar'),
  description: L(
    'Quando um protocolo de emergência novo ou alterado aguarda a sua aprovação.',
    'When a new or changed emergency protocol waits for your approval.',
    'Cuando un protocolo de emergencia nuevo o modificado espera su aprobación.',
  ),
  audience: 'staff',
  defaults: { inApp: true, push: true, email: true },
  pushPrivacy: 'full',
});

/** One unit's incidents (opened, events, taken over, closed). */
export const EMERGENCY_TOPIC = defineRealtimeTopic({ topic: 'emergency', level: 'clinic', permission: 'emergency.assist.use' });
