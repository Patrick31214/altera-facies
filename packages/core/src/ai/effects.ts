import type { Locale } from '../i18n/index';

/**
 * What a proposed action will do, in plain words, shown before a human confirms it
 * ("Estoque −8 U", "Mensagem enviada a Helena"). Each module registers its own.
 */
export type ProposalEffects = (input: Record<string, unknown>, locale: Locale) => string[];
const EFFECTS = new Map<string, ProposalEffects>();

export function defineProposalEffects(actionId: string, fn: ProposalEffects): void {
  if (EFFECTS.has(actionId)) throw new Error(`proposal effects for ${actionId} defined twice`);
  EFFECTS.set(actionId, fn);
}

export function proposalEffects(actionId: string, input: Record<string, unknown>, locale: Locale): string[] {
  try {
    return EFFECTS.get(actionId)?.(input, locale) ?? [];
  } catch {
    return [];
  }
}
