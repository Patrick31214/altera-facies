import { sql } from 'drizzle-orm';
import { isUuid, withContext } from '@af/db';
import type { Actor, Services, Tenant } from '../actions/types';
import { AppError } from '../errors';

interface TenantRow extends Record<string, unknown> {
  org_status: 'active' | 'suspended' | null;
  member: boolean;
  clinic_in_org: boolean | null;
  clinic_assigned: boolean | null;
}

/**
 * Validates X-Org-Id / X-Clinic-Id against the caller's memberships (contracts.md §3: tenant
 * headers are never trusted alone). Members need an active membership (and, for a unit, to
 * work there or hold an organization-level grant); the Founder and platform-team members may
 * enter any organization, where every action is still permission-checked.
 */
export async function resolveTenant(
  services: Services,
  actor: Actor | null,
  headers: { orgId?: string | null; clinicId?: string | null },
): Promise<Tenant> {
  const orgId = headers.orgId || null;
  const clinicId = headers.clinicId || null;
  if (!orgId && !clinicId) return { orgId: null, clinicId: null };
  if (!orgId || (orgId && !isUuid(orgId)) || (clinicId && !isUuid(clinicId))) {
    throw new AppError('tenant_invalid', { details: { reason: 'malformed' } });
  }
  if (!actor || actor.sessionState !== 'active') return { orgId: null, clinicId: null };
  const perms = await services.permissions.forUser(actor.userId);
  const platform = actor.isFounder || perms.grants.some((g) => g.scopeType === 'platform');
  const orgWide = perms.grants.some((g) => g.orgId === orgId && g.scopeType === 'organization');
  const r = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx.execute<TenantRow>(sql`
      select o.status as org_status,
        exists (select 1 from memberships m where m.organization_id = o.id and m.user_id = ${actor.userId}
                and m.deleted_at is null and m.status = 'active') as member,
        ${clinicId ? sql`exists (select 1 from clinics c where c.id = ${clinicId} and c.organization_id = o.id and c.deleted_at is null)` : sql`null`} as clinic_in_org,
        ${clinicId ? sql`exists (select 1 from membership_clinics mc join memberships m on m.id = mc.membership_id
                where mc.clinic_id = ${clinicId} and mc.deleted_at is null and m.user_id = ${actor.userId}
                  and m.organization_id = o.id and m.deleted_at is null)` : sql`null`} as clinic_assigned
      from organizations o where o.id = ${orgId} and o.deleted_at is null`),
  );
  const row = r.rows[0];
  if (!row) throw new AppError('tenant_invalid', { details: { reason: 'unknown_organization' } });
  if (!platform) {
    if (!row.member) throw new AppError('tenant_invalid', { details: { reason: 'not_a_member' } });
    if (row.org_status !== 'active') throw new AppError('tenant_invalid', { details: { reason: 'suspended' } });
  }
  if (clinicId) {
    if (!row.clinic_in_org) throw new AppError('tenant_invalid', { details: { reason: 'unknown_clinic' } });
    if (!platform && !row.clinic_assigned && !orgWide) throw new AppError('tenant_invalid', { details: { reason: 'not_assigned_to_clinic' } });
  }
  return { orgId, clinicId };
}
