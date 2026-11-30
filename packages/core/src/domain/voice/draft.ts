import { z } from 'zod';
import { zApplication, zRecordDraft } from '../clinical/records';

/**
 * The structured draft as returned for review: the iPhone app's ClinicalRecordDraft. Identical to the
 * `records.create` input except that a quantity the dictation did not state is 0 (with a
 * `quantity_missing` warning): the draft cannot be confirmed until a person fills it in.
 */
export const zStructuredDraft = zRecordDraft.extend({
  applications: z.array(zApplication.extend({ quantity: z.object({ value: z.number().min(0).max(100_000), unit: zApplication.shape.quantity.shape.unit }) })).max(60).default([]),
});
export type StructuredDraft = z.output<typeof zStructuredDraft>;
