'use client';

import { offlineDelete, offlineGet, offlineList, offlinePut, openOutbox, outboxAll, outboxDelete, outboxPut, sendOrQueue, type SendResult } from '@af/pwa';
import type { paths } from '@af/sdk';

/**
 * Emergency Assist data, offline first (law 20). What the screen needs with no connection — the
 * approved protocols, the referral contacts, the hyaluronidase lots and the incident in progress — is
 * read from the network when there is one and kept in IndexedDB (per person); the incident and its
 * events are written through the outbox (@af/pwa), each with its own id and Idempotency-Key, so they
 * reach the server exactly once when the connection is back.
 */
export type AppProtocol = paths['/clinics/{clinicId}/emergency-protocols']['get']['responses']['200']['content']['application/json'][number];
export type AppContact = paths['/clinics/{clinicId}/referral-contacts']['get']['responses']['200']['content']['application/json'][number];
export type AppLot = paths['/clinics/{clinicId}/stock/lots']['get']['responses']['200']['content']['application/json']['items'][number];
export type Step = AppProtocol['steps'][number];

export interface Tenant {
  readonly userId: string;
  readonly orgId: string;
  readonly clinicId: string;
  readonly locale: string;
}

export interface Cached<T> {
  readonly data: T;
  /** When this copy was fetched from the server. */
  readonly savedAt: string;
  /** False when it comes from the device because there is no connection. */
  readonly live: boolean;
}

function cookie(name: string): string | null {
  for (const part of document.cookie.split('; ')) {
    const i = part.indexOf('=');
    if (part.slice(0, i) === name) return decodeURIComponent(part.slice(i + 1));
  }
  return null;
}

export function headersFor(t: Tenant): Record<string, string> {
  const csrf = cookie('__Host-af_csrf') ?? cookie('af_csrf');
  return { 'x-org-id': t.orgId, 'x-clinic-id': t.clinicId, 'accept-language': t.locale, ...(csrf ? { 'x-csrf-token': csrf } : {}) };
}

/** Network first; the device's copy when offline (or when the server cannot be reached). */
export async function cachedGet<T>(t: Tenant, path: string, key: string): Promise<Cached<T> | null> {
  try {
    const res = await fetch(`/v1${path}`, { headers: headersFor(t), credentials: 'same-origin' });
    if (res.ok && res.headers.get('x-af-offline') !== '1') {
      const data = (await res.json()) as T;
      const saved = await offlinePut(t.userId, key, data).catch(() => null);
      return { data, savedAt: saved?.savedAt ?? new Date().toISOString(), live: true };
    }
  } catch {
    // offline: fall through to the device's copy
  }
  const local = await offlineGet<T>(t.userId, key).catch(() => null);
  return local ? { data: local.value, savedAt: local.savedAt, live: false } : null;
}

export const protocolsKey = (clinicId: string) => `emergency:protocols:${clinicId}`;
export const contactsKey = (clinicId: string) => `emergency:contacts:${clinicId}`;
export const lotsKey = (clinicId: string) => `emergency:lots:${clinicId}`;
export const incidentKey = (id: string) => `emergency:incident:${id}`;

export const loadProtocols = (t: Tenant) => cachedGet<AppProtocol[]>(t, `/clinics/${t.clinicId}/emergency-protocols`, protocolsKey(t.clinicId));
export const loadContacts = (t: Tenant) => cachedGet<AppContact[]>(t, `/clinics/${t.clinicId}/referral-contacts`, contactsKey(t.clinicId));
export const loadHyaluronidase = (t: Tenant) =>
  cachedGet<{ items: AppLot[]; nextCursor: string | null }>(t, `/clinics/${t.clinicId}/stock/lots?limit=100&inStock=true&productKind=hyaluronidase`, lotsKey(t.clinicId));

// ── The incident in progress (kept on the device until the server has it all) ──────────────
export type EventKind = 'started' | 'step_completed' | 'step_reopened' | 'note' | 'photo_attached' | 'call_started' | 'dose_given' | 'ended';

export interface LocalDose {
  readonly lotId?: string | null;
  readonly lotCode?: string | null;
  readonly productId?: string | null;
  readonly productName?: string | null;
  readonly quantity: number;
  readonly unit: 'U' | 'ml' | 'vial';
}

export interface LocalEvent {
  readonly id: string;
  readonly kind: EventKind;
  readonly stepId: string | null;
  readonly occurredAt: string;
  readonly elapsedSeconds: number;
  readonly note: string | null;
  readonly dose?: LocalDose | null;
  readonly objectId?: string | null;
  readonly contactId?: string | null;
  /** sent: the server answered; queued: waiting in the outbox. */
  state: 'sent' | 'queued';
}

export interface LocalIncident {
  readonly id: string;
  readonly orgId: string;
  readonly clinicId: string;
  readonly protocol: AppProtocol;
  readonly patientId: string | null;
  readonly sessionId: string | null;
  readonly context: string | null;
  readonly startedAt: string;
  readonly startedBy: string;
  headerState: 'sent' | 'queued';
  events: LocalEvent[];
  status: 'open' | 'closed';
}

