

export type SearchParams = Record<string, string | string[] | undefined>;

export const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';

export interface HelpParams {
  readonly q: string;
  readonly categoryId: string | null;
}
