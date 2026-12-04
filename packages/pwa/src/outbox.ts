import { nextOutboxSeq, openOutbox, outboxAll, outboxPut, replayOutbox, SYNC_TAG, type OutboxEntry } from './outbox-core';

export * from './outbox-core';

/**
 * Page side of the outbox. `sendOrQueue` sends a mutation now; when the network fails it is
 * queued (same Idempotency-Key) and replayed later — by Background Sync where the browser has it,
 * otherwise when the page is back online or visible again.
 */
export interface QueuedRequest {
  readonly method: OutboxEntry['method'];
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body?: unknown;
  readonly label: string;
  readonly link?: string | null;
}

export type SendResult<T> = { readonly status: 'sent'; readonly response: T } | { readonly status: 'queued'; readonly id: string };

export function newOutboxId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export async function queueRequest(req: QueuedRequest): Promise<string> {
  const headers = { ...req.headers };
  headers['idempotency-key'] ??= newOutboxId();
  const entry: OutboxEntry = {
    id: newOutboxId(),
    createdAt: new Date().toISOString(),
    seq: nextOutboxSeq(),
    method: req.method,
    url: req.url,
    headers,
    body: req.body === undefined ? null : JSON.stringify(req.body),
    label: req.label,
    link: req.link ?? null,
    attempts: 0,
    state: 'pending',
    lastError: null,
  };
  const db = await openOutbox();
  await outboxPut(db, entry);
  db.close();
  await requestSync();
  notifyChange();
  return entry.id;
}

export async function sendOrQueue<T>(req: QueuedRequest, doFetch: typeof fetch = fetch): Promise<SendResult<T>> {
  const headers: Record<string, string> = { 'content-type': 'application/json', ...req.headers };
  headers['idempotency-key'] ??= newOutboxId();
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return { status: 'queued', id: await queueRequest({ ...req, headers }) };
  let res: Response;
  try {
    res = await doFetch(req.url, { method: req.method, headers, body: req.body === undefined ? null : JSON.stringify(req.body), credentials: 'same-origin' });
  } catch {
    return { status: 'queued', id: await queueRequest({ ...req, headers }) };
  }
  if (res.status >= 500 && res.headers.get('x-af-offline') === '1') return { status: 'queued', id: await queueRequest({ ...req, headers }) };
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { response: res });
  return { status: 'sent', response: (res.status === 204 ? null : await res.json()) as T };
}

async function requestSync(): Promise<void> {
  try {
    const reg = (await navigator.serviceWorker?.ready) as (ServiceWorkerRegistration & { sync?: { register(tag: string): Promise<void> } }) | undefined;
    if (reg?.sync) await reg.sync.register(SYNC_TAG);
  } catch {
    // No Background Sync (Safari): the page replays on 'online' / visibility.
  }
}

export async function flushOutbox(doFetch: typeof fetch = fetch) {
  const db = await openOutbox();
  try {
    return await replayOutbox(db, doFetch);
  } finally {
    db.close();
    notifyChange();
  }
}

export async function listOutbox(): Promise<OutboxEntry[]> {
  const db = await openOutbox();
  try {
    return await outboxAll(db);
  } finally {
    db.close();
  }
}

const listeners = new Set<() => void>();
export function onOutboxChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function notifyChange() {
  for (const fn of listeners) fn();
}