export const saveIncident = (t: Tenant, i: LocalIncident) => offlinePut(t.userId, incidentKey(i.id), i).then(() => i);
export const readIncident = async (t: Tenant, id: string) => (await offlineGet<LocalIncident>(t.userId, incidentKey(id)).catch(() => null))?.value ?? null;
export const listLocalIncidents = async (t: Tenant) => (await offlineList<LocalIncident>(t.userId, 'emergency:incident:').catch(() => [])).map((r) => r.value);
export const forgetIncident = (t: Tenant, id: string) => offlineDelete(t.userId, incidentKey(id));

/** Seconds since the start (whole milliseconds), never negative. */
export const elapsedSince = (startedAt: string, now = Date.now()) => Math.max(0, Math.round(now - new Date(startedAt).getTime()) / 1000);

/** Whole-second ISO 8601 in UTC, as the iPhone app encodes dates. */
export const isoNow = (ms = Date.now()) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z');

/**
 * The outbox entry is written before the browser is asked for a Background Sync; where no service worker
 * is active yet that request never settles, so a write still counts as queued after a short wait.
 */
function settle<T>(p: Promise<SendResult<T>>, ms = 4000): Promise<SendResult<T>> {
  return Promise.race([p, new Promise<SendResult<T>>((resolve) => window.setTimeout(() => resolve({ status: 'queued', id: '' }), ms))]);
}

export async function sendHeader(t: Tenant, i: LocalIncident, label: string): Promise<SendResult<unknown>> {
  return settle(sendOrQueue(
    {
      method: 'PUT',
      url: `/v1/incidents/${i.id}`,
      headers: { ...headersFor(t), 'idempotency-key': `incident-${i.id}` },
      body: { id: i.id, sessionId: i.sessionId, patientId: i.patientId, protocolId: i.protocol.id, protocolVersion: i.protocol.version, startedAt: i.startedAt, context: i.context },
      label,
      link: `/emergencia?intercorrencia=${i.id}`,
    }),
  );
}

export async function sendEvents(t: Tenant, incidentId: string, events: LocalEvent[], label: string): Promise<SendResult<{ accepted: string[] }>> {
  return settle(sendOrQueue<{ accepted: string[] }>({
    method: 'POST',
    url: `/v1/incidents/${incidentId}/events`,
    headers: { ...headersFor(t), 'idempotency-key': `events-${events.map((e) => e.id).join('.')}`.slice(0, 250) },
    body: {
      events: events.map((e) => ({
        id: e.id,
        incidentId,
        kind: e.kind,
        stepId: e.stepId,
        occurredAt: e.occurredAt,
        elapsedSeconds: e.elapsedSeconds,
        note: e.note,
        recordedBy: t.userId,
        dose: e.dose ?? null,
        objectId: e.objectId ?? null,
        contactId: e.contactId ?? null,
      })),
    },
    label,
    link: `/emergencia?intercorrencia=${incidentId}`,
  }));
}

/** Done/undone state of each step from the timeline (the last completion or reopening wins). */
export function stepState(events: readonly LocalEvent[]): Map<string, { done: boolean; at: string }> {
  const out = new Map<string, { done: boolean; at: string }>();
  for (const e of events) {
    if (!e.stepId) continue;
    if (e.kind === 'step_completed') out.set(e.stepId, { done: true, at: e.occurredAt });
    if (e.kind === 'step_reopened') out.set(e.stepId, { done: false, at: e.occurredAt });
  }
  return out;
}

export function formatElapsed(seconds: number): string {
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${String(m).padStart(2, '0')}:${ss}`;
}

/** Failures that only mean "too early": the same request was in flight, or the incident not yet stored. */
const TOO_EARLY = new Set(['idempotency_in_progress', 'not_found']);

/**
 * Re-sends, in order, this incident's outbox entries that failed only because they arrived too early
 * (two replays — the page and the service worker's Background Sync — can overlap after reconnecting).
 * Each carries its Idempotency-Key, so a request the server already applied is answered from its record.
 */
export async function retryEarlyFailures(incidentId: string): Promise<number> {
  const db = await openOutbox();
  let fixed = 0;
  try {
    for (const e of await outboxAll(db)) {
      if (e.link !== `/emergencia?intercorrencia=${incidentId}` || e.state !== 'failed' || !TOO_EARLY.has(e.lastError ?? '')) continue;
      let res: Response;
      try {
        res = await fetch(e.url, { method: e.method, headers: e.headers, body: e.body, credentials: 'same-origin' });
      } catch {
        break;
      }
      if (res.ok) {
        await outboxDelete(db, e.id);
        fixed++;
        continue;
      }
      const code = ((await res.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code ?? `http_${res.status}`;
      e.attempts++;
      e.lastError = code;
      await outboxPut(db, e);
      if (TOO_EARLY.has(code)) break;
    }
  } finally {
    db.close();
  }
  return fixed;
}
