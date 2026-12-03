import type { AnyAction } from '../../actions/types';
import './messages';
import { alertActions } from './alerts';
import { orderActions } from './orders';
import { overviewActions } from './overview';
import { ruleActions } from './rules';
import { suggestionActions } from './suggestions';
import { supplierActions } from './suppliers';

/** Smart Stock & Purchase: suppliers, stock alerts, purchase orders, receiving: actions (registered by ../build2.ts). */
export const actions: AnyAction[] = [
  ...overviewActions,
  ...alertActions,
  ...supplierActions,
  ...orderActions,
  ...ruleActions,
  ...suggestionActions,
];
