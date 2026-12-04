import type { AnyAction } from '../../actions/types';
import './messages';
import './notify';
import { aiActions } from './ai';
import { campaignActions } from './campaigns';
import { insightActions } from './insights';
import { preferenceActions } from './preferences';
import { segmentActions } from './segments';
import { settingsActions } from './settings';

/** Business AI and Marketing AI: actions (registered by ../build2.ts). */
export const actions: AnyAction[] = [...insightActions, ...aiActions, ...settingsActions, ...segmentActions, ...preferenceActions, ...campaignActions];
