import type { AnyAction } from '../../actions/types';
import { patientPaymentActions } from '../payments-patient';
import { clinicActions } from './actions';
import { patientPlanActions } from './patient';

/**
 * Beauty Plan sending, the patient view, acceptance, signature and payment: actions (registered by
 * ../build2.ts), plus the portal's "Pagamentos" (the patient's charges and receipts). Importing
 * this module registers the plan lifecycle, the signature and charge listeners and the session
 * progress hook (service.ts).
 */
export const actions: AnyAction[] = [...clinicActions, ...patientPlanActions, ...patientPaymentActions] as AnyAction[];
