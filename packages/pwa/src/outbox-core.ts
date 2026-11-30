/**
 * The offline outbox: mutations queued while offline (or failing for network reasons) and
 * replayed when the connection is back. Shared by the page and the service worker. Every
 * entry carries its Idempotency-Key, so a replay is applied once by the API.
 */
export interface OutboxEntry {
  readonly id: string;
  readonly createdAt: string;
  readonly method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: string | null;
  /** Short text for the outbox list ("Registrar evento da intercorrência"). */
  readonly label: string;
  /** Where to go to see the result (law 13). */
  readonly link: string | null;
  attempts: number;
  state: 'pending' | 'failed';
  lastError: string | null;
}

export const OUTBOX_DB = 'af-outbox';
export const OUTBOX_STORE = 'entries';
export const SYNC_TAG = 'af-outbox';

export function openOutbox(idb: IDBFactory = indexedDB): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = idb.open(OUTBOX_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(OUTBOX_STORE)) db.createObjectStore(OUTBOX_STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('indexedDB open failed'));
  });
}

function tx<T>(db: IDBDatabase, mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = db.transaction(OUTBOX_STORE, mode);
    const r = fn(t.objectStore(OUTBOX_STORE));
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('indexedDB request failed'));
  });
}

export const outboxPut = (db: IDBDatabase, e: OutboxEntry) => tx(db, 'readwrite', (s) => s.put(e)).then(() => undefined);
export const outboxDelete = (db: IDBDatabase, id: string) => tx(db, 'readwrite', (s) => s.delete(id)).then(() => undefined);
export const outboxAll = async (db: IDBDatabase) => (await tx<OutboxEntry[]>(db, 'readonly', (s) => s.getAll() as IDBRequest<OutboxEntry[]>)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));

export type ReplayResult = { readonly sent: number; readonly failed: number; readonly remaining: number };

/**
 * Replays pending entries in order. 2xx (and 409 idempotency replays) → removed; other 4xx →
 * kept as `failed` for a person to review (never silently dropped); network/5xx → stays pending.
 */
export async function replayOutbox(db: IDBDatabase, doFetch: typeof fetch): Promise<ReplayResult> {
  let sent = 0;
  let failed = 0;
  for (const e of await outboxAll(db)) {
    if (e.state !== 'pending') continue;
    let res: Response;
    try {
      res = await doFetch(e.url, { method: e.method, headers: e.headers, body: e.body, credentials: 'same-origin' });
    } catch (error) {
      e.attempts++;
      e.lastError = (error as Error).message || 'network';
      await outboxPut(db, e);
      break; // still offline: keep the order
    }
    if (res.ok) {
      await outboxDelete(db, e.id);
      sent++;
      continue;
    }
    e.attempts++;
    let code = `http_${res.status}`;
    try {
      code = ((await res.json()) as { error?: { code?: string } }).error?.code ?? code;
    } catch {
      // keep the status
    }
    e.lastError = code;
    if (res.status >= 500 || res.status === 429) {
      await outboxPut(db, e);
      break;
    }
    e.state = 'failed';
    await outboxPut(db, e);
    failed++;
  }
  const remaining = (await outboxAll(db)).length;
  return { sent, failed, remaining };
}
