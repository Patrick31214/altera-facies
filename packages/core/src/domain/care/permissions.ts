import { ALL_OWN, C, L, O, OWN, P, at, type ModulePermissions } from '../../permissions/build2-types';

/**
 * Care AI follow-up from day 0 to day 5: permissions (merged into the catalog by
 * catalog-build2.ts). "own" plans are the ones the person is the responsible professional of.
 */
export const permissions: ModulePermissions = {
  defs: [
    [
      'care.plan.read',
      ALL_OWN,
      L(
        'Ver acompanhamentos pós-procedimento (Care AI)',
        'View post-procedure follow-ups (Care AI)',
        'Ver seguimientos posprocedimiento (Care AI)',
      ),
    ],
    [
      'care.plan.manage',
      ALL_OWN,
      L(
        'Iniciar, encerrar e reenviar acompanhamentos',
        'Start, end and resend follow-ups',
        'Iniciar, finalizar y reenviar seguimientos',
      ),
    ],
    [
      'care.alert.manage',
      ALL_OWN,
      L(
        'Assumir e resolver alertas do Care AI',
        'Take and resolve Care AI alerts',
        'Asumir y resolver alertas de Care AI',
      ),
    ],
    [
      'care.protocol.read',
      [P, O, C],
      L('Ver protocolos de cuidados', 'View care protocols', 'Ver protocolos de cuidados'),
    ],
    [
      'care.protocol.manage',
      [P, O],
      L(
        'Criar e editar protocolos de cuidados',
        'Create and edit care protocols',
        'Crear y editar protocolos de cuidados',
      ),
      { sensitive: true },
    ],
    // The patient portal's Care AI chat (self-service, the patient's own follow-ups).
    [
      'care.portal.use',
      [OWN],
      L(
        'Responder ao próprio acompanhamento no portal',
        'Answer own follow-up in the portal',
        'Responder al propio seguimiento en el portal',
      ),
      { selfService: true },
    ],
  ],
  roles: {
    unit_manager: at(C, ['care.plan.read', 'care.plan.manage', 'care.alert.manage', 'care.protocol.read']),
    professional: [
      ...at(OWN, ['care.plan.read', 'care.plan.manage', 'care.alert.manage']),
      ...at(C, ['care.protocol.read']),
    ],
    reception: at(C, ['care.plan.read']),
  },
};
