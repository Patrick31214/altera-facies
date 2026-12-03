'use client';

import { useEffect, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { addDays, today as todayIn, weekStart } from './time';
import type { AgendaScope, Month } from './types';
/** The month view: each day's totals, a press opens that day. */
export function MonthGrid({ scope, date, professionalId, onPick }: { scope: AgendaScope; date: string; professionalId: string | null; onPick: (d: string) => void }) {
  const { t, locale } = useApp();
  const { api } = useApi();
  const month = date.slice(0, 7);
  const key = `${month}:${professionalId ?? ''}`;
  const [result, setResult] = useState<{ key: string; data: Month | null; failed: boolean } | null>(null);
  useEffect(() => {
    let live = true;
    void api
      .GET('/agenda/clinics/{clinicId}/month', { params: { path: { clinicId: scope.clinicId }, query: { month, ...(professionalId ? { professionalId } : {}) } } })
      .then((r) => {
        if (live) setResult({ key, data: r.data ?? null, failed: !r.data });
      })
      .catch(() => {
        if (live) setResult({ key, data: null, failed: true });
      });
    return () => {
      live = false;
    };
  }, [api, scope.clinicId, month, professionalId, key]);
  const data = result?.key === key ? result.data : null;
  const failed = result?.key === key && result.failed;
  const first = `${month}-01`;
  const start = weekStart(first);
  const cells = Array.from({ length: 42 }, (_, i) => addDays(start, i));
  const weekdays = Array.from({ length: 7 }, (_, i) => new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }).format(new Date(`${addDays(start, i)}T12:00:00Z`)));
  const today = todayIn(scope.timeZone);
  if (failed) return <p className="af-error-text">{t('common.errorGeneric')}</p>;
  return (
    <div className="agenda-month" role="grid" aria-label={t('agenda.view.month')}>
      {weekdays.map((w) => (
        <span key={w} className="agenda-month__wd" role="columnheader">
          {w}
        </span>
      ))}
      {cells.map((d) => {
        const day = data?.days.find((x) => x.date === d);
        const inMonth = d.startsWith(month);
        return (
          <button key={d} type="button" role="gridcell" className="agenda-month__cell" data-out={!inMonth || undefined} data-today={d === today || undefined} onClick={() => onPick(d)} aria-label={`${d}: ${t('agenda.count', { count: day?.total ?? 0 })}`}>
            <span className="agenda-month__num">{Number(d.slice(8))}</span>
            {day && day.total > 0 && <span className="agenda-month__total">{t('agenda.count', { count: day.total })}</span>}
            {day && day.confirmed > 0 && <span className="agenda-month__sub">{t('agenda.month.confirmed', { count: day.confirmed })}</span>}
            {day && day.cancelled > 0 && <span className="agenda-month__sub agenda-month__sub--muted">{t('agenda.month.cancelled', { count: day.cancelled })}</span>}
          </button>
        );
      })}
    </div>
  );
}
