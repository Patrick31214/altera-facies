import type { AnyAction } from '../../actions/types';
import './messages';
import './regions';
// The file-ready hook (worker side) registers itself on import.
import './worker';
import { dictationActions } from './dictations';
import { structureDraft } from './structure';

/** Voice Clinic: speech-to-text and record structuring: actions (registered by ../build2.ts). */
export const actions: AnyAction[] = [...dictationActions, structureDraft] as AnyAction[];
