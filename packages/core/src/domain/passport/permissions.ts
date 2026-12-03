import { ALL_OWN, C, L, O, OWN, P, at, type ModulePermissions } from '../../permissions/build2-types';

/** Permission keys of the Beauty Passport. */
export const PASSPORT_PERMS = {
  /** See a patient's Passport (sessions, products and lots, alerts) in the record. */
  READ: 'passport.passport.read',
  /** See the patient's share links and who opened them. */
  LINK_READ: 'passport.link.read',
  /** Create a share link on the patient's behalf (with the recorded reason and the patient's consent). */
  LINK_CREATE: 'passport.link.create',
  LINK_REVOKE: 'passport.link.revoke',
  /** The organization's rules for share links (longest validity, patients may share). */
  SETTINGS: 'passport.settings.manage',
  /** Self-service: the signed-in patient shares their own Passport (portal realm). */
  PORTAL: 'passport.portal.share',
} as const;

/**
 * The Beauty Passport: permissions (merged into the catalog by catalog-build2.ts). The Passport is
 * clinical content (procedures, lots, alerts): "own" grants cover the patients the person is
 * responsible for or treated. Reception does not see it.
 */
export const permissions: ModulePermissions = {
  defs: [
    [PASSPORT_PERMS.READ, ALL_OWN, L('Ver o Beauty Passport do paciente', 'View the patient’s Beauty Passport', 'Ver el Beauty Passport del paciente')],
    [PASSPORT_PERMS.LINK_READ, ALL_OWN, L('Ver os links de compartilhamento do Passport e quem os abriu', 'View Passport share links and who opened them', 'Ver los enlaces del Passport y quién los abrió')],
    [PASSPORT_PERMS.LINK_CREATE, ALL_OWN, L('Criar link do Passport em nome do paciente (fica registrado)', 'Create a Passport link on the patient’s behalf (recorded)', 'Crear un enlace del Passport en nombre del paciente (queda registrado)')],
    [PASSPORT_PERMS.LINK_REVOKE, ALL_OWN, L('Revogar links do Passport', 'Revoke Passport links', 'Revocar enlaces del Passport')],
    [PASSPORT_PERMS.SETTINGS, [P, O], L('Definir as regras dos links do Passport', 'Set the rules of Passport links', 'Definir las reglas de los enlaces del Passport')],
    [PASSPORT_PERMS.PORTAL, [OWN], L('Compartilhar o próprio Passport (paciente)', 'Share one’s own Passport (patient)', 'Compartir el propio Passport (paciente)'), { selfService: true }],
  ],
  roles: {
    unit_manager: at(C, [PASSPORT_PERMS.READ, PASSPORT_PERMS.LINK_READ, PASSPORT_PERMS.LINK_CREATE, PASSPORT_PERMS.LINK_REVOKE]),
    professional: at(OWN, [PASSPORT_PERMS.READ, PASSPORT_PERMS.LINK_READ, PASSPORT_PERMS.LINK_CREATE, PASSPORT_PERMS.LINK_REVOKE]),
  },
};
