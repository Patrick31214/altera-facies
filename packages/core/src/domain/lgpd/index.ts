import type { AnyAction } from '../../actions/types';
import { exportActions } from './export';
import { requestActions } from './requests';

/** LGPD: data export, correction and deletion requests, processing records: actions (registered by ../build2.ts). */
export const actions: AnyAction[] = [...requestActions, ...exportActions];
