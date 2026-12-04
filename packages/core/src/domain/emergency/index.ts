import type { AnyAction } from '../../actions/types';
import './messages';
import { contactActions } from './contacts';
import { incidentActions } from './incidents';
import { protocolActions } from './protocols';

/** Emergency Assist: protocols, referral contacts, incidents: actions (registered by ../build2.ts). */
export const actions: AnyAction[] = [...protocolActions, ...contactActions, ...incidentActions] as AnyAction[];
