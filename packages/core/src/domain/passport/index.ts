import type { AnyAction } from '../../actions/types';
import { passportActions } from './links';

/** The Beauty Passport and its share links: actions (registered by ../build2.ts). */
export const actions: AnyAction[] = [...passportActions];
