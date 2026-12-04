'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef } from 'react';
import { useApi } from '@/lib/api/client';
import { useChannel } from '@/lib/realtime';

/** Keeps the Daily Briefing live: agenda changes (unit channel or the person's own) refresh it. */
export function BriefingLive({ orgId, clinicId, userId, wide }: { orgId: string; clinicId: string; userId: string; wide: boolean }) {
  const router = useRouter();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refresh = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => router.refresh(), 400);
  }, [router]);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  useChannel(wide ? `clinic:${orgId}:${clinicId}:agenda` : null, refresh);
  useChannel(`user:${userId}`, (e) => {
    if (e.type === 'appointment.changed') refresh();
  });
  return null;
}

/**
 * Reads today's agenda once from the browser, so the service worker keeps its offline copy
 * (the agenda then opens without a connection, law 20).
 */
export function TodayAgendaWarmup({ clinicId, date }: { clinicId: string; date: string }) {
  const { api } = useApi();
  useEffect(() => {
    void api.GET('/agenda/clinics/{clinicId}/appointments', { params: { path: { clinicId }, query: { from: date, to: date, limit: 200 } } }).catch(() => undefined);
  }, [api, clinicId, date]);
  return null;
}
