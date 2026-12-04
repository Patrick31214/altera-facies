/**
 * Offline data for critical screens (law 20): what a screen must show with no connection (Emergency
 * Assist protocols, referral contacts, hyaluronidase stock, an incident in progress) is kept in
 * IndexedDB, next to the service worker's HTTP cache. Keys are namespaced per signed-in person, so
 * another person on the same device never reads it; `clearOfflineData()` removes everything (sign-out).
 */
export const OFFLINE_DB = 'af-offline';
export const OFFLINE_STORE = 'kv';

export interface OfflineRecord<T> {
  readonly key: string;
  readonly value: T;
  /** When the value was saved (ISO 8601): screens show how fresh the copy is. */
  readonly savedAt: string;
}

export function openOfflineStore(idb: IDBFactory = indexedDB): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = idb.open(OFFLINE_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(OFFLINE_STORE)) db.createObjectStore(OFFLINE_STORE, { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('indexedDB open failed'));
  });
}

function run<T>(db: IDBDatabase, mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = db.transaction(OFFLINE_STORE, mode);
    const r = fn(t.objectStore(OFFLINE_STORE));
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('indexedDB request failed'));
  });
}

async function withStore<T>(fn: (db: IDBDatabase) => Promise<T>, idb?: IDBFactory): Promise<T> {
  const db = await openOfflineStore(idb);
  try {
    return await fn(db);
  } finally {
    db.close();
  }
}

/** Saves a value under `namespace:key`. */
export function offlinePut<T>(namespace: string, key: string, value: T, idb?: IDBFactory): Promise<OfflineRecord<T>> {
  const record: OfflineRecord<T> = { key: `${namespace}:${key}`, value, savedAt: new Date().toISOString() };
  return withStore((db) => run(db, 'readwrite', (s) => s.put(record)).then(() => record), idb);
}

export function offlineGet<T>(namespace: string, key: string, idb?: IDBFactory): Promise<OfflineRecord<T> | null> {
  return withStore(async (db) => ((await run<OfflineRecord<T> | undefined>(db, 'readonly', (s) => s.get(`${namespace}:${key}`) as IDBRequest<OfflineRecord<T> | undefined>)) ?? null), idb);
}

export function offlineDelete(namespace: string, key: string, idb?: IDBFactory): Promise<void> {
  return withStore((db) => run(db, 'readwrite', (s) => s.delete(`${namespace}:${key}`)).then(() => undefined), idb);
}

/** Every record whose key starts with `namespace:prefix`, oldest first. */
export function offlineList<T>(namespace: string, prefix = '', idb?: IDBFactory): Promise<OfflineRecord<T>[]> {
  const lower = `${namespace}:${prefix}`;
  return withStore(
    async (db) =>
      (await run<OfflineRecord<T>[]>(db, 'readonly', (s) => s.getAll(IDBKeyRange.bound(lower, `${lower}￿`)) as IDBRequest<OfflineRecord<T>[]>)).sort((a, b) => a.savedAt.localeCompare(b.savedAt)),
    idb,
  );
}

/** Removes every offline copy (call on sign-out, with the service worker's CLEAR_USER_DATA). */
export function clearOfflineData(idb?: IDBFactory): Promise<void> {
  return withStore((db) => run(db, 'readwrite', (s) => s.clear()).then(() => undefined), idb);
}

/**
 * A UUIDv7 made on the device (RFC 9562): records created offline (an incident, its events) carry their
 * final id from the start, so replays are idempotent on the server.
 */
export function uuidv7(now: number = Date.now(), random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  const bytes = random(16);
  const ms = BigInt(now);
  for (let i = 0; i < 6; i++) bytes[i] = Number((ms >> BigInt(8 * (5 - i))) & 0xffn);
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
