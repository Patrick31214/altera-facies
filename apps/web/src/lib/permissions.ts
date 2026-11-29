import type { Session } from './session';

/**
 * UI-side permission hints (law 4: the server enforces, the UI only hides). Mirrors the scope
 * rules of packages/core: platform ⊃ organization ⊃ clinic ⊃ own.
 */
export type UiTarget = { kind: 'platform' } | { kind: 'organization'; orgId: string } | { kind: 'clinic'; orgId: string; clinicId: string } | { kind: 'any' };

export function can(session: Session | null, key: string, target: UiTarget): boolean {
  if (!session) return false;
  if (session.user.isFounder) return true;
  const now = Date.now();
  return session.grants.some((g) => {
    if (g.key !== key) return false;
    if (g.expiresAt && new Date(g.expiresAt).getTime() <= now) return false;
    switch (target.kind) {
      case 'any':
        return true;
      case 'platform':
        return g.scopeType === 'platform';
      case 'organization':
        return g.scopeType === 'platform' || (g.scopeType === 'organization' && g.organizationId === target.orgId);
      case 'clinic':
        return (
          g.scopeType === 'platform' ||
          (g.scopeType === 'organization' && g.organizationId === target.orgId) ||
          (g.scopeType === 'clinic' && g.clinicId === target.clinicId)
        );
    }
  });
}

/** The target for the current tenant selection: a unit, an organization or the platform. */
export function selectionTarget(sel: { orgId: string | null; clinicId: string | null }): UiTarget {
  if (sel.orgId && sel.clinicId) return { kind: 'clinic', orgId: sel.orgId, clinicId: sel.clinicId };
  if (sel.orgId) return { kind: 'organization', orgId: sel.orgId };
  return { kind: 'platform' };
}

/** Holds the key at the selection, or (for organization-wide pages) in any unit of the organization. */
export function canHere(session: Session | null, key: string, sel: { orgId: string | null; clinicId: string | null }): boolean {
  if (can(session, key, selectionTarget(sel))) return true;
  if (!session || !sel.orgId || sel.clinicId) return false;
  return session.grants.some((g) => g.key === key && g.organizationId === sel.orgId);
}
