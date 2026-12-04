import { ALL, C, L, O, OWN, P, at, type ModulePermissions } from '../../permissions/build2-types';

/** Permission keys of the LGPD module (data subject rights). */
export const LGPD_PERMS = {
  /** See the privacy requests queue and the requests on a patient's record. */
  REQUEST_READ: 'lgpd.request.read',
  /** Register a request the patient made outside the portal (in person, by e-mail), with the reason. */
  REQUEST_CREATE: 'lgpd.request.create',
  /** Assign, accept (apply the correction) or reject a request with its legal basis. */
  REQUEST_DECIDE: 'lgpd.request.decide',
  /** Download a patient's data export (confirmed with a fresh second factor). */
  EXPORT_DOWNLOAD: 'lgpd.export.download',
  /** The data protection officer ("encarregado") and the privacy rules shown to patients. */
  SETTINGS: 'lgpd.settings.manage',
  /** Self-service: the signed-in patient exercises their own rights (portal realm). */
  PORTAL: 'lgpd.portal.self',
} as const;

/**
 * LGPD: permissions (merged into the catalog by catalog-build2.ts). Requests carry personal and
 * health data, so deciding and downloading are sensitive (a recent second factor is required).
 * Reception may register a request received at the desk and follow the queue; unit managers
 * decide for their unit.
 */
export const permissions: ModulePermissions = {
  defs: [
    [LGPD_PERMS.REQUEST_READ, ALL, L('Ver os pedidos de privacidade (LGPD)', 'View privacy requests (LGPD)', 'Ver las solicitudes de privacidad (LGPD)')],
    [LGPD_PERMS.REQUEST_CREATE, ALL, L('Registrar pedido de privacidade em nome do paciente', 'Register a privacy request on the patient’s behalf', 'Registrar una solicitud de privacidad en nombre del paciente')],
    [LGPD_PERMS.REQUEST_DECIDE, ALL, L('Decidir pedidos de privacidade (aplicar correções, recusar com base legal)', 'Decide privacy requests (apply corrections, reject with a legal basis)', 'Decidir solicitudes de privacidad (aplicar correcciones, rechazar con base legal)'), { sensitive: true }],
    [LGPD_PERMS.EXPORT_DOWNLOAD, ALL, L('Baixar a exportação de dados de um paciente', 'Download a patient’s data export', 'Descargar la exportación de datos de un paciente'), { sensitive: true }],
    [LGPD_PERMS.SETTINGS, [P, O], L('Definir o encarregado de dados e as regras de privacidade', 'Set the data protection officer and privacy rules', 'Definir el encargado de datos y las reglas de privacidad')],
    [LGPD_PERMS.PORTAL, [OWN], L('Exercer os próprios direitos de titular (paciente)', 'Exercise one’s own data subject rights (patient)', 'Ejercer los propios derechos de titular (paciente)'), { selfService: true }],
  ],
  roles: {
    // Deciding a deletion ends the patient's revocable consents through the consent action's own permission.
    unit_manager: at(C, [LGPD_PERMS.REQUEST_READ, LGPD_PERMS.REQUEST_CREATE, LGPD_PERMS.REQUEST_DECIDE, LGPD_PERMS.EXPORT_DOWNLOAD, 'patients.consent.revoke']),
    reception: at(C, [LGPD_PERMS.REQUEST_READ, LGPD_PERMS.REQUEST_CREATE]),
  },
};
