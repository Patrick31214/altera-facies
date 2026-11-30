import type { Services } from '../actions/types';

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
  /** AI credits consumed (recorded in the spend ledger under `ai.credit`). */
  readonly credits: number;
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
