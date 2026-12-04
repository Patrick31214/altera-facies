import { ALL_OWN, C, L, OWN, at, type ModulePermissions } from '../../permissions/build2-types';

/** Permission keys of the patient portal module. */
export const PORTAL_PERMS = {
  /** Self-service: a signed-in patient over their own account and records (portal realm). */
  SELF: 'portal.self.use',
  ACCESS_READ: 'portal.access.read',
  ACCESS_INVITE: 'portal.access.invite',
  ACCESS_REVOKE: 'portal.access.revoke',
  PHOTO_SHARE: 'portal.photo.share',
} as const;

/**
 * The patient portal: permissions (merged into the catalog by catalog-build2.ts). Clinic staff
 * invite patients to the portal, revoke their access and choose which standardized photos the
 * patient sees; "own" covers the patients the person is responsible for (or treated).
 */
export const permissions: ModulePermissions = {
  defs: [
    [
      PORTAL_PERMS.SELF,
      [OWN],
      L('Usar o portal do paciente (os próprios dados)', 'Use the patient portal (own data)', 'Usar el portal del paciente (datos propios)'),
      { selfService: true },
    ],
    [
      PORTAL_PERMS.ACCESS_READ,
      ALL_OWN,
      L('Ver o acesso do paciente ao portal', 'View the patient’s portal access', 'Ver el acceso del paciente al portal'),
    ],
    [
      PORTAL_PERMS.ACCESS_INVITE,
      ALL_OWN,
      L('Convidar pacientes para o portal', 'Invite patients to the portal', 'Invitar pacientes al portal'),
    ],
    [
      PORTAL_PERMS.ACCESS_REVOKE,
      ALL_OWN,
      L('Revogar o acesso do paciente ao portal', 'Revoke a patient’s portal access', 'Revocar el acceso del paciente al portal'),
      { sensitive: true },
    ],
    [
      PORTAL_PERMS.PHOTO_SHARE,
      ALL_OWN,
      L('Mostrar fotos ao paciente no portal', 'Show photos to the patient in the portal', 'Mostrar fotos al paciente en el portal'),
    ],
  ],
  roles: {
    unit_manager: at(C, [PORTAL_PERMS.ACCESS_READ, PORTAL_PERMS.ACCESS_INVITE, PORTAL_PERMS.ACCESS_REVOKE, PORTAL_PERMS.PHOTO_SHARE]),
    professional: at(OWN, [PORTAL_PERMS.ACCESS_READ, PORTAL_PERMS.ACCESS_INVITE, PORTAL_PERMS.ACCESS_REVOKE, PORTAL_PERMS.PHOTO_SHARE]),
    reception: at(C, [PORTAL_PERMS.ACCESS_READ, PORTAL_PERMS.ACCESS_INVITE]),
  },
};
