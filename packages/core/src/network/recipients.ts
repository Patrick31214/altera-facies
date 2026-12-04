import { and, eq, isNull, sql } from 'drizzle-orm';
import { grants, memberships, type Tx } from '@af/db';

/** Active members of an organization holding a permission there (any unit of it, or organization-wide). */
export async function orgUsersWith(tx: Tx, organizationId: string, permission: string): Promise<string[]> {
  const r = await tx
    .selectDistinct({ userId: grants.userId })
    .from(grants)
    .innerJoin(memberships, and(eq(memberships.userId, grants.userId), eq(memberships.organizationId, organizationId), isNull(memberships.deletedAt), eq(memberships.status, 'active')))
    .where(and(eq(grants.permissionKey, permission), isNull(grants.deletedAt), eq(grants.organizationId, organizationId), sql`(${grants.expiresAt} is null or ${grants.expiresAt} > now())`));
  return r.map((x) => x.userId);
}

/** Platform users holding a permission at platform scope (who hears about the platform's own payouts). */
export async function platformUsersWith(tx: Tx, permission: string): Promise<string[]> {
  const r = await tx
    .selectDistinct({ userId: grants.userId })
    .from(grants)
    .where(and(eq(grants.permissionKey, permission), eq(grants.scopeType, 'platform'), isNull(grants.deletedAt), sql`(${grants.expiresAt} is null or ${grants.expiresAt} > now())`));
  return r.map((x) => x.userId);
}
