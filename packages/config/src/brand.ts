/**
 * The ONE place where the product name lives (see docs/brief/contracts.md §1).
 * Every app, e-mail, page title, OpenAPI document and log line reads it from here.
 * Changing the product name means changing this single value.
 */
export const BRAND_NAME = 'Altera Facies';

export interface BrandWordmark {
  /** Words rendered upright in Cardo. */
  readonly upright: string;
  /** Words rendered in Cardo italic (the second word onwards). */
  readonly italic: string;
}

/** Splits a brand name into the wordmark parts: the first word upright, the rest in italic. */
export function wordmarkOf(name: string): BrandWordmark {
  const trimmed = name.trim().replace(/\s+/g, ' ');
  const space = trimmed.indexOf(' ');
  if (space === -1) return { upright: trimmed, italic: '' };
  return { upright: trimmed.slice(0, space), italic: trimmed.slice(space + 1) };
}

/** A short, lowercase, ASCII-only identifier derived from the brand (used for TOTP issuer labels, file names). */
export function brandSlug(name: string = BRAND_NAME): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

export const brand = {
  name: BRAND_NAME,
  wordmark: wordmarkOf(BRAND_NAME),
  slug: brandSlug(BRAND_NAME),
} as const;
