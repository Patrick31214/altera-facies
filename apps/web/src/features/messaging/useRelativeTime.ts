'use client';

import { useMemo } from 'react';
import { useApp } from '@/lib/app-context';

/** "09:12" today, "ontem", or a short date — in the person's time zone and language. */
export function useRelativeTime(): (iso: string) => string {
  const { locale, session, t } = useApp();
  const tz = session?.user.timeZone ?? 'America/Sao_Paulo';
  return useMemo(() => {
    const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', timeZone: tz });
    const date = new Intl.DateTimeFormat(locale, { day: '2-digit', month: 'short', timeZone: tz });
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: tz });
    return (iso: string) => {
      const d = new Date(iso);
      const today = day.format(new Date());
      const yesterday = day.format(new Date(Date.now() - 86_400_000));
      const k = day.format(d);
      if (k === today) return time.format(d);
      if (k === yesterday) return t('messaging.time.yesterday');
      return date.format(d);
    };
  }, [locale, tz, t]);
}

/** "há 6 h", "há 12 min" — how long something has been waiting. */
export function useWaited(): (iso: string) => string {
  const { t } = useApp();
  return (iso: string) => {
    const min = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
    return min < 60
      ? t('messaging.time.minutes', { n: min })
      : t('messaging.time.hours', { n: Math.round(min / 60) });
  };
}
