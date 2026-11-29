import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withContext } from '@af/db';
import { FieldEncryption, aadFor, parseKeyList } from '../src/index';
import { TEST_BLIND, TEST_KEK, createHarness, type Harness } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await createHarness('crypto');
});
afterAll(() => h.close());

describe('field-level envelope encryption', () => {
  it('round-trips and binds ciphertext to its table, column and row', async () => {
    const aad = aadFor('patients', 'cpf', 'row-1');
    const ct = h.services.crypto.encrypt('52998224725', aad);
    expect(ct).toMatch(/^v1\.[0-9a-f-]{36}\.[\w-]+\.[\w-]+$/);
    expect(ct).not.toContain('52998224725');
    expect(await h.services.crypto.decrypt(ct, aad)).toBe('52998224725');
    await expect(h.services.crypto.decrypt(ct, aadFor('patients', 'cpf', 'row-2'))).rejects.toThrow();
    await expect(h.services.crypto.decrypt('v2.x.y.z', aad)).rejects.toThrow(/format/);
    expect(await h.services.crypto.decryptNullable(null, aad)).toBeNull();
    // Same plaintext → different ciphertext (random IV), same blind index.
    expect(h.services.crypto.encrypt('a', aad)).not.toBe(h.services.crypto.encrypt('a', aad));
    expect(h.services.crypto.blindIndex('cpf', '52998224725').equals(h.services.crypto.blindIndex('cpf', '52998224725'))).toBe(true);
    expect(h.services.crypto.blindIndex('cpf', '1').equals(h.services.crypto.blindIndex('phone', '1'))).toBe(false);
  });

  it('rotates the data key (old values stay readable) and re-wraps under a new KEK', async () => {
    const aad = aadFor('t', 'c', '1');
    const old = h.services.crypto.encrypt('before rotation', aad);
    const oldDek = FieldEncryption.dekIdOf(old);
    const newDek = await h.services.crypto.rotateDek();
    expect(newDek).not.toBe(oldDek);
    const fresh = h.services.crypto.encrypt('after rotation', aad);
    expect(FieldEncryption.dekIdOf(fresh)).toBe(newDek);
    expect(await h.services.crypto.decrypt(old, aad)).toBe('before rotation');

    // A second process configured with a new active KEK (old one kept for unwrapping) re-wraps.
    const newKek = Buffer.alloc(32, 11);
    const rotated = new FieldEncryption(h.services.db, { keks: new Map([['test-kek', TEST_KEK], ['kek-2', newKek]]), activeKekId: 'kek-2', blindIndexKey: TEST_BLIND });
    await rotated.init();
    expect(await rotated.rewrapAll()).toBe(2);
    const kekIds = await withContext(h.services.db, { scope: 'system' }, (tx) => tx.execute<{ kek_id: string }>(sql`select distinct kek_id from encryption_keys`));
    expect(kekIds.rows.map((r) => r.kek_id)).toEqual(['kek-2']);
    // Only the new KEK is needed from now on.
    const onlyNew = new FieldEncryption(h.services.db, { keks: new Map([['kek-2', newKek]]), activeKekId: 'kek-2', blindIndexKey: TEST_BLIND });
    await onlyNew.init();
    expect(await onlyNew.decrypt(old, aad)).toBe('before rotation');
    expect(onlyNew.activeDekId).toBe(newDek);
  });

  it('validates configuration', () => {
    expect(() => new FieldEncryption(h.services.db, { keks: new Map(), activeKekId: 'x', blindIndexKey: TEST_BLIND })).toThrow(/not configured/);
    expect(() => new FieldEncryption(h.services.db, { keks: new Map([['x', TEST_KEK]]), activeKekId: 'x', blindIndexKey: Buffer.alloc(8) })).toThrow(/BLIND_INDEX_KEY/);
    const keys = parseKeyList(`a:${Buffer.alloc(32, 1).toString('base64')}, b:${Buffer.alloc(32, 2).toString('base64')}`);
    expect([...keys.keys()]).toEqual(['a', 'b']);
    expect(() => parseKeyList('a:short')).toThrow(/32 bytes/);
    expect(() => parseKeyList('nokey')).toThrow();
    expect(() => parseKeyList('')).toThrow(/at least one/);
    expect(() => parseKeyList(`bad id:${Buffer.alloc(32).toString('base64')}`)).toThrow(/invalid key id/);
    const uninit = new FieldEncryption(h.services.db, { keks: new Map([['x', TEST_KEK]]), activeKekId: 'x', blindIndexKey: TEST_BLIND });
    expect(() => uninit.encrypt('a', 'b')).toThrow(/init/);
    expect(() => uninit.activeDekId).toThrow(/init/);
  });
});
