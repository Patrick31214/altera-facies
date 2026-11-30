import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { clinics, grants, newId, rolePermissions, type Tx } from '@af/db';
import type { ActionContext } from '../actions/types';
import { AppError } from '../errors';
import type { GrantSpec, UserPermissions } from '../permissions/engine';
import { permissionDefinition, type ScopeType } from '../permissions/catalog';

export const zGrantSpecInput = z.object({
  permissionKey: z.string().regex(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/),
  scopeType: z.enum(['platform', 'organization', 'clinic', 'own']),
  clinicId: z.uuid().nullable().optional(),
  expiresAt: z.iso.datetime({ offset: true }).nullable().optional(),
});
export type GrantSpecInput = z.infer<typeof zGrantSpecInput>;

/** The "space" a team action works in: one organization, or the platform team. */
export type TeamSpace = { readonly kind: 'organization'; readonly orgId: string } | { readonly kind: 'platform' };

export function spaceOf(ctx: Pick<ActionContext, 'tenant'>): TeamSpace {
  return ctx.tenant.orgId ? { kind: 'organization', orgId: ctx.tenant.orgId } : { kind: 'platform' };
}

export function toGrantSpec(space: TeamSpace, input: GrantSpecInput): GrantSpec {
  const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;
  if (space.kind === 'platform') {
    if (input.scopeType !== 'platform') throw new AppError('validation_failed', { details: { fields: { scopeType: 'platform_team_requires_platform_scope' } } });
    return { key: input.permissionKey, scopeType: 'platform', orgId: null, clinicId: null, expiresAt };
  }
  if (input.scopeType === 'platform') throw new AppError('cannot_grant', { details: { reason: 'platform_scope_in_organization' } });
  const clinicId = input.scopeType === 'organization' ? null : (input.clinicId ?? null);
  if (input.scopeType === 'clinic' && !clinicId) throw new AppError('validation_failed', { details: { fields: { clinicId: 'validation.required' } } });
  return { key: input.permissionKey, scopeType: input.scopeType, orgId: space.orgId, clinicId, expiresAt };
}

/** Units referenced by grants must belong to the organization. */
export async function assertClinicsInOrg(tx: Tx, orgId: string, clinicIds: readonly string[]): Promise<void> {
  const ids = [...new Set(clinicIds)];
  if (ids.length === 0) return;
  const found = await tx
    .select({ id: clinics.id })
    .from(clinics)
    .where(and(eq(clinics.organizationId, orgId), inArray(clinics.id, ids), isNull(clinics.deletedAt)));
  if (found.length !== ids.length) throw new AppError('validation_failed', { details: { fields: { clinicIds: 'unknown_clinic' } } });
}

/** Law 6, enforced on the server for every grant. */
export function assertCanGrant(perms: UserPermissions, spec: GrantSpec): void {
  const decision = perms.canGrant(spec);
  if (!decision.ok) {
    throw new AppError('cannot_grant', { details: { permissionKey: spec.key, scopeType: spec.scopeType, reason: decision.reason } });
  }
}

/** Inserts a grant unless an identical active one exists; returns its id and whether it is new. */
export async function insertGrant(
  tx: Tx,
  input: { userId: string; spec: GrantSpec; grantedBy: string; sourceRoleId?: string | null; note?: string | null },
): Promise<{ id: string; created: boolean }> {
  const id = newId();
  const inserted = await tx
    .insert(grants)
    .values({
      id,
      userId: input.userId,
      permissionKey: input.spec.key,
      scopeType: input.spec.scopeType,
      organizationId: input.spec.orgId,
      clinicId: input.spec.clinicId,
      grantedBy: input.grantedBy,
      sourceRoleId: input.sourceRoleId ?? null,
      expiresAt: input.spec.expiresAt,
      note: input.note ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: grants.id });
  if (inserted.length) return { id, created: true };
  const [existing] = await tx
    .select({ id: grants.id })
    .from(grants)
    .where(
      and(
        eq(grants.userId, input.userId),
        eq(grants.permissionKey, input.spec.key),
        eq(grants.scopeType, input.spec.scopeType),
        sql`${grants.organizationId} is not distinct from ${input.spec.orgId}`,
        sql`${grants.clinicId} is not distinct from ${input.spec.clinicId}`,
        isNull(grants.deletedAt),
      ),
    );
  return { id: existing?.id ?? id, created: false };
}

/** Expands a role template into concrete grant specs for the chosen units. */
export function expandRole(
  permissions: readonly { permissionKey: string; scopeType: ScopeType }[],
  clinicIds: readonly string[],
): GrantSpecInput[] {
  const out: GrantSpecInput[] = [];
  for (const p of permissions) {
    if (!permissionDefinition(p.permissionKey)) continue;
    if (p.scopeType === 'clinic') {
      for (const clinicId of clinicIds) out.push({ permissionKey: p.permissionKey, scopeType: 'clinic', clinicId });
    } else {
      out.push({ permissionKey: p.permissionKey, scopeType: p.scopeType, clinicId: null });
    }
  }
  return out;
}

export async function rolePermissionList(tx: Tx, roleId: string) {
  return tx
    .select({ permissionKey: rolePermissions.permissionKey, scopeType: rolePermissions.scopeType })
    .from(rolePermissions)
    .where(and(eq(rolePermissions.roleId, roleId), isNull(rolePermissions.deletedAt)));
}

/**
 * On invitation acceptance: applies the invitation's grants (and role) re-checked against the
 * inviter's *current* permissions. Anything the inviter no longer holds is skipped and audited.
 */
export async function applyInvitationGrants(
  ctx: ActionContext,
  inv: { id: string; organizationId: string | null; invitedBy: string; roleId: string | null; grantSpec: GrantSpecInput[]; clinicIds: string[] },
  userId: string,
): Promise<{ applied: number; skipped: number }> {
  const space: TeamSpace = inv.organizationId ? { kind: 'organization', orgId: inv.organizationId } : { kind: 'platform' };
  const inviterPerms = await ctx.services.permissions.forUser(inv.invitedBy);
  const specs: { spec: GrantSpecInput; roleId: string | null }[] = inv.grantSpec.map((spec) => ({ spec, roleId: null }));
  if (inv.roleId) {
    for (const spec of expandRole(await rolePermissionList(ctx.tx, inv.roleId), inv.clinicIds)) specs.push({ spec, roleId: inv.roleId });
  }
  let applied = 0;
  let skipped = 0;
  for (const { spec, roleId } of specs) {
    const grantSpec = toGrantSpec(space, spec);
    if (!inviterPerms.canGrant(grantSpec).ok) {
      skipped++;
      continue;
    }
    const r = await insertGrant(ctx.tx, { userId, spec: grantSpec, grantedBy: inv.invitedBy, sourceRoleId: roleId, note: `invitation:${inv.id}` });
    if (r.created) applied++;
  }
  if (skipped) {
    await ctx.audit({ action: 'team.invitation.grants_skipped', outcome: 'denied', organizationId: inv.organizationId, targetType: 'invitation', targetId: inv.id, metadata: { skipped } });
  }
  ctx.services.permissions.invalidate(userId);
  return { applied, skipped };
}
