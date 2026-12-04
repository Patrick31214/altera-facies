import type { AnyAction } from '../../actions/types';
import { formActions } from './forms';
import { responseActions } from './responses';

/** Anamnesis forms and answers: actions (registered by ../build2.ts). */
export const actions: AnyAction[] = [...formActions, ...responseActions];

export { ANAMNESIS_PERMISSIONS } from './permissions';
export { ANAMNESIS_TEMPLATES } from './templates';
