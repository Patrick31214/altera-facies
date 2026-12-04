import { ALL, ALL_OWN, at, L, O, P, type ModulePermissions } from '../../permissions/build2-types';

/**
 * Anamnesis forms and answers: permissions (merged into the catalog by catalog-build2.ts). Answers are
 * clinical content: own grants cover the patients the person is responsible for or treats.
 */
const FORM_READ = 'anamnesis.form.read';
const FORM_MANAGE = 'anamnesis.form.manage';
const RESPONSE_READ = 'anamnesis.response.read';
const RESPONSE_WRITE = 'anamnesis.response.write';
const RESPONSE_CORRECT = 'anamnesis.response.correct';

export const ANAMNESIS_PERMISSIONS = { FORM_READ, FORM_MANAGE, RESPONSE_READ, RESPONSE_WRITE, RESPONSE_CORRECT } as const;

export const permissions: ModulePermissions = {
  defs: [
    [FORM_READ, ALL, L('Ver formulários de anamnese', 'View anamnesis forms', 'Ver formularios de anamnesis')],
    [FORM_MANAGE, [P, O], L('Criar, editar e publicar formulários de anamnese', 'Create, edit and publish anamnesis forms', 'Crear, editar y publicar formularios de anamnesis')],
    [RESPONSE_READ, ALL_OWN, L('Ver anamneses dos pacientes', 'View patients’ anamneses', 'Ver anamnesis de los pacientes')],
    [RESPONSE_WRITE, ALL_OWN, L('Preencher e concluir anamneses', 'Fill in and complete anamneses', 'Completar y concluir anamnesis')],
    [RESPONSE_CORRECT, ALL_OWN, L('Corrigir anamneses concluídas (fica registrado)', 'Correct completed anamneses (recorded)', 'Corregir anamnesis concluidas (queda registrado)'), { sensitive: true }],
  ],
  roles: {
    unit_manager: at('clinic', [FORM_READ, RESPONSE_READ, RESPONSE_WRITE, RESPONSE_CORRECT]),
    professional: [...at('clinic', [FORM_READ]), ...at('own', [RESPONSE_READ, RESPONSE_WRITE, RESPONSE_CORRECT])],
    reception: at('clinic', [FORM_READ]),
  },
};
