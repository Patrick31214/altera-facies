import { ALL, C, L, O, OWN, P, at, type ModulePermissions } from '../../permissions/build2-types';

/**
 * Business AI and Marketing AI: permissions (merged into the catalog by catalog-build2.ts). Default
 * deny: reading insights, seeing who is in an audience, drafting, confirming the send (which spends
 * money and messages patients: sensitive, step-up) and stopping are separate keys.
 */
const INSIGHT_READ = 'marketing.insight.read';
const INSIGHT_MANAGE = 'marketing.insight.manage';
const SETTINGS_MANAGE = 'marketing.settings.manage';
const AI_USE = 'marketing.ai.use';
const SEGMENT_READ = 'marketing.segment.read';
const SEGMENT_MANAGE = 'marketing.segment.manage';
const AUDIENCE_READ = 'marketing.audience.read';
const PREFERENCE_READ = 'marketing.preference.read';
const PREFERENCE_MANAGE = 'marketing.preference.manage';
const CAMPAIGN_READ = 'marketing.campaign.read';
const CAMPAIGN_WRITE = 'marketing.campaign.write';
const CAMPAIGN_SEND = 'marketing.campaign.send';
const CAMPAIGN_STOP = 'marketing.campaign.stop';
const PORTAL_PREFERENCE = 'marketing.portal.preference';

export const MARKETING_PERMISSIONS = {
  INSIGHT_READ,
  INSIGHT_MANAGE,
  SETTINGS_MANAGE,
  AI_USE,
  SEGMENT_READ,
  SEGMENT_MANAGE,
  AUDIENCE_READ,
  PREFERENCE_READ,
  PREFERENCE_MANAGE,
  CAMPAIGN_READ,
  CAMPAIGN_WRITE,
  CAMPAIGN_SEND,
  CAMPAIGN_STOP,
  PORTAL_PREFERENCE,
} as const;

export const permissions: ModulePermissions = {
  defs: [
    [INSIGHT_READ, ALL, L('Ver os insights do negócio', 'View business insights', 'Ver los insights del negocio')],
    [INSIGHT_MANAGE, ALL, L('Adiar e restaurar insights', 'Snooze and restore insights', 'Posponer y restaurar insights')],
    [SETTINGS_MANAGE, [P, O], L('Configurar intervalos de manutenção, horários e limites de campanhas', 'Configure maintenance intervals, campaign hours and limits', 'Configurar intervalos de mantenimiento, horarios y límites de campañas')],
    [AI_USE, ALL, L('Pedir análises e rascunhos à IA de marketing (tem custo)', 'Ask the marketing AI for analyses and drafts (has a cost)', 'Pedir análisis y borradores a la IA de marketing (tiene costo)')],
    [SEGMENT_READ, ALL, L('Ver públicos e suas contagens', 'View audiences and their counts', 'Ver públicos y sus conteos')],
    [SEGMENT_MANAGE, ALL, L('Criar, editar e arquivar públicos', 'Create, edit and archive audiences', 'Crear, editar y archivar públicos')],
    [AUDIENCE_READ, ALL, L('Ver quais pacientes estão em um público', 'See which patients are in an audience', 'Ver qué pacientes están en un público')],
    [PREFERENCE_READ, ALL, L('Ver as preferências de marketing do paciente', 'View the patient’s marketing preferences', 'Ver las preferencias de marketing del paciente')],
    [PREFERENCE_MANAGE, ALL, L('Registrar aceite ou recusa de marketing por canal', 'Record marketing opt-in or opt-out per channel', 'Registrar aceptación o rechazo de marketing por canal')],
    [CAMPAIGN_READ, ALL, L('Ver campanhas e resultados', 'View campaigns and results', 'Ver campañas y resultados')],
    [CAMPAIGN_WRITE, ALL, L('Criar, editar e enviar campanhas para revisão', 'Create, edit and submit campaigns for review', 'Crear, editar y enviar campañas a revisión')],
    [CAMPAIGN_SEND, ALL, L('Aprovar o custo e confirmar o envio de campanhas', 'Approve the cost and confirm sending campaigns', 'Aprobar el costo y confirmar el envío de campañas'), { sensitive: true }],
    [CAMPAIGN_STOP, ALL, L('Interromper campanhas em andamento', 'Stop running campaigns', 'Detener campañas en curso')],
    // The patient portal: the patient's own marketing preferences (self-service).
    [PORTAL_PREFERENCE, [OWN], L('Escolher receber ou não comunicações de marketing', 'Choose whether to receive marketing communications', 'Elegir recibir o no comunicaciones de marketing'), { selfService: true }],
  ],
  roles: {
    unit_manager: at(C, [
      INSIGHT_READ,
      INSIGHT_MANAGE,
      AI_USE,
      SEGMENT_READ,
      SEGMENT_MANAGE,
      AUDIENCE_READ,
      PREFERENCE_READ,
      PREFERENCE_MANAGE,
      CAMPAIGN_READ,
      CAMPAIGN_WRITE,
      CAMPAIGN_SEND,
      CAMPAIGN_STOP,
    ]),
    professional: at(C, [INSIGHT_READ, PREFERENCE_READ, PREFERENCE_MANAGE]),
    reception: at(C, [INSIGHT_READ, SEGMENT_READ, CAMPAIGN_READ, PREFERENCE_READ, PREFERENCE_MANAGE]),
    finance: at(O, [INSIGHT_READ, CAMPAIGN_READ]),
  },
};
