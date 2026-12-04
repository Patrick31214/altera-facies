import { and, eq, isNotNull, isNull, notInArray, sql } from 'drizzle-orm';
import { grants, newId, permissions, rolePermissions, roles, roleTemplateOffers, withContext, type Db, type Tx } from '@af/db';
import { writeAudit } from '../audit/writer';
import { PERMISSIONS, ROLE_TEMPLATES, splitPermissionKey } from './catalog';

/**
 * Upserts the code catalog into the `permissions` table and soft-deletes retired keys
 * (grants referencing them stop working because the catalog no longer defines them).
 * Idempotent; runs on every API start and after migrations.
 */
export async function syncPermissionCatalog(db: Db): Promise<{ upserted: number; retired: number }> {
  return withContext(db, { scope: 'system' }, async (tx) => {
    for (const p of PERMISSIONS) {
      const { module, resource, action } = splitPermissionKey(p.key);
      await tx
        .insert(permissions)
        .values({
          id: newId(),
          key: p.key,
          module,
          resource,
          action,
          allowedScopes: [...p.allowedScopes],
          sensitive: p.sensitive,
          selfService: p.selfService,
        })
        .onConflictDoUpdate({
          target: permissions.key,
          set: {
            module,
            resource,
            action,
            allowedScopes: [...p.allowedScopes],
            sensitive: p.sensitive,
            selfService: p.selfService,
            deletedAt: null,
          },
          setWhere: sql`permissions.allowed_scopes is distinct from excluded.allowed_scopes
            or permissions.sensitive is distinct from excluded.sensitive
            or permissions.self_service is distinct from excluded.self_service
            or permissions.deleted_at is not null`,
        });
    }
    const retired = await tx
      .update(permissions)
      .set({ deletedAt: new Date(), deletionReason: 'retired from the code catalog' })
      .where(and(isNull(permissions.deletedAt), notInArray(permissions.key, PERMISSIONS.map((p) => p.key))))
      .returning({ key: permissions.key });
    return { upserted: PERMISSIONS.length, retired: retired.length };
  });
}

/**
 * Brings every built-in role (organizations' and the platform team's) up to its template: a
 * permission a release added to the template is granted once to each role of that template and
 * recorded as offered. Anything already offered — including a permission the organization removed
 * on purpose — is never added back. Idempotent; runs on every API start after the catalog sync.
 */
export async function syncRoleTemplates(db: Db): Promise<{ granted: number; roles: number }> {
  return withContext(db, { scope: 'system' }, async (tx) => {
    const builtIn = await tx
      .select({ id: roles.id, organizationId: roles.organizationId, systemKey: roles.systemKey })
      .from(roles)
      .where(and(isNotNull(roles.systemKey), isNull(roles.deletedAt)));
    const offered = await tx.select({ roleId: roleTemplateOffers.roleId, key: roleTemplateOffers.permissionKey, scope: roleTemplateOffers.scopeType }).from(roleTemplateOffers);
    const seen = new Set(offered.map((o) => `${o.roleId}|${o.key}|${o.scope}`));
    const templates = new Map(ROLE_TEMPLATES.map((t) => [t.systemKey, t]));
    let granted = 0;
    let touched = 0;
    let members = 0;
    for (const role of builtIn) {
      const template = templates.get(role.systemKey!);
      if (!template || (template.space === 'platform') !== (role.organizationId === null)) continue;
      const added: string[] = [];
      for (const p of template.permissions) {
        const id = `${role.id}|${p.key}|${p.scope}`;
        if (seen.has(id)) continue;
        seen.add(id);
        await tx.insert(roleTemplateOffers).values({ id: newId(), roleId: role.id, organizationId: role.organizationId, permissionKey: p.key, scopeType: p.scope }).onConflictDoNothing();
        const inserted = await tx
          .insert(rolePermissions)
          .values({ id: newId(), roleId: role.id, organizationId: role.organizationId, permissionKey: p.key, scopeType: p.scope })
          .onConflictDoNothing()
          .returning({ id: rolePermissions.id });
        if (inserted.length) {
          added.push(`${p.key}@${p.scope}`);
          members += await grantToHolders(tx, role.id, p.key, p.scope);
        }
      }
      if (added.length) {
        granted += added.length;
        touched++;
        await writeAudit(tx, {
          action: 'roles.template_upgrade',
          outcome: 'success',
          actorType: 'system',
          organizationId: role.organizationId,
          targetType: 'role',
          targetId: role.id,
          metadata: { systemKey: role.systemKey, added, memberGrants: members },
        });
      }
      members = 0;
    }
    return { granted, roles: touched };
  });
}

export interface HolderPlace {
  readonly userId: string;
  readonly orgId: string | null;
  readonly clinicId: string | null;
}

/**
 * Where a member who holds a role at `place` receives a permission of `scope`: platform
 * permissions on the platform, unit permissions at each unit, organization and own permissions in
 * the organization; null when the place cannot carry that scope.
 */
export function holderPlace(scope: 'platform' | 'organization' | 'clinic' | 'own', place: { userId: string; orgId: string | null; clinicId: string | null; scope: string }): HolderPlace | null {
  if (scope === 'platform') return place.scope === 'platform' ? { userId: place.userId, orgId: null, clinicId: null } : null;
  if (scope === 'clinic') return place.clinicId ? { userId: place.userId, orgId: place.orgId, clinicId: place.clinicId } : null;
  return place.orgId ? { userId: place.userId, orgId: place.orgId, clinicId: null } : null;
}

/**
 * Members whose grants came from this built-in role get the new permission at the places they
 * already hold that role (the organization, or each unit). A grant of the same key and place that
 * exists or was removed before is left alone: removals are the organization's decision.
 */
async function grantToHolders(tx: Tx, roleId: string, key: string, scope: 'platform' | 'organization' | 'clinic' | 'own'): Promise<number> {
  const places = await tx
    .selectDistinct({ userId: grants.userId, orgId: grants.organizationId, clinicId: grants.clinicId, scope: grants.scopeType })
    .from(grants)
    .where(and(eq(grants.sourceRoleId, roleId), isNull(grants.deletedAt)));
  const wanted = new Map<string, HolderPlace>();
  for (const p of places) {
    const w = holderPlace(scope, p);
    if (w) wanted.set(`${w.userId}|${w.orgId ?? ''}|${w.clinicId ?? ''}`, w);
  }
  let n = 0;
  for (const w of wanted.values()) {
    const prior = await tx
      .select({ id: grants.id })
      .from(grants)
      .where(
        and(
          eq(grants.userId, w.userId),
          eq(grants.permissionKey, key),
          eq(grants.scopeType, scope),
          w.orgId ? eq(grants.organizationId, w.orgId) : isNull(grants.organizationId),
          w.clinicId ? eq(grants.clinicId, w.clinicId) : isNull(grants.clinicId),
        ),
      )
      .limit(1);
    if (prior.length) continue;
    const r = await tx
      .insert(grants)
      .values({ id: newId(), userId: w.userId, permissionKey: key, scopeType: scope, organizationId: w.orgId, clinicId: w.clinicId, grantedBy: null, sourceRoleId: roleId, note: 'role template upgrade' })
      .onConflictDoNothing()
      .returning({ id: grants.id });
    n += r.length;
  }
  return n;
}
