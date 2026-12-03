import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { encryptionKeys, newId, withContext, type Db } from '@af/db';
import { hmacSha256 } from './primitives';

/**
 * Field-level envelope encryption (law 17).
 *
 * - Key-encryption keys (KEKs) come from the environment (or a KMS adapter later) and are
 *   identified by id. They never touch the database.
 * - Data-encryption keys (DEKs) are random 256-bit keys stored wrapped (AES-256-GCM) by a KEK
 *   in `encryption_keys`. Exactly one DEK is active; older ones stay decrypt-only until a
 *   re-encryption job has rewritten every value, then they are destroyed.
 * - Each value is AES-256-GCM encrypted with the active DEK and bound to `table.column:rowId`
 *   as additional authenticated data, so ciphertext cannot be swapped between rows/columns.
 *
 * Ciphertext format: `v1.<dekId>.<iv>.<ciphertext‖tag>` (base64url parts).
 *
 * Blind indexes (exact-match search on CPF, phone, e-mail) are HMAC-SHA256 over the
 * normalized value with a per-kind key derived (HKDF) from BLIND_INDEX_KEY.
 */
export type BlindIndexKind = 'email' | 'phone' | 'cpf' | 'cnpj' | /* Build 2 */ 'name_term' | 'document' | 'lot_code' | /* Build 4 */ 'tax_id';

interface LoadedDek {
  readonly id: string;
  readonly key: Buffer;
  readonly status: 'active' | 'decrypt_only' | 'retired';
}

export interface FieldEncryptionOptions {
  readonly keks: Map<string, Buffer>;
  readonly activeKekId: string;
  readonly blindIndexKey: Buffer;
}

export class FieldEncryption {
  private readonly deks = new Map<string, LoadedDek>();
  private active: LoadedDek | null = null;
  private readonly blindKeys = new Map<BlindIndexKind, Buffer>();

  constructor(
    private readonly db: Db,
    private readonly options: FieldEncryptionOptions,
  ) {
    if (!options.keks.has(options.activeKekId)) throw new Error(`active KEK "${options.activeKekId}" is not configured`);
    if (options.blindIndexKey.length < 32) throw new Error('BLIND_INDEX_KEY must be at least 32 bytes');
  }

  /** Loads every DEK and makes sure one is active. Safe to call concurrently from many processes. */
  async init(): Promise<void> {
    await this.reload();
    if (this.active) return;
    const id = newId();
    const dek = randomBytes(32);
    try {
      await withContext(this.db, { scope: 'system' }, (tx) =>
        tx.insert(encryptionKeys).values({
          id,
          purpose: 'field',
          kekId: this.options.activeKekId,
          wrappedKey: this.wrap(dek, id, this.options.activeKekId),
          status: 'active',
        }),
      );
    } catch {
      // Another process created the active DEK first; loading it below is enough.
    }
    await this.reload();
    if (!this.active) throw new Error('no active data-encryption key');
  }

  private async reload(): Promise<void> {
    const rows = await withContext(this.db, { scope: 'system' }, (tx) =>
      tx.select().from(encryptionKeys).where(and(eq(encryptionKeys.purpose, 'field'), isNull(encryptionKeys.deletedAt))),
    );
    for (const row of rows) {
      const kek = this.options.keks.get(row.kekId);
      if (!kek) throw new Error(`KEK "${row.kekId}" needed by DEK ${row.id} is not configured`);
      const loaded: LoadedDek = { id: row.id, key: this.unwrap(row.wrappedKey, row.id, row.kekId), status: row.status };
      this.deks.set(row.id, loaded);
      if (row.status === 'active') this.active = loaded;
    }
  }

  private wrap(dek: Buffer, dekId: string, kekId: string): Buffer {
    const kek = this.options.keks.get(kekId);
    if (!kek) throw new Error(`KEK ${kekId} missing`);
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', kek, iv);
    c.setAAD(Buffer.from(`dek:${dekId}`));
    const ct = Buffer.concat([c.update(dek), c.final()]);
    return Buffer.concat([iv, ct, c.getAuthTag()]);
  }

