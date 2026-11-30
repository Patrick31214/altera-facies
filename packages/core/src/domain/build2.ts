import type { ActionRegistry } from '../actions/registry';
import { bindCopilotRegistry, copilotActions } from './copilot';
import { notificationActions } from './notifications';
import { uploadActions } from './uploads';
import { clinicalActions } from './clinical/index';

/** Every Build 2 action (platform layer and clinic modules), registered by ../registry.ts. */
export const BUILD2_ACTIONS = [...uploadActions, ...notificationActions, ...copilotActions, ...clinicalActions];

export function bindBuild2Registry(registry: ActionRegistry): void {
  bindCopilotRegistry(registry);
}
