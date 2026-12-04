import { createHash } from 'node:crypto';

/**
 * Campaign content: the variables a message may use (filled per patient when it is sent) and the
 * hash of exactly what will be sent, which the confirming person names (a change after the review
 * makes the confirmation fail instead of sending something nobody approved).
 */
export const VARIABLES = ['primeiro_nome', 'clinica'] as const;
export type Variable = (typeof VARIABLES)[number];

const VAR_RE = /\{([a-z_]+)\}/g;

/** Variables used in a text that do not exist. */
export function unknownVariables(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(VAR_RE)) if (!(VARIABLES as readonly string[]).includes(m[1]!)) out.add(m[1]!);
  return [...out];
}

export function renderVariables(text: string, values: Readonly<Record<Variable, string>>): string {
  return text.replace(VAR_RE, (all, name: string) => ((VARIABLES as readonly string[]).includes(name) ? values[name as Variable] : all));
}

/** The first name a message greets the patient with (the social name when there is one). */
export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? '';
}

export interface HashedContent {
  readonly clinicId: string;
  readonly channel: 'whatsapp' | 'email';
  readonly segmentId: string;
  readonly segmentFilters: unknown;
  readonly segmentClinicId: string | null;
  readonly templateKey: string | null;
  readonly templateParams: readonly string[];
  readonly emailSubject: string | null;
  readonly emailBody: string | null;
  readonly scheduledAt: string | null;
}

/** Stable JSON (sorted keys) so equal content always hashes the same. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.keys(v)
      .sort()
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(v ?? null);
}

export function contentHash(c: HashedContent): string {
  return createHash('sha256').update(stable(c)).digest('hex');
}
