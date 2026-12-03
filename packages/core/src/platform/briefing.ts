import type { ActionContext } from '../actions/types';

/**
 * Build 2 · Daily Briefing (screen 1). Every module contributes what the clinic must see today
 * (agenda, unanswered messages, care follow-ups and red flags, stock alerts, documents to sign,
 * finance) by registering a source. The briefing action asks each source the caller may read
 * (`permission`, checked on the clinic) and merges the items. Items carry a `kind` the web
 * renders from its message catalog, plain parameters, and the exact page they open (law 13).
 */
export type BriefingSeverity = 'info' | 'attention' | 'urgent';

export interface BriefingItem {
  /** Stable id inside the source (e.g. the appointment id), so the web can key and dedupe. */
  readonly id: string;
  /** Message-catalog kind, e.g. `agenda.unconfirmed` → web key `briefing.kind.agenda.unconfirmed`. */
  readonly kind: string;
  readonly severity: BriefingSeverity;
  readonly params: Readonly<Record<string, string | number>>;
  /** The exact page, section or field to open (law 13), e.g. `/agenda/consultas/{id}`. */
  readonly href: string;
  /** When it happens or became due (ISO), for ordering. */
  readonly at?: string | null;
  /** Patient shown on the card (pseudonymised for AI by the engine, never here). */
  readonly patientId?: string | null;
}

export interface BriefingScope {
  readonly orgId: string;
  readonly clinicId: string;
  /** The clinic's local date (YYYY-MM-DD) and IANA time zone. */
  readonly date: string;
  readonly timeZone: string;
}

export interface BriefingSource {
  /** Module key, e.g. `agenda`, `messaging`, `care`, `stock`. */
  readonly key: string;
  /** Permission the caller needs on the clinic for this source's items. */
  readonly permission: string;
  /** Lower comes first among equal severities. */
  readonly order: number;
  load(ctx: ActionContext, scope: BriefingScope): Promise<readonly BriefingItem[]>;
}

const sources = new Map<string, BriefingSource>();

export function defineBriefingSource(source: BriefingSource): BriefingSource {
  sources.set(source.key, source);
  return source;
}

export function briefingSources(): readonly BriefingSource[] {
  return [...sources.values()].sort((a, b) => a.order - b.order);
}
