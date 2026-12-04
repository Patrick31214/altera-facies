import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { afterAll, describe, expect, it } from 'vitest';
import * as schema from '../src/schema/index';
import { migrate } from '../src/migrate';
import { adminPool } from './helpers';
import { inject } from 'vitest';

const pool = adminPool();
afterAll(() => pool.end());

const tables = (Object.values(schema) as unknown[]).filter(
  (v): v is PgTable => typeof v === 'object' && v !== null && Symbol.for('drizzle:IsDrizzleTable') in v,
);

// Tables that intentionally do not carry soft-delete columns, with the reason.
const NO_SOFT_DELETE: Record<string, string> = {
  founder: 'permanent singleton; can never be removed',
  promo_link_clicks: 'append-only event stream',
  spend_ledger: 'append-only ledger; corrections are reversing entries',
  spend_ledger_keys: 'append-only idempotency index of the ledger',
  spend_counters: 'derived running totals',
  audit_events: 'append-only audit log',
  idempotency_keys: 'ephemeral request cache (24 h TTL)',
  // Build 2
  patient_counters: 'per-organization sequence for patient numbers',
  patient_search_terms: 'derived blind-index search terms, rewritten when a name changes',
  stock_movements: 'append-only stock ledger; corrections are reversing movements',
  purchase_order_counters: 'per-organization sequence for purchase order numbers (deletes blocked by a trigger)',
  purchase_receipts: 'append-only goods receipts (stock entries are reversed by new movements, never edited)',
  purchase_receipt_lines: 'append-only lines of a goods receipt',
  // Build 2 · patient portal
  portal_sign_in_events: 'append-only sign-in attempt log (rate limits and lockout)',
  // Build 4
  invoice_number_sequences: 'one counter row per year; never deleted (guarded by a trigger)',
  // Build 4 — partners and affiliates
  partner_link_clicks: 'append-only event stream',
  commission_entries: 'append-only ledger; corrections are reversing entries',
  // Build 4 — growth
  consent_records: 'append-only consent history (withdrawals are new records)',
  analytics_salts: 'daily analytics salts, destroyed after two days (security secret)',
  site_events: 'append-only, anonymous analytics events',
  site_metrics_daily: 'derived daily analytics rollups',
  sales_commissions: 'append-only agent commission ledger; corrections are reversal entries',
  sales_payout_items: 'append-only link between commissions and payouts',
};

// Tables where hard deletes are allowed: security secrets and ephemeral caches only.
const HARD_DELETE_ALLOWED = new Set([
  'credentials',
  'mfa_totp_factors',
  'recovery_codes',
  'refresh_tokens',
  'auth_tokens',
  'encryption_keys',
  'idempotency_keys',
  'spend_counters',
  // Build 2: a derived index (rewritten from the encrypted name)
  'patient_search_terms',
  // Build 2 · patient portal: one-time sign-in codes (security secrets)
  'portal_codes',
  // Build 4 — growth: the daily analytics salt is a security secret.
  'analytics_salts',
]);

