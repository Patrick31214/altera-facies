import type { IsoDate } from '@af/ui';
import { draftFromEntitlements, emptyDraft, entitlementsFromDraft, type EntitlementDraft } from '../entitlements';
import { endOfDayIso, isoToDate, startOfDayIso } from '../format';
import type { Plan, UsageMeter } from '../types';

/** The editable state of a plan (editor, "Novo plano" and "Nova promoção"). */
export interface PlanDraft {
  name: string;
  code: string;
  description: string;
  priceMonthlyCents: number | null;
  priceAnnualCents: number | null;
  trialDays: number | null;
  visibility: 'public' | 'hidden' | 'promotional';
  status: 'draft' | 'active';
  availableFrom: IsoDate | null;
  availableUntil: IsoDate | null;
  displayOrder: number | null;
  promoLabel: string;
  basePlanId: string | null;
  ent: EntitlementDraft;
}

export function draftFromPlan(p: Plan): PlanDraft {
  return {
    name: p.name,
    code: p.code,
    description: p.description ?? '',
    priceMonthlyCents: p.priceMonthlyCents,
    priceAnnualCents: p.priceAnnualCents,
    trialDays: p.trialDays,
    visibility: p.visibility,
    status: p.status === 'active' ? 'active' : 'draft',
    availableFrom: isoToDate(p.availableFrom),
    availableUntil: isoToDate(p.availableUntil),
    displayOrder: p.displayOrder,
    promoLabel: p.promoLabel ?? '',
    basePlanId: p.basePlanId,
    ent: draftFromEntitlements(p.entitlements),
  };
}

export function newPlanDraft(displayOrder: number): PlanDraft {
  return {
    name: '',
    code: '',
    description: '',
    priceMonthlyCents: null,
    priceAnnualCents: null,
    trialDays: 14,
    visibility: 'public',
    status: 'draft',
    availableFrom: null,
    availableUntil: null,
    displayOrder,
    promoLabel: '',
    basePlanId: null,
    ent: emptyDraft(),
  };
}

/** A promotional plan starts as a copy of its base plan's prices and entitlements. */
export function promoDraftFrom(base: Plan | null, displayOrder: number): PlanDraft {
  const d = base ? draftFromPlan(base) : newPlanDraft(displayOrder);
  return {
    ...d,
    name: '',
    code: '',
    visibility: 'promotional',
    status: 'draft',
    availableFrom: null,
    availableUntil: null,
    displayOrder,
    promoLabel: '',
    basePlanId: base?.id ?? null,
  };
}

/** "Pacote Verão 2026" → "pacote-verao-2026" (the API's plan code format). */
export function slugCode(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
}

export function bodyFromDraft(d: PlanDraft) {
  return {
    code: d.code.trim(),
    name: d.name.trim(),
    description: d.description.trim() || null,
    priceMonthlyCents: d.priceMonthlyCents ?? 0,
    priceAnnualCents: d.priceAnnualCents ?? 0,
    trialDays: d.trialDays ?? 0,
    visibility: d.visibility,
    status: d.status,
    availableFrom: startOfDayIso(d.availableFrom),
    availableUntil: endOfDayIso(d.availableUntil),
    displayOrder: d.displayOrder ?? 0,
    promoLabel: d.visibility === 'promotional' ? d.promoLabel.trim() || null : null,
    basePlanId: d.visibility === 'promotional' ? d.basePlanId : null,
    entitlements: entitlementsFromDraft(d.ent),
  };
}

/**
 * Estimated gross margin while editing, with the same formula the API uses for the saved plan:
 * monthly price minus the included WhatsApp (utility), AI credits and 3D reconstructions at cost.
 * Null when something included is unlimited (the cost cannot be bounded) or the price is zero.
 */
export function previewMarginBp(d: PlanDraft, meters: readonly UsageMeter[]): number | null {
  const price = d.priceMonthlyCents ?? 0;
  const wa = d.ent.limits['limit.whatsapp_messages_month'];
  const ai = d.ent.limits['limit.ai_credits_month'];
  const rec = d.ent.limits['limit.reconstructions_3d_month'];
  if (price <= 0 || wa === null || ai === null || rec === null) return null;
  const cost = (meter: string, qty: number) => {
    const c = meters.find((m) => m.key === meter)?.current;
    return c ? Math.round((qty * c.unitCostCents) / c.perQuantity) : 0;
  };
  const total = cost('whatsapp.message.utility', wa) + cost('ai.credit', ai) + cost('face3d.reconstruction', rec);
  return Math.round(((price - total) * 10_000) / price);
}
