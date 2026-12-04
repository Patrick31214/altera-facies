import { ALL, ALL_OWN, at, C, L, O, P, type ModulePermissions } from '../../permissions/build2-types';

/**
 * Beauty Plan sending, the patient view, acceptance, signature and payment: permissions (merged
 * into the catalog by catalog-build2.ts). Reading and editing plans stay `plans.plan.read` and
 * `plans.plan.write` (the clinical catalog). Own grants cover the plans the person wrote.
 */
const SEND = 'plans.plan.send';
const ARCHIVE = 'plans.plan.archive';
const CHARGE = 'plans.plan.charge';
const PROGRESS = 'plans.plan.progress';
const SETTINGS = 'plans.settings.manage';

export const PLAN_PERMS = { READ: 'plans.plan.read', WRITE: 'plans.plan.write', SEND, ARCHIVE, CHARGE, PROGRESS, SETTINGS } as const;

export const permissions: ModulePermissions = {
  defs: [
    [SEND, ALL_OWN, L('Enviar Beauty Plans ao paciente (WhatsApp, e-mail ou portal)', 'Send Beauty Plans to the patient (WhatsApp, e-mail or portal)', 'Enviar Beauty Plans al paciente (WhatsApp, correo o portal)')],
    [ARCHIVE, ALL, L('Arquivar e restaurar Beauty Plans (fica registrado)', 'Archive and restore Beauty Plans (recorded)', 'Archivar y restaurar Beauty Plans (queda registrado)')],
    [CHARGE, ALL_OWN, L('Gerar e cancelar links de pagamento de Beauty Plans', 'Create and cancel Beauty Plan payment links', 'Generar y cancelar enlaces de pago de Beauty Plans')],
    [PROGRESS, ALL_OWN, L('Vincular sessões às etapas do Beauty Plan', 'Link sessions to Beauty Plan steps', 'Vincular sesiones a las etapas del Beauty Plan')],
    [SETTINGS, [P, O, C], L('Configurar a apresentação e as condições de pagamento dos Beauty Plans', 'Configure the Beauty Plans’ presentation and payment terms', 'Configurar la presentación y las condiciones de pago de los Beauty Plans')],
  ],
  roles: {
    unit_manager: at(C, [SEND, ARCHIVE, CHARGE, PROGRESS, SETTINGS]),
    professional: [...at(C, [SEND, PROGRESS]), ...at('own', [CHARGE])],
    reception: at(C, [SEND, CHARGE, PROGRESS]),
    finance: at(O, [CHARGE]),
  },
};
