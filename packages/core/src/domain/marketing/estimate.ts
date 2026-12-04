/**
 * Cost math of the marketing module (law 15: every cost is shown before anything starts). Pure
 * functions over integer minor units; the prices come from the Founder's usage prices (per country
 * first, then the default), looked up by ./pricing.ts.
 *
 * - WhatsApp on the platform's number: billed to the clinic per message at the Founder's price for
 *   the template category's meter (`whatsapp.message.marketing`).
 * - WhatsApp on the clinic's own number: the clinic pays Meta directly; nothing is billed here.
 * - E-mail: no usage meter (no charge).
 * - AI: priced per token; the estimate is an upper bound (the prompt plus the maximum answer).
 */
import { usageAmount } from '../../money/index';

export interface UnitPrice {
  readonly unitPriceCents: number;
  readonly unitCostCents: number;
  readonly perQuantity: number;
  readonly currency: string;
}

export type CampaignSender = 'platform' | 'own' | 'email' | 'none';
export type CostPayer = 'clinic_platform' | 'meta_direct' | 'free' | 'unavailable';

export interface CampaignCostInput {
  readonly sender: CampaignSender;
  readonly recipients: number;
  /** Price of the meter for the platform number (null = the Founder has not priced it). */
  readonly price: UnitPrice | null;
  readonly meter: string | null;
  /** The organization's currency, used when there is no price. */
  readonly currency: string;
}

export interface CampaignCost {
  readonly recipients: number;
  readonly sender: CampaignSender;
  readonly payer: CostPayer;
  readonly meter: string | null;
  readonly unitPriceCents: number;
  readonly perQuantity: number;
  /** What the clinic is billed (the spend ledger's amount). */
  readonly amountCents: number;
  /** What it costs the platform (the spend ledger's cost; checked against cost limits). */
  readonly costCents: number;
  readonly currency: string;
  /** False when a billed channel has no price configured yet (shown as such, never guessed). */
  readonly priced: boolean;
}

function assertCount(n: number, what: string): number {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError(`${what} must be a non-negative integer`);
  return n;
}

/** Exactly what the spend ledger will record (`usageAmount`: rounds half up). */
export function priceFor(quantity: number, unitCents: number, perQuantity: number): number {
  assertCount(quantity, 'quantity');
  assertCount(unitCents, 'unit price');
  if (!Number.isSafeInteger(perQuantity) || perQuantity < 1) throw new RangeError('perQuantity must be ≥ 1');
  return usageAmount(quantity, unitCents, perQuantity);
}

/** Rounds up: for upper bounds shown before something runs. */
export function priceCeil(quantity: number, unitCents: number, perQuantity: number): number {
  assertCount(quantity, 'quantity');
  assertCount(unitCents, 'unit price');
  if (!Number.isSafeInteger(perQuantity) || perQuantity < 1) throw new RangeError('perQuantity must be ≥ 1');
  return Math.ceil((quantity * unitCents) / perQuantity);
}

export function campaignCost(input: CampaignCostInput): CampaignCost {
  const recipients = assertCount(input.recipients, 'recipients');
  const base = { recipients, sender: input.sender, meter: null, unitPriceCents: 0, perQuantity: 1, amountCents: 0, costCents: 0, currency: input.currency };
  switch (input.sender) {
    case 'email':
      return { ...base, payer: 'free', priced: true };
    case 'own':
      return { ...base, payer: 'meta_direct', priced: true };
    case 'none':
      return { ...base, payer: 'unavailable', priced: false };
    case 'platform': {
      if (!input.price) return { ...base, meter: input.meter, payer: 'clinic_platform', priced: false };
      const p = input.price;
      return {
        ...base,
        meter: input.meter,
        payer: 'clinic_platform',
        unitPriceCents: p.unitPriceCents,
        perQuantity: p.perQuantity,
        amountCents: priceFor(recipients, p.unitPriceCents, p.perQuantity),
        costCents: priceFor(recipients, p.unitCostCents, p.perQuantity),
        currency: p.currency,
        priced: true,
      };
    }
  }
}

/**
 * Whether sending `next` more messages keeps the campaign within what the person approved at the
 * current price (a price raised after the confirmation pauses the campaign for a new confirmation).
 */
export function withinApproved(approvedCents: number, alreadySent: number, next: number, price: UnitPrice | null): boolean {
  assertCount(approvedCents, 'approved amount');
  if (!price) return true;
  return priceFor(alreadySent + next, price.unitPriceCents, price.perQuantity) <= approvedCents;
}

export interface AiCostInput {
  readonly inputTokens: number;
  readonly maxOutputTokens: number;
  readonly input: UnitPrice | null;
  readonly output: UnitPrice | null;
  readonly currency: string;
}

export interface AiCost {
  /** At most this amount (the answer may be shorter). */
  readonly maxAmountCents: number;
  readonly currency: string;
  readonly priced: boolean;
}

/** Upper bound of one AI call: the whole prompt plus the longest possible answer. */
export function aiMaxCost(i: AiCostInput): AiCost {
  const inAmount = i.input ? priceCeil(i.inputTokens, i.input.unitPriceCents, i.input.perQuantity) : 0;
  const outAmount = i.output ? priceCeil(i.maxOutputTokens, i.output.unitPriceCents, i.output.perQuantity) : 0;
  const currency = i.input?.currency ?? i.output?.currency ?? i.currency;
  return { maxAmountCents: inAmount + outAmount, currency, priced: !!i.input && !!i.output };
}

/** A conservative token count of a prompt (about 3 characters per token for Portuguese text). */
export function tokensOf(text: string): number {
  return Math.ceil(text.length / 3);
}
