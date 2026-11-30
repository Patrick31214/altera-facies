import type { ScopeType } from './catalog';

/** What a permission check is about. */
export type ScopeTarget =
  | { readonly kind: 'platform' }
  | { readonly kind: 'organization'; readonly orgId: string }
  | { readonly kind: 'clinic'; readonly orgId: string; readonly clinicId: string }
  | {
      readonly kind: 'own';
      readonly orgId: string;
      readonly clinicId?: string | null;
      readonly ownerUserId: string;
    }
  /** The actor's own account: only self-service permissions apply. */
  | { readonly kind: 'self' };

export interface GrantScope {
  readonly scopeType: ScopeType;
  readonly orgId: string | null;
  readonly clinicId: string | null;
}

export interface EffectiveGrant extends GrantScope {
  readonly id: string;
  readonly key: string;
  readonly expiresAt: Date | null;
}

/**
 * Does a grant held by `holderId` cover the target?
 * platform ⊃ organization(o) ⊃ clinic(o,c) ⊃ own; an own grant covers only the holder's records.
 */
export function grantCovers(grant: GrantScope, target: ScopeTarget, holderId: string): boolean {
  switch (target.kind) {
    case 'self':
      return false;
    case 'platform':
      return grant.scopeType === 'platform';
    case 'organization':
      return grant.scopeType === 'platform' || (grant.scopeType === 'organization' && grant.orgId === target.orgId);
    case 'clinic':
      return (
        grant.scopeType === 'platform' ||
        (grant.scopeType === 'organization' && grant.orgId === target.orgId) ||
        (grant.scopeType === 'clinic' && grant.orgId === target.orgId && grant.clinicId === target.clinicId)
      );
    case 'own': {
      if (grant.scopeType === 'platform') return true;
      if (grant.orgId !== target.orgId) return false;
      if (grant.scopeType === 'organization') return true;
      if (grant.scopeType === 'clinic') return !!target.clinicId && grant.clinicId === target.clinicId;
      // own grant: only the holder's own records, optionally restricted to one unit
      return (
        target.ownerUserId === holderId && (grant.clinicId === null || grant.clinicId === (target.clinicId ?? null))
      );
    }
  }
}

/**
 * The target that a grant *specification* represents, for "grant only what you hold within
 * scopes you hold". An own-scope grant for someone else is a grant over their records in that
 * organization/unit, so the grantor needs organization- or unit-level power there.
 */
export function targetOfGrantScope(scope: GrantScope): ScopeTarget {
  switch (scope.scopeType) {
    case 'platform':
      return { kind: 'platform' };
    case 'organization':
      return { kind: 'organization', orgId: requireOrg(scope) };
    case 'clinic':
      return { kind: 'clinic', orgId: requireOrg(scope), clinicId: requireClinic(scope) };
    case 'own':
      return scope.clinicId
        ? { kind: 'clinic', orgId: requireOrg(scope), clinicId: scope.clinicId }
        : { kind: 'organization', orgId: requireOrg(scope) };
  }
}

function requireOrg(scope: GrantScope): string {
  if (!scope.orgId) throw new Error(`${scope.scopeType} scope requires an organization`);
  return scope.orgId;
}

function requireClinic(scope: GrantScope): string {
  if (!scope.clinicId) throw new Error('clinic scope requires a clinic');
  return scope.clinicId;
}

export function isWellFormedScope(scope: GrantScope): boolean {
  switch (scope.scopeType) {
    case 'platform':
      return scope.orgId === null && scope.clinicId === null;
    case 'organization':
      return scope.orgId !== null && scope.clinicId === null;
    case 'clinic':
      return scope.orgId !== null && scope.clinicId !== null;
    case 'own':
      return scope.orgId !== null;
  }
}
