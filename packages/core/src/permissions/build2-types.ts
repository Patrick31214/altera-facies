import { L, type LocalizedText } from '../i18n/index';

/** Shapes shared by Build 2's per-module permission files (see catalog-build2.ts). */
export type ScopeType = 'platform' | 'organization' | 'clinic' | 'own';
export type Def = [key: string, scopes: readonly ScopeType[], label: LocalizedText, flags?: { sensitive?: boolean; selfService?: boolean }];
export interface ModulePermissions {
  readonly defs: Def[];
  /** Additions to the default role templates, by template system key. */
  readonly roles: Record<string, { key: string; scope: ScopeType }[]>;
}
export const P = 'platform' as const;
export const O = 'organization' as const;
export const C = 'clinic' as const;
export const OWN = 'own' as const;
export const ALL = [P, O, C] as const;
export const ALL_OWN = [P, O, C, OWN] as const;
export const at = (scope: ScopeType, keys: string[]) => keys.map((key) => ({ key, scope }));
export { L };
