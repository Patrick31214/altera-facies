'use client';

import { ApiError, idempotencyKey, type ApiErrorBody } from '@af/sdk';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { useChannel } from '@/lib/realtime';
import { today } from './time';
export { rangeOf } from './range';
import type { Appointment, AgendaScope } from './types';

/**
 * The agenda's read model in the browser. Reads go to `/v1/agenda/…`, which the service worker
 * keeps (network first, last copy offline): today's agenda stays available without a connection,
 * and the page says so ("offline · agenda salva às 08:42"). Realtime events re-read the range.
 */
export interface RangeState {
  readonly items: readonly Appointment[];
  readonly loading: boolean;
  /** When the copy shown was saved (offline), or null when live. */
  readonly offlineSince: string | null;
  /** Offline and nothing saved for this range. */
  readonly unavailable: boolean;
  readonly error: unknown;
}

export function useAgendaRange(
  scope: AgendaScope,
  q: { from: string; to: string; professionalId?: string | null; includeCancelled?: boolean },
  initial: readonly Appointment[] | null,
) {
  const { api } = useApi();
  const [state, setState] = useState<RangeState>({ items: initial ?? [], loading: !initial, offlineSince: null, unavailable: false, error: null });
  const seq = useRef(0);
  const load = useCallback(async () => {
    const mine = ++seq.current;
    setState((s) => ({ ...s, loading: true }));
    const items: Appointment[] = [];
    let cursor: string | undefined;
    let offlineSince: string | null = null;
    try {
      for (let page = 0; page < 10; page++) {
        const res = await api.GET('/agenda/clinics/{clinicId}/appointments', {
          params: { path: { clinicId: scope.clinicId }, query: { from: q.from, to: q.to, limit: 200, ...(q.professionalId ? { professionalId: q.professionalId } : {}), ...(q.includeCancelled ? { includeCancelled: true } : {}), ...(cursor ? { cursor } : {}) } },
        });
        if (res.response.headers.get('x-af-offline') === '1') offlineSince = res.response.headers.get('date');
        if (!res.data) {
          const body = res.error as ApiErrorBody | undefined;
          if (res.response.status === 503 && (body?.error.details as { offline?: boolean } | undefined)?.offline) {
            if (mine === seq.current) setState({ items: [], loading: false, offlineSince: new Date().toUTCString(), unavailable: true, error: null });
            return;
          }
          throw new ApiError(res.response.status, body ?? null);
        }
        items.push(...res.data.items);
        if (!res.data.nextCursor) break;
        cursor = res.data.nextCursor;
      }
      if (mine === seq.current) setState({ items, loading: false, offlineSince, unavailable: false, error: null });
    } catch (error) {
      if (mine === seq.current) setState((s) => ({ ...s, loading: false, error }));
    }
  }, [api, scope.clinicId, q.from, q.to, q.professionalId, q.includeCancelled]);

  useEffect(() => {
    void load();
  }, [load]);

  // Keep today's agenda in the offline copy, whatever range is on screen.
  useEffect(() => {
    const day = today(scope.timeZone);
    if (q.from <= day && day <= q.to && !q.professionalId && !q.includeCancelled) return;
    void api.GET('/agenda/clinics/{clinicId}/appointments', { params: { path: { clinicId: scope.clinicId }, query: { from: day, to: day, limit: 200 } } }).catch(() => undefined);
  }, [api, scope.clinicId, scope.timeZone, q.from, q.to, q.professionalId, q.includeCancelled]);

  // Live: the unit's agenda channel (unit-wide readers) and the person's own channel.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onEvent = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void load(), 250);
  }, [load]);
  useChannel(scope.caps.wide ? `clinic:${scope.orgId}:${scope.clinicId}:agenda` : null, onEvent);
  useChannel(`user:${scope.userId}`, (e) => {
    if (e.type === 'appointment.changed') onEvent();
  });
  useEffect(() => {
    const back = () => void load();
    window.addEventListener('online', back);
    return () => window.removeEventListener('online', back);
  }, [load]);

  return { ...state, reload: load };
}

function readCookie(name: string): string | null {
  for (const part of document.cookie.split('; ')) {
    const i = part.indexOf('=');
    if (part.slice(0, i) === name) return decodeURIComponent(part.slice(i + 1));
  }
  return null;
}

export type MutationResult<T> = { status: 'sent'; data: T } | { status: 'queued' };

/**
 * A mutation that survives a lost connection: sent now, or kept in the outbox (same
 * Idempotency-Key) and replayed when back online. Offline edits carry the version the person saw,
 * so a newer change made meanwhile is reported as a conflict instead of being overwritten.
 */
export function useAgendaMutation() {
  const { selection, locale } = useApp();
  return useCallback(
    async <T,>(method: 'POST' | 'PUT', path: string, body: unknown, label: string, link: string): Promise<MutationResult<T>> => {
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        'accept-language': locale,
        'idempotency-key': idempotencyKey(),
        ...(selection.orgId ? { 'x-org-id': selection.orgId } : {}),
        ...(selection.clinicId ? { 'x-clinic-id': selection.clinicId } : {}),
      };
      const csrf = readCookie('__Host-af_csrf') ?? readCookie('af_csrf');
      if (csrf) headers['x-csrf-token'] = csrf;
      try {
        // The outbox (IndexedDB) loads with the first change, not with the agenda.
        const { sendOrQueue } = await import('@af/pwa/outbox');
        const r = await sendOrQueue<T>({ method, url: `/v1${path}`, headers, body, label, link });
        return r.status === 'sent' ? { status: 'sent', data: r.response } : { status: 'queued' };
      } catch (error) {
        const res = (error as { response?: Response }).response;
        if (!res) throw error;
        let parsed: ApiErrorBody | null = null;
        try {
          parsed = (await res.json()) as ApiErrorBody;
        } catch {
          parsed = null;
        }
        throw new ApiError(res.status, parsed);
      }
    },
    [selection.orgId, selection.clinicId, locale],
  );
}
