import { and, isNull, notInArray, sql } from 'drizzle-orm';
import { newId, permissions, withContext, type Db } from '@af/db';
import { PERMISSIONS, splitPermissionKey } from './catalog';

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
