import type { ModulePermissions } from '../../permissions/build2-types';
import { ALL_OWN, L, at } from '../../permissions/build2-types';

/**
 * Voice Clinic: speech-to-text and record structuring: permissions (merged into the catalog by
 * catalog-build2.ts). A dictation is private to the professional who made it; turning it into a record
 * still needs `clinical.record.write` (and the record's own rules) when the draft is confirmed.
 */
export const permissions: ModulePermissions = {
  defs: [
    ['voice.dictation.use', ALL_OWN, L('Ditar prontuários (Voice Clinic) e estruturá-los com IA', 'Dictate records (Voice Clinic) and structure them with AI', 'Dictar historias clínicas (Voice Clinic) y estructurarlas con IA')],
  ],
  roles: {
    professional: at('own', ['voice.dictation.use']),
  },
};
