import type { ModulePermissions } from '../../permissions/build2-types';
import { ALL, ALL_OWN, C, L, O, P, at } from '../../permissions/build2-types';

/**
 * Emergency Assist: protocols, referral contacts, incidents: permissions (merged into the catalog by
 * catalog-build2.ts). Using Emergency Assist (approved protocols, contacts, recording an incident) is
 * separate from managing protocols, and approving a protocol version is reserved to whom the clinic
 * names as its medical lead (sensitive: step-up).
 */
export const permissions: ModulePermissions = {
  defs: [
    ['emergency.assist.use', ALL, L('Usar a Assistência de emergência (protocolos aprovados, contatos, registro da intercorrência)', 'Use Emergency Assist (approved protocols, contacts, incident record)', 'Usar la Asistencia de emergencia (protocolos aprobados, contactos, registro del incidente)')],
    ['emergency.protocol.read', ALL, L('Ver os protocolos de emergência, versões e rascunhos', 'View emergency protocols, versions and drafts', 'Ver los protocolos de emergencia, versiones y borradores')],
    ['emergency.protocol.manage', [P, O, C], L('Instalar, escrever e arquivar protocolos de emergência', 'Install, write and archive emergency protocols', 'Instalar, escribir y archivar protocolos de emergencia')],
    ['emergency.protocol.approve', [P, O, C], L('Aprovar protocolos de emergência (responsável técnico)', 'Approve emergency protocols (medical lead)', 'Aprobar protocolos de emergencia (responsable técnico)'), { sensitive: true }],
    ['emergency.contact.manage', [P, O, C], L('Gerenciar os contatos de referência', 'Manage referral contacts', 'Gestionar los contactos de referencia')],
    ['emergency.incident.read', ALL_OWN, L('Ver intercorrências e suas linhas do tempo', 'View incidents and their timelines', 'Ver incidentes y sus líneas de tiempo')],
    ['emergency.incident.respond', [P, O, C], L('Ser acionado(a) em intercorrências e assumir o atendimento', 'Be called on incidents and take over', 'Ser llamado(a) en incidentes y asumir la atención')],
    ['emergency.settings.manage', [P, O, C], L('Definir quem é acionado e a escalada', 'Set who is called and the escalation', 'Definir a quién se llama y la escalada')],
  ],
  roles: {
    unit_manager: at('clinic', [
      'emergency.assist.use',
      'emergency.protocol.read',
      'emergency.protocol.manage',
      'emergency.contact.manage',
      'emergency.incident.read',
      'emergency.incident.respond',
      'emergency.settings.manage',
    ]),
    professional: [...at('clinic', ['emergency.assist.use', 'emergency.protocol.read', 'emergency.incident.respond']), ...at('own', ['emergency.incident.read'])],
    reception: [...at('clinic', ['emergency.assist.use']), ...at('own', ['emergency.incident.read'])],
  },
};
