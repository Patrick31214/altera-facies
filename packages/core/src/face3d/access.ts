import type { ActionContext } from '../actions/types';
import { AppError } from '../errors';
import type { ScopeTarget } from '../permissions/scope';

/**
 * Build 3B · record-level access to 3D records (law 4, default deny). The executor first checks the action's
 * permission over the caller's own records in the selected unit (an own-scope grant passes); the handler then
 * checks the record itself: same organisation and unit, and, for own-only holders, a record they requested.
 * Anything not visible is reported as not found (no existence leak).
 */

export interface RecordRef {
  readonly organizationId: string | null;
  readonly clinicId: string | null;
  /** Who requested or owns the record (own-scope holders see only theirs). */
  readonly ownerUserId: string | null;
}

type Ctx = Pick<ActionContext, 'tenant' | 'actor' | 'perms'>;

const hidden = () => new AppError('not_found', { details: { resource: 'record' } });

/** Platform records (organisation null) are the built-in reference heads: readable with `face3d.builtin.read`. */
export function assertRecordAccess(ctx: Ctx, permission: string, row: RecordRef): void {
  if (!ctx.actor || !ctx.perms) throw new AppError('unauthenticated');
  if (row.organizationId === null) {
    if (!ctx.perms.holdsAnywhere('face3d.builtin.read')) throw hidden();
    return;
  }
  if (row.organizationId !== ctx.tenant.orgId) throw hidden();
  if (ctx.tenant.clinicId && row.clinicId !== ctx.tenant.clinicId) throw hidden();
  const target: ScopeTarget = { kind: 'own', orgId: row.organizationId, clinicId: row.clinicId, ownerUserId: row.ownerUserId ?? '' };
  if (!ctx.perms.can(permission, target)) throw hidden();
}

/** Does the caller hold `permission` over the whole selected unit (not only their own records)? */
export function holdsUnitWide(ctx: Ctx, permission: string): boolean {
  if (!ctx.perms || !ctx.tenant.orgId || !ctx.tenant.clinicId) return false;
  return ctx.perms.can(permission, { kind: 'clinic', orgId: ctx.tenant.orgId, clinicId: ctx.tenant.clinicId });
}

/** Executor pre-check target: the caller's own records in the selected unit. */
export function ownInClinic(_: unknown, ctx: Pick<ActionContext, 'tenant' | 'actor'>): ScopeTarget {
  return { kind: 'own', orgId: ctx.tenant.orgId as string, clinicId: ctx.tenant.clinicId, ownerUserId: ctx.actor?.userId ?? '' };
}

/** Executor pre-check target for unit-level permissions (not grantable as own): the selected unit. */
export function inClinic(_: unknown, ctx: Pick<ActionContext, 'tenant' | 'actor'>): ScopeTarget {
  return { kind: 'clinic', orgId: ctx.tenant.orgId as string, clinicId: ctx.tenant.clinicId as string };
}

/** Optional tenant: own records in the selected organisation, or the platform for the Founder console. */
export function ownOrPlatform(_: unknown, ctx: Pick<ActionContext, 'tenant' | 'actor'>): ScopeTarget {
  return ctx.tenant.orgId
    ? { kind: 'own', orgId: ctx.tenant.orgId, clinicId: ctx.tenant.clinicId, ownerUserId: ctx.actor?.userId ?? '' }
    : { kind: 'platform' };
}
