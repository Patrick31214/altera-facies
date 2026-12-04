import type { AnyAction } from '../../actions/types';
import { documentActions } from './documents';
import { icpActions } from './icp';
import { patientDocumentActions } from './patient';
import { signingActions } from './signing';
import { templateActions } from './template-actions';

/** Consent templates, e-signature (patients: OTP; professionals: ICP-Brasil) and PDF/A documents: actions (registered by ../build2.ts). */
export const actions: AnyAction[] = [...templateActions, ...documentActions, ...signingActions, ...icpActions, ...patientDocumentActions] as AnyAction[];
