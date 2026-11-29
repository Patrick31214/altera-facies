import { and, eq, isNotNull, isNull, type SQL } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import type { DbOrTx } from './client';

/** Widens a soft-deletable table to the generic PgTable the query builder accepts. */
function asTable(table: SoftDeletable): PgTable {
  return table;
}

/** Any table that carries the standard soft-delete columns. */
export type SoftDeletable = PgTable & {
  id: PgColumn;
  deletedAt: PgColumn;
  deletedBy: PgColumn;
  deletionReason: PgColumn;
};

export function notDeleted(table: SoftDeletable): SQL {
  return isNull(table.deletedAt);
}

export function onlyDeleted(table: SoftDeletable): SQL {
  return isNotNull(table.deletedAt);
}

export interface SoftDeleteInput {
  readonly id: string;
  readonly by: string | null;
  readonly reason: string;
  /** Additional predicate (e.g. tenant id) the row must satisfy. */
  readonly where?: SQL;
}

/**
 * Soft-deletes one row and returns it as it was before and after (for the audit log).
 * Returns null when the row does not exist or is already deleted.
 */
export async function softDeleteRow<T extends SoftDeletable>(
  db: DbOrTx,
  table: T,
  input: SoftDeleteInput,
): Promise<{ before: T['$inferSelect']; after: T['$inferSelect'] } | null> {
  const predicate = and(eq(table.id, input.id), isNull(table.deletedAt), input.where);
  const [before] = (await db.select().from(asTable(table)).where(predicate).for('update')) as T['$inferSelect'][];
  if (!before) return null;
  const [after] = (await db
    .update(table as PgTable)
    .set({ deletedAt: new Date(), deletedBy: input.by, deletionReason: input.reason })
    .where(eq(table.id, input.id))
    .returning()) as T['$inferSelect'][];
  return { before, after: after as T['$inferSelect'] };
}

/** Restores a soft-deleted row. Returns null when the row is not deleted. */
export async function restoreRow<T extends SoftDeletable>(
  db: DbOrTx,
  table: T,
  input: { readonly id: string; readonly where?: SQL },
): Promise<{ before: T['$inferSelect']; after: T['$inferSelect'] } | null> {
  const predicate = and(eq(table.id, input.id), isNotNull(table.deletedAt), input.where);
  const [before] = (await db.select().from(asTable(table)).where(predicate).for('update')) as T['$inferSelect'][];
  if (!before) return null;
  const [after] = (await db
    .update(table as PgTable)
    .set({ deletedAt: null, deletedBy: null, deletionReason: null })
    .where(eq(table.id, input.id))
    .returning()) as T['$inferSelect'][];
  return { before, after: after as T['$inferSelect'] };
}
