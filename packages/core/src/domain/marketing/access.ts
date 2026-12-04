import { and, eq, isNull } from 'drizzle-orm';
import { clinics } from '@af/db';
import type { ActionContext } from '../../actions/types';
import { AppError } from '../../errors';
import { orgOf } from '../clinical/shared';

/**
 * Record-level access of the marketing module. Actions check the permission on the request's unit
 * (or organization); records that belong to another unit — or to the whole organization (a segment
 * without a unit) — need the permission there too. Default deny.
 */
export function canUnit(ctx: Pick<ActionContext, 'perms' | 'tenant'>, key: string, clinicId: string | null): boolean {
  const orgId = orgOf(ctx);
  if (!ctx.perms) return false;
  return clinicId ? ctx.perms.can(key, { kind: 'clinic', orgId, clinicId }) : ctx.perms.can(key, { kind: 'organization', orgId });
}

export function requireUnit(ctx: Pick<ActionContext, 'perms' | 'tenant'>, key: string, clinicId: string | null): void {
  if (!canUnit(ctx, key, clinicId)) throw new AppError('permission_denied', { details: { permission: key } });
}

/** The unit belongs to the request's organization (and is not archived). */
export async function assertClinicOfOrg(ctx: Pick<ActionContext, 'tx' | 'tenant'>, clinicId: string): Promise<void> {
  const [c] = await ctx.tx.select({ id: clinics.id }).from(clinics).where(and(eq(clinics.id, clinicId), eq(clinics.organizationId, orgOf(ctx)), isNull(clinics.deletedAt)));
  if (!c) throw new AppError('not_found', { details: { resource: 'clinic' } });
}
