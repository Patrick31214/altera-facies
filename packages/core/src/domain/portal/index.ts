import type { AnyAction } from '../../actions/types';
import { accessActions } from './access';
import { homeActions } from './home';
import { meActions } from './me';
import { photoActions } from './photos';
import { pushActions } from './push';
import { signInActions } from './signin';

/** The patient portal: patient sign-in and self-service (LGPD): actions (registered by ../build2.ts). */
export const actions: AnyAction[] = [...signInActions, ...meActions, ...accessActions, ...pushActions, ...photoActions, ...homeActions];