describe('schema', () => {
  it('drizzle schema and the migrated database have exactly the same tables and columns', async () => {
    const { rows } = await pool.query<{ table_name: string; column_name: string }>(`
      select c.table_name, c.column_name from information_schema.columns c
      join pg_class k on k.relname = c.table_name and k.relkind in ('r', 'p')
      join pg_namespace n on n.oid = k.relnamespace and n.nspname = 'public'
      where c.table_schema = 'public' and c.table_name <> 'schema_migrations' and not k.relispartition`);
    const db = new Map<string, Set<string>>();
    for (const r of rows) {
      if (!db.has(r.table_name)) db.set(r.table_name, new Set());
      db.get(r.table_name)!.add(r.column_name);
    }
    const ts = new Map<string, Set<string>>();
    for (const t of tables) {
      const cfg = getTableConfig(t);
      ts.set(cfg.name, new Set(cfg.columns.map((c) => c.name)));
    }
    expect([...ts.keys()].sort()).toEqual([...db.keys()].sort());
    for (const [name, cols] of ts) {
      expect([...cols].sort(), `columns of ${name}`).toEqual([...db.get(name)!].sort());
    }
  });

  it('every mutable table has the standard and soft-delete columns', () => {
    for (const t of tables) {
      const cfg = getTableConfig(t);
      if (NO_SOFT_DELETE[cfg.name]) continue;
      const cols = new Set(cfg.columns.map((c) => c.name));
      for (const required of ['id', 'created_at', 'created_by', 'updated_at', 'updated_by', 'deleted_at', 'deleted_by', 'deletion_reason']) {
        expect(cols.has(required), `${cfg.name}.${required}`).toBe(true);
      }
    }
  });

  it('hard deletes are blocked on every table except secrets and caches', async () => {
    const { rows } = await pool.query<{ relname: string; has_guard: boolean }>(`
      select k.relname,
             exists (select 1 from pg_trigger t where t.tgrelid = k.oid
                     and t.tgname in ('af_no_delete', 'af_append_only', 'af_founder_immutable')) as has_guard
      from pg_class k join pg_namespace n on n.oid = k.relnamespace and n.nspname = 'public'
      where k.relkind in ('r', 'p') and not k.relispartition and k.relname <> 'schema_migrations'`);
    for (const r of rows) {
      if (HARD_DELETE_ALLOWED.has(r.relname)) continue;
      expect(r.has_guard, `${r.relname} must forbid hard deletes`).toBe(true);
    }
  });

  it('every foreign key is covered by an index whose leading columns match', async () => {
    const { rows } = await pool.query<{ conname: string; relname: string; covered: boolean }>(`
      select c.conname, k.relname,
        exists (
          select 1 from pg_index i
          where i.indrelid = c.conrelid
            and (i.indkey::int2[])[0:cardinality(c.conkey) - 1] = c.conkey
        ) as covered
      from pg_constraint c join pg_class k on k.oid = c.conrelid
      where c.contype = 'f' and c.connamespace = 'public'::regnamespace`);
    expect(rows.length).toBeGreaterThan(30);
    const missing = rows.filter((r) => !r.covered).map((r) => `${r.relname}.${r.conname}`);
    expect(missing).toEqual([]);
  });

  it('row-level security is enabled on every tenant table', async () => {
    const { rows } = await pool.query<{ relname: string; relrowsecurity: boolean }>(`
      select k.relname, k.relrowsecurity from pg_class k
      join pg_attribute a on a.attrelid = k.oid and a.attname = 'organization_id' and not a.attisdropped
      where k.relnamespace = 'public'::regnamespace and k.relkind in ('r', 'p') and not k.relispartition`);
    const notIsolated = rows.filter((r) => !r.relrowsecurity).map((r) => r.relname);
    expect(notIsolated).toEqual([]);
  });

  it('generates RFC 9562 UUIDv7 ids in the database', async () => {
    const { rows } = await pool.query<{ id: string }>('select af_uuidv7()::text as id from generate_series(1, 50)');
    for (const { id } of rows) {
      expect(id[14]).toBe('7');
      expect(['8', '9', 'a', 'b']).toContain(id[19]);
    }
    const ts = parseInt(rows[0]!.id.replace(/-/g, '').slice(0, 12), 16);
    expect(Math.abs(ts - Date.now())).toBeLessThan(60_000);
  });

  it('creates monthly partitions for the audit log and the spend ledger', async () => {
    const { rows } = await pool.query<{ relname: string }>(`
      select c.relname from pg_inherits i join pg_class c on c.oid = i.inhrelid
      where i.inhparent = 'audit_events'::regclass order by 1`);
    const now = new Date();
    const name = `audit_events_y${now.getUTCFullYear()}m${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    expect(rows.map((r) => r.relname)).toContain(name);
    expect(rows.map((r) => r.relname)).toContain('audit_events_default');
    expect(rows.length).toBeGreaterThanOrEqual(5);
  });

  it('refuses a migration that changed after it was applied', async () => {
    await pool.query(`update schema_migrations set checksum = 'tampered' where version = '0001'`);
    try {
      await expect(migrate({ adminUrl: inject('adminDatabaseUrl') })).rejects.toThrow(/checksum mismatch/);
    } finally {
      const { loadMigrations } = await import('../src/migrate');
      const first = loadMigrations()[0]!;
      await pool.query(`update schema_migrations set checksum = $1 where version = '0001'`, [first.checksum]);
    }
    const again = await migrate({ adminUrl: inject('adminDatabaseUrl') });
    expect(again.applied).toEqual([]);
  });
});
