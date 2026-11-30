import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

export const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

export interface Migration {
  readonly version: string;
  readonly name: string;
  readonly sql: string;
  readonly checksum: string;
}

export function loadMigrations(dir: string = MIGRATIONS_DIR): Migration[] {
  return readdirSync(dir)
    .filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f))
    .sort()
    .map((file) => {
      const sql = readFileSync(join(dir, file), 'utf8');
      return {
        version: file.slice(0, 4),
        name: file.slice(5, -4),
        sql,
        checksum: createHash('sha256').update(sql).digest('hex'),
      };
    });
}

export interface MigrateOptions {
  /** Owner/superuser connection (DATABASE_ADMIN_URL). */
  readonly adminUrl: string;
  /** Optional login role for the API and worker, created as a member of af_app. */
  readonly appUser?: { name: string; password: string };
  readonly log?: (line: string) => void;
  /** Directory with the SQL files (defaults to packages/db/migrations; containers set MIGRATIONS_DIR). */
  readonly migrationsDir?: string;
}

export interface MigrateResult {
  readonly applied: string[];
  readonly partitionsCreated: number;
}

const LOCK_ID = 774_211_905; // arbitrary constant for pg_advisory_lock

function quoteIdent(name: string): string {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(name)) throw new Error(`unsafe role name: ${name}`);
  return `"${name}"`;
}

function quoteLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * Applies pending SQL migrations in order, each in its own transaction, under an advisory
 * lock (safe with several deploy processes). Applied migrations are verified by checksum:
 * editing a migration that already ran is refused.
 */
export async function migrate(options: MigrateOptions): Promise<MigrateResult> {
  const log = options.log ?? (() => undefined);
  const client = new pg.Client({ connectionString: options.adminUrl });
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query('select pg_advisory_lock($1)', [LOCK_ID]);
    await client.query(`
      create table if not exists schema_migrations (
        version text primary key,
        name text not null,
        checksum text not null,
        applied_at timestamptz not null default now()
      )`);
    const { rows } = await client.query<{ version: string; checksum: string }>(
      'select version, checksum from schema_migrations',
    );
    const done = new Map(rows.map((r) => [r.version, r.checksum]));
    for (const m of loadMigrations(options.migrationsDir ?? process.env.MIGRATIONS_DIR ?? MIGRATIONS_DIR)) {
      const previous = done.get(m.version);
      if (previous) {
        if (previous !== m.checksum) {
          throw new Error(`Migration ${m.version}_${m.name} changed after it was applied (checksum mismatch).`);
        }
        continue;
      }
      log(`applying ${m.version}_${m.name}`);
      await client.query('begin');
      try {
        await client.query(m.sql);
        await client.query('insert into schema_migrations (version, name, checksum) values ($1, $2, $3)', [
          m.version,
          m.name,
          m.checksum,
        ]);
        await client.query('commit');
        applied.push(`${m.version}_${m.name}`);
      } catch (error) {
        await client.query('rollback');
        throw new Error(`Migration ${m.version}_${m.name} failed: ${(error as Error).message}`, { cause: error });
      }
    }
    const parts = await client.query<{ n: number }>(
      `select af_ensure_monthly_partitions('audit_events', 1, 3) + af_ensure_monthly_partitions('spend_ledger', 1, 3) as n`,
    );
    if (options.appUser) {
      const role = quoteIdent(options.appUser.name);
      const exists = await client.query('select 1 from pg_roles where rolname = $1', [options.appUser.name]);
      if (exists.rowCount === 0) {
        await client.query(`create role ${role} login password ${quoteLiteral(options.appUser.password)} in role af_app`);
        log(`created login role ${options.appUser.name}`);
      } else {
        await client.query(`alter role ${role} login password ${quoteLiteral(options.appUser.password)}`);
        await client.query(`grant af_app to ${role}`);
      }
    }
    return { applied, partitionsCreated: Number(parts.rows[0]?.n ?? 0) };
  } finally {
    await client.query('select pg_advisory_unlock($1)', [LOCK_ID]).catch(() => undefined);
    await client.end();
  }
}
