import type { AnyAction } from '../../actions/types';
import { expenseActions } from './expenses';
import { exportActions } from './export';
import { patientActions } from './patient';
import { pricingActions } from './pricing';
import { receivableActions } from './receivables';
import { reportActions } from './reports';
import { settingsActions } from './settings';

/** Finance AI and Smart Pricing: actions (registered by ../build2.ts). */
export const actions: AnyAction[] = [
  ...reportActions,
  ...receivableActions,
  ...patientActions,
  ...expenseActions,
  ...settingsActions,
  ...pricingActions,
  ...exportActions,
] as AnyAction[];

export { FINANCE_PERMISSIONS } from './permissions';
export { csvDialect, csvField, csvLine, decimalOf, EXPORT_KINDS, type ExportKind } from './export';
