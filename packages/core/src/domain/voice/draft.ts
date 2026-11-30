import { z } from 'zod';
import { zApplication, zRecordDraft } from '../clinical/records';

/** Product kinds the iPhone app decodes (others travel as "other" with their product name). */
export const APP_PRODUCT_KINDS = ['toxin', 'filler', 'biostimulator', 'hyaluronidase', 'other'] as const;
const zAppKind = z.enum(APP_PRODUCT_KINDS);

/**
 * The structured draft as returned for review: exactly the iPhone app's ClinicalRecordDraft. It is the
 * `records.create` input except that product kinds are those the app decodes, and a quantity the
 * dictation did not state is 0 (with a `quantity_missing` warning): the draft cannot be confirmed
 * until a person fills it in.
 */
export const zStructuredDraft = zRecordDraft.extend({
  applications: z
    .array(
      zApplication.extend({
        productKind: zAppKind,
        quantity: z.object({ value: z.number().min(0).max(100_000), unit: zApplication.shape.quantity.shape.unit }),
        lot: zApplication.shape.lot.unwrap().unwrap().extend({ productKind: zAppKind.nullish() }).nullish(),
      }),
    )
    .max(60)
    .default([]),
});
export type StructuredDraft = z.output<typeof zStructuredDraft>;
