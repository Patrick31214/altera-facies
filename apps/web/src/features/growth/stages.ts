import type { PillTone } from '@af/ui';

/** Lead pipeline stages (shared by server and client components). */
export const LEAD_STAGES = [
  'new',
  'contacted',
  'demo_scheduled',
  'demo_done',
  'trial',
  'won',
  'lost',
] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];
export const STAGE_TONE: Record<LeadStage, PillTone> = {
  new: 'neutral',
  contacted: 'filler',
  demo_scheduled: 'toxin',
  demo_done: 'toxin',
  trial: 'warn',
  won: 'ok',
  lost: 'line',
};
export const LOST_REASONS = ['price', 'timing', 'competitor', 'no_fit', 'no_response', 'other'] as const;
