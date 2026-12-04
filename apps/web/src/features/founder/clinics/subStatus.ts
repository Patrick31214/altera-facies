import type { PillTone } from '@af/ui';
import type { MessageKey } from '@/i18n';

/** Subscription status → pill tone and label (clinics list and clinic overlay). */
export const SUB_STATUS: Record<string, { tone: PillTone; label: MessageKey }> = {
  trialing: { tone: 'toxin', label: 'founder.sub.status.trialing' },
  active: { tone: 'ok', label: 'founder.sub.status.active' },
  past_due: { tone: 'warn', label: 'founder.sub.status.pastDue' },
  paused: { tone: 'warn', label: 'founder.sub.status.paused' },
  canceled: { tone: 'line', label: 'founder.sub.status.canceled' },
};
