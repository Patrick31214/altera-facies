import { L, registerMessages } from '../../i18n/index';
import { defineNotificationCategory } from '../../platform/notifications';
import { defineRealtimeTopic } from '../../platform/realtime';

/** Care AI notification categories, the realtime topic of the care dashboard and module labels. */
export const RED_FLAG = defineNotificationCategory({
  key: 'care.red_flag',
  label: L(
    'Sinal de alerta no pós-procedimento',
    'Warning sign after a procedure',
    'Señal de alerta posprocedimiento',
  ),
  description: L(
    'Quando a resposta de um paciente acompanhado tem um sinal de alerta. Chega mesmo no horário de silêncio.',
    'When a followed-up patient’s answer has a warning sign. Arrives even during quiet hours.',
    'Cuando la respuesta de un paciente en seguimiento tiene una señal de alerta. Llega incluso en horario de silencio.',
  ),
  audience: 'staff',
  defaults: { inApp: true, push: true, email: true },
  required: true,
  urgent: true,
  pushPrivacy: 'generic',
});

export const CARE_REPLY = defineNotificationCategory({
  key: 'care.reply',
  label: L(
    'Respostas e fotos dos pacientes acompanhados',
    'Answers and photos of followed-up patients',
    'Respuestas y fotos de pacientes en seguimiento',
  ),
  description: L(
    'Quando um paciente em acompanhamento responde algo que você precisa ver.',
    'When a followed-up patient answers something you need to see.',
    'Cuando un paciente en seguimiento responde algo que debe ver.',
  ),
  audience: 'staff',
  defaults: { inApp: true, push: true, email: false },
  pushPrivacy: 'generic',
});

export const CARE_ESCALATED = defineNotificationCategory({
  key: 'care.escalated',
  label: L('Alertas do Care AI escalados', 'Escalated Care AI alerts', 'Alertas de Care AI escalados'),
  description: L(
    'Quando um alerta não foi assumido a tempo pela profissional responsável e é escalado a você.',
    'When an alert was not taken in time by the responsible professional and is escalated to you.',
    'Cuando un alerta no fue asumido a tiempo por la profesional responsable y se le escala.',
  ),
  audience: 'staff',
  defaults: { inApp: true, push: true, email: true },
  required: true,
  urgent: true,
  pushPrivacy: 'generic',
});

export const CARE_PLAN_ISSUE = defineNotificationCategory({
  key: 'care.plan_issue',
  label: L(
    'Acompanhamentos que não puderam começar',
    'Follow-ups that could not start',
    'Seguimientos que no pudieron comenzar',
  ),
  description: L(
    'Sem consentimento do paciente ou sem canal para falar com ele.',
    'No patient consent or no channel to reach the patient.',
    'Sin consentimiento del paciente o sin canal para contactarlo.',
  ),
  audience: 'staff',
  defaults: { inApp: true, push: false, email: false },
  pushPrivacy: 'generic',
});

export const CARE_TOPIC = defineRealtimeTopic({
  topic: 'care',
  level: 'clinic',
  permission: 'care.plan.read',
});

registerMessages({
  'permissions.module.care': L(
    'Care AI (acompanhamento pós-procedimento)',
    'Care AI (post-procedure follow-up)',
    'Care AI (seguimiento posprocedimiento)',
  ),
});