  private unwrap(wrapped: Buffer, dekId: string, kekId: string): Buffer {
    const kek = this.options.keks.get(kekId);
    if (!kek) throw new Error(`KEK ${kekId} missing`);
    const d = createDecipheriv('aes-256-gcm', kek, wrapped.subarray(0, 12));
    d.setAAD(Buffer.from(`dek:${dekId}`));
    d.setAuthTag(wrapped.subarray(wrapped.length - 16));
    return Buffer.concat([d.update(wrapped.subarray(12, wrapped.length - 16)), d.final()]);
  }

  encrypt(plaintext: string, aad: string): string {
    const dek = this.active;
    if (!dek) throw new Error('FieldEncryption.init() was not called');
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', dek.key, iv);
    c.setAAD(Buffer.from(aad));
    const ct = Buffer.concat([c.update(plaintext, 'utf8'), c.final(), c.getAuthTag()]);
    return `v1.${dek.id}.${iv.toString('base64url')}.${ct.toString('base64url')}`;
  }

  async decrypt(ciphertext: string, aad: string): Promise<string> {
    const parts = ciphertext.split('.');
    if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('unsupported ciphertext format');
    const [, dekId, ivB64, ctB64] = parts as [string, string, string, string];
    let dek = this.deks.get(dekId);
    if (!dek) {
      await this.reload();
      dek = this.deks.get(dekId);
      if (!dek) throw new Error(`unknown data-encryption key ${dekId}`);
    }
    const raw = Buffer.from(ctB64, 'base64url');
    const d = createDecipheriv('aes-256-gcm', dek.key, Buffer.from(ivB64, 'base64url'));
    d.setAAD(Buffer.from(aad));
    d.setAuthTag(raw.subarray(raw.length - 16));
    return Buffer.concat([d.update(raw.subarray(0, raw.length - 16)), d.final()]).toString('utf8');
  }

  async decryptNullable(ciphertext: string | null, aad: string): Promise<string | null> {
    return ciphertext === null ? null : this.decrypt(ciphertext, aad);
  }

  /** The id of the DEK a value was encrypted with (re-encryption jobs skip current values). */
  static dekIdOf(ciphertext: string): string | null {
    const parts = ciphertext.split('.');
    return parts.length === 4 ? (parts[1] ?? null) : null;
  }

  get activeDekId(): string {
    if (!this.active) throw new Error('FieldEncryption.init() was not called');
    return this.active.id;
  }

  blindIndex(kind: BlindIndexKind, normalizedValue: string): Buffer {
    let key = this.blindKeys.get(kind);
    if (!key) {
      key = Buffer.from(hkdfSync('sha256', this.options.blindIndexKey, Buffer.alloc(0), `blind-index:${kind}`, 32));
      this.blindKeys.set(kind, key);
    }
    return hmacSha256(key, normalizedValue);
  }

  /** Starts a new active DEK; the previous one becomes decrypt-only until re-encryption finishes. */
  async rotateDek(): Promise<string> {
    const id = newId();
    const dek = randomBytes(32);
    await withContext(this.db, { scope: 'system' }, async (tx) => {
      await tx
        .update(encryptionKeys)
        .set({ status: 'decrypt_only' })
        .where(and(eq(encryptionKeys.purpose, 'field'), eq(encryptionKeys.status, 'active')));
      await tx.insert(encryptionKeys).values({
        id,
        purpose: 'field',
        kekId: this.options.activeKekId,
        wrappedKey: this.wrap(dek, id, this.options.activeKekId),
        status: 'active',
      });
    });
    this.active = null;
    await this.reload();
    return id;
  }

  /** Re-wraps every DEK with the active KEK (after adding a new KEK to the environment). */
  async rewrapAll(): Promise<number> {
    let n = 0;
    await withContext(this.db, { scope: 'system' }, async (tx) => {
      for (const dek of this.deks.values()) {
        await tx
          .update(encryptionKeys)
          .set({ kekId: this.options.activeKekId, wrappedKey: this.wrap(dek.key, dek.id, this.options.activeKekId) })
          .where(eq(encryptionKeys.id, dek.id));
        n++;
      }
    });
    return n;
  }
}

/** AAD helper: binds a ciphertext to its table, column and row. */
export const aadFor = (table: string, column: string, rowId: string) => `${table}.${column}:${rowId}`;
