import { expireProposals, aadFor, type Services } from '@af/core';
import { withContext } from '@af/db';
import { sql } from 'drizzle-orm';
import type { JobHandler } from '../framework';

/** Next months' partitions of the append-only tables (audit log, spend ledger). */
export const partitionsHandler: JobHandler = async ({ services }) => {
  const r = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx.execute<{ n: number }>(sql`select af_ensure_monthly_partitions('audit_events', 1, 6) + af_ensure_monthly_partitions('spend_ledger', 1, 6) as n`),
  );
  return { partitionsCreated: Number(r.rows[0]?.n ?? 0) };
};

/**
 * Destroys expired security secrets (law 3 exception) and expires stale sessions:
 * used or expired refresh tokens, used or expired one-time tokens, expired idempotency records.
 */
export const authCleanupHandler: JobHandler = async ({ services }) => {
  return withContext(services.db, { scope: 'system' }, async (tx) => {
    const sessions = await tx.execute(sql`
      update sessions set state = 'expired', token_hash = null
      where state in ('active', 'pending_mfa', 'pending_mfa_setup') and (absolute_expires_at <= now() or idle_expires_at <= now())`);
    const refresh = await tx.execute(sql`
      delete from refresh_tokens where expires_at <= now() or (used_at is not null and used_at <= now() - interval '1 day')`);
    const tokens = await tx.execute(sql`delete from auth_tokens where expires_at <= now() or used_at is not null`);
    const idem = await tx.execute(sql`delete from idempotency_keys where expires_at <= now()`);
    const pending = await tx.execute(sql`delete from mfa_totp_factors where confirmed_at is null and created_at <= now() - interval '1 day'`);
    return {
      sessionsExpired: sessions.rowCount ?? 0,
      refreshTokensDeleted: refresh.rowCount ?? 0,
      authTokensDeleted: tokens.rowCount ?? 0,
      idempotencyKeysDeleted: idem.rowCount ?? 0,
      abandonedTotpSetups: pending.rowCount ?? 0,
    };
  });
};

export const proposalsExpireHandler: JobHandler = async ({ services }) => ({ expired: await expireProposals({ services }) });

/** Every encrypted column: [table, column, id column]. AAD binds each value to table.column:id. */
export const ENCRYPTED_COLUMNS: readonly [table: string, column: string, aadColumn: string][] = [
  ['users', 'email_ciphertext', 'email'],
  ['users', 'phone_ciphertext', 'phone'],
  // Build 4 (migration 0100): the CNPJ columns became the generic tax-ID columns; the AAD label stays 'cnpj'.
  ['organizations', 'tax_id_ciphertext', 'cnpj'],
  ['clinics', 'tax_id_ciphertext', 'cnpj'],
  ['clinics', 'phone_ciphertext', 'phone'],
  ['invitations', 'email_ciphertext', 'email'],
  ['mfa_totp_factors', 'secret_ciphertext', 'secret'],
  // Build 2
  ['push_subscriptions', 'endpoint_ciphertext', 'endpoint'],
  ['push_subscriptions', 'p256dh_ciphertext', 'p256dh'],
  ['push_subscriptions', 'auth_ciphertext', 'auth'],
  ['ai_messages', 'content_ciphertext', 'content'],
  ['stored_objects', 'dek_ciphertext', 'dek'],
];

/**
 * After a data-key rotation: rewrites every value encrypted with an older data key, in batches,
 * then retires the old keys (destroyed by a later run once nothing references them).
 */
export async function reencryptAll(services: Services, batchSize = 500): Promise<{ rewritten: number; retired: number }> {
  const active = services.crypto.activeDekId;
  let rewritten = 0;
  for (const [table, column, aadColumn] of ENCRYPTED_COLUMNS) {
    for (;;) {
      const rows = await withContext(services.db, { scope: 'system' }, (tx) =>
        tx.execute<{ id: string; value: string }>(sql.raw(`
          select id, ${column} as value from ${table}
          where ${column} is not null and split_part(${column}, '.', 2) <> '${active}'
          limit ${batchSize}`)),
      );
      if (rows.rows.length === 0) break;
      await withContext(services.db, { scope: 'system' }, async (tx) => {
        for (const row of rows.rows) {
          const aad = aadFor(table, aadColumn, row.id);
          const plain = await services.crypto.decrypt(row.value, aad);
          await tx.execute(sql`update ${sql.identifier(table)} set ${sql.identifier(column)} = ${services.crypto.encrypt(plain, aad)} where id = ${row.id}`);
        }
      });
      rewritten += rows.rows.length;
    }
  }
  const retired = await withContext(services.db, { scope: 'system' }, (tx) =>
    tx.execute(sql`update encryption_keys set status = 'retired' where status = 'decrypt_only'`),
  );
  return { rewritten, retired: retired.rowCount ?? 0 };
}

export const reencryptHandler: JobHandler = async ({ services }) => reencryptAll(services);
