import type { Services } from '../actions/types';
import type { AiUsage } from '../ai/model';

/**
 * AI-suggested replies (law 8: the AI proposes, a person decides). The engine is the platform's
 * AI engine (Build 2, hand-off "platform": Claude tool use with metering and limits); this module
 * only defines the seam it is bound to at start-up. Support never calls a model itself.
 */
export interface ReplySuggestionRequest {
  readonly ticketId: string;
  readonly ticketNumber: number;
  readonly locale: 'pt-BR' | 'en' | 'es';
  readonly subject: string;
  /** The public conversation, oldest first (internal notes are included for context, marked). */
  readonly messages: readonly { readonly author: 'customer' | 'agent' | 'system'; readonly internal: boolean; readonly body: string }[];
  /** Published help-center articles that match the ticket, best first. */
  readonly articles: readonly { readonly id: string; readonly ref: string; readonly title: string; readonly summary: string; readonly body: string }[];
  readonly organizationId: string | null;
  readonly requestedBy: string | null;
}

export interface ReplySuggestion {
  readonly body: string;
  /** The help-center article the answer is based on, when any. */
  readonly articleId: string | null;
  readonly model: string;
  /** Model tokens used, metered under the platform AI meters (`ai.tokens.*`), like every AI call. */
  readonly usage?: AiUsage;
  /** Flat AI credits, for engines that bill per answer (recorded under `ai.credit`). */
  readonly credits?: number;
}

export type ReplySuggester = (request: ReplySuggestionRequest, services: Services) => Promise<ReplySuggestion>;

let suggester: ReplySuggester | null = null;

/** Binds the platform AI engine (called once at start-up by the API and the worker). */
export function bindSupportReplySuggester(fn: ReplySuggester | null): void {
  suggester = fn;
}

export function supportReplySuggester(): ReplySuggester | null {
  return suggester;
}

/** Suggestions can be asked for: an engine is bound and the platform AI is configured (an API key is set). */
export function supportSuggestionsAvailable(services: Pick<Services, 'ai'>): boolean {
  return suggester !== null && services.ai.configured;
}
