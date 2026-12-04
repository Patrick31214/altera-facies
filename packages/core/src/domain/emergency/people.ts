import { inArray, sql } from 'drizzle-orm';
import { users, type Tx } from '@af/db';

/**
 * Active members of the organization who hold `key` over the whole organization or over `clinicId`
 * (own-scope grants do not count: they are about a person's own records). Ordered by name.
 */
export async function holdersAt(tx: Tx, orgId: string, clinicId: string, key: string): Promise<{ id: string; displayName: string }[]> {
  const r = await tx.execute<{ id: string; display_name: string }>(sql`
    select distinct u.id, u.display_name
    from grants g
    join memberships m on m.user_id = g.user_id and m.organization_id = ${orgId} and m.status = 'active' and m.deleted_at is null
    join users u on u.id = g.user_id and u.deleted_at is null
    where g.permission_key = ${key}
      and g.deleted_at is null
      and (g.expires_at is null or g.expires_at > now())
      and g.organization_id = ${orgId}
      and (g.scope_type = 'organization' or (g.scope_type = 'clinic' and g.clinic_id = ${clinicId}))
    order by u.display_name, u.id`);
  return r.rows.map((x) => ({ id: x.id, displayName: x.display_name }));
}

export async function displayNames(tx: Tx, ids: readonly (string | null)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  if (wanted.length === 0) return new Map();
  const rows = await tx.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, wanted));
  return new Map(rows.map((x) => [x.id, x.name]));
}
