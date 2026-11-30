import type { ActionRegistry } from '../actions/registry';
import { bindCopilotRegistry, copilotActions } from './copilot';
import { notificationActions } from './notifications';
import { uploadActions } from './uploads';
import { clinicalActions } from './clinical/index';
// Scope modules (one directory each)
import { actions as agendaActions } from './agenda/index';
import { actions as anamnesisActions } from './anamnesis/index';
import { actions as documentsActions } from './documents/index';
import { actions as beautyplanActions } from './beautyplan/index';
import { actions as purchasingActions } from './purchasing/index';
import { actions as financeActions } from './finance/index';
import { actions as marketingActions } from './marketing/index';
import { actions as messagingActions } from './messaging/index';
import { actions as careActions } from './care/index';
import { actions as portalActions } from './portal/index';
import { actions as passportActions } from './passport/index';
import { actions as voiceActions } from './voice/index';
import { actions as emergencyActions } from './emergency/index';
import { actions as lgpdActions } from './lgpd/index';

/** Every Build 2 action (platform layer and clinic modules), registered by ../registry.ts. */
export const BUILD2_ACTIONS = [
  ...uploadActions,
  ...notificationActions,
  ...copilotActions,
  ...clinicalActions,
  ...agendaActions,
  ...anamnesisActions,
  ...documentsActions,
  ...beautyplanActions,
  ...purchasingActions,
  ...financeActions,
  ...marketingActions,
  ...messagingActions,
  ...careActions,
  ...portalActions,
  ...passportActions,
  ...voiceActions,
  ...emergencyActions,
  ...lgpdActions,
];

export function bindBuild2Registry(registry: ActionRegistry): void {
  bindCopilotRegistry(registry);
}
