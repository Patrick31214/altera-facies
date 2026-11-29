import { FieldEncryption, PermissionEngine, parseKeyList } from '@af/core';
import { createDatabase } from '@af/db';

/** Minimal runtime for CLI scripts: database, encryption, permission engine. */
export async function cliRuntime() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  const keks = parseKeyList(required('ENCRYPTION_KEKS'));
  const database = createDatabase({ url, max: 4, applicationName: 'af-cli' });
  const crypto = new FieldEncryption(database.db, {
    keks,
    activeKekId: required('ENCRYPTION_ACTIVE_KEK'),
    blindIndexKey: Buffer.from(required('BLIND_INDEX_KEY'), 'base64'),
  });
  await crypto.init();
  return { database, db: database.db, crypto, permissions: new PermissionEngine(database.db) };
}

export function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is required`);
  return v;
}
