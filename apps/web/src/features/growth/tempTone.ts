import type { PillTone } from '@af/ui';

/** Temporary access status → pill tone (agents screen and its overlay). */
export const TEMP_TONE: Record<string, PillTone> = {
  pending: 'warn',
  active: 'ok',
  expired: 'line',
  revoked: 'line',
};
