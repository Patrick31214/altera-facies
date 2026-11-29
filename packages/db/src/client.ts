import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema/index';

export type Schema = typeof schema;
export type Db = NodePgDatabase<Schema>;
/** A transaction handle (same query API as Db). */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type DbOrTx = Db | Tx;

// timestamptz -> Date (default), bigint (int8) -> number when safe, else string. Money and
// counters are bigint columns read in { mode: 'number' }; values above 2^53 are rejected.
pg.types.setTypeParser(pg.types.builtins.INT8, (value: string) => {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new RangeError(`int8 value ${value} exceeds the safe integer range`);
  return n;
});

export interface DatabaseOptions {
  readonly url: string;
  readonly max?: number;
  readonly applicationName?: string;
  readonly statementTimeoutMs?: number;
}

export interface Database {
  readonly db: Db;
  readonly pool: pg.Pool;
  close(): Promise<void>;
}

export function createDatabase(options: DatabaseOptions): Database {
  const pool = new pg.Pool({
    connectionString: options.url,
    max: options.max ?? 20,
    application_name: options.applicationName ?? 'altera',
    statement_timeout: options.statementTimeoutMs ?? 15_000,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
  const db = drizzle(pool, { schema, casing: 'snake_case' });
  return { db, pool, close: () => pool.end() };
}

/**
 * The context the database sees for one transaction (row-level security input).
 * - tenant: only rows of `orgId` (plus the user's own memberships/grants) are visible.
 * - platform: set only after the permission engine authorised a platform-scoped action.
 * - system: internal jobs, migrations-time tasks and pre-authentication lookups.
 */
export interface DbContext {
  readonly scope: 'tenant' | 'platform' | 'system';
  readonly userId?: string | null;
  readonly orgId?: string | null;
}

/** Runs `fn` in a transaction with the RLS context applied via SET LOCAL semantics. */
export async function withContext<T>(db: Db, ctx: DbContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await applyContext(tx, ctx);
    return fn(tx);
  });
}

export async function applyContext(tx: Tx, ctx: DbContext): Promise<void> {
  await tx.execute(
    sql`select set_config('app.scope', ${ctx.scope}, true),
               set_config('app.user_id', ${ctx.userId ?? ''}, true),
               set_config('app.org_id', ${ctx.orgId ?? ''}, true)`,
  );
}

export { schema };
