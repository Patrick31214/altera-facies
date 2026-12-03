'use client';

import { ApiError } from '@af/sdk';
import type { PillTone } from '@af/ui';
import Link from 'next/link';
import { useMemo } from 'react';
import type { MessageKey, TFunction } from '@/i18n';
import { useApp } from '@/lib/app-context';
import { pillFor } from './status';
import { local } from './time';
import type { Appointment, Conflict } from './types';
import './agenda.css';

/** The one status pill of an appointment, in the order a front desk cares about. */
export function statusPill(a: Pick<Appointment, 'status' | 'late' | 'checkedInAt' | 'confirmation'>): { tone: PillTone; key: MessageKey } {
  return pillFor({ status: a.status, late: a.late, checkedIn: !!a.checkedInAt, confirmation: a.confirmation.status });
}

export function useAgendaFormat(timeZone: string) {
  const { locale } = useApp();
  return useMemo(() => {
    const day = new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
    const dayShort = new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', timeZone: 'UTC' });
    const month = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const dateTime = new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone });
    const asDay = (d: string) => new Date(`${d}T12:00:00Z`);
    return {
      time: (iso: string) => local(iso, timeZone).time,
      day: (d: string) => day.format(asDay(d)),
      dayShort: (d: string) => dayShort.format(asDay(d)),
      month: (d: string) => month.format(asDay(d)),
      dateTime: (iso: string) => dateTime.format(new Date(iso)),
    };
  }, [locale, timeZone]);
}

const CONFLICT_KEYS: Record<Conflict['kind'], MessageKey> = {
  professional: 'agenda.conflict.professional',
  room: 'agenda.conflict.room',
  patient: 'agenda.conflict.patient',
  unavailable: 'agenda.conflict.unavailable',
  outside_hours: 'agenda.conflict.outsideHours',
};

export function conflictsOf(error: unknown): Conflict[] | null {
  if (!(error instanceof ApiError) || error.code !== 'schedule_conflict') return null;
  const d = error.details as { conflicts?: Conflict[]; occurrences?: { conflicts: Conflict[] }[] };
  return d.conflicts ?? d.occurrences?.flatMap((o) => o.conflicts) ?? [];
}

/** Every conflict the server found, each pointing to the appointment in the way (law 13). */
export function ConflictList({ conflicts, timeZone }: { conflicts: readonly Conflict[]; timeZone: string }) {
  const { t } = useApp();
  const f = useAgendaFormat(timeZone);
  return (
    <div className="agenda-conflicts" role="alert">
      <p className="agenda-conflicts__title">{t('agenda.conflict.title')}</p>
      <ul>
        {conflicts.map((c, i) => (
          <li key={`${c.kind}-${c.appointmentId ?? i}`}>
            <span>{t(CONFLICT_KEYS[c.kind], { time: `${f.time(c.startsAt)}–${f.time(c.endsAt)}` })}</span>
            {c.appointmentId && (
              <Link href={`/agenda/consultas/${c.appointmentId}`} scroll={false} className="agenda-conflicts__link">
                {t('agenda.conflict.open')}
              </Link>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

const FIELD_KEYS: Record<string, MessageKey> = {
  'validation.agenda_professional': 'agenda.field.professionalInvalid',
  'validation.agenda_room': 'agenda.field.roomInvalid',
  'validation.agenda_procedure': 'agenda.field.procedureInvalid',
  'validation.agenda_past': 'agenda.field.past',
  'validation.agenda_range': 'agenda.field.range',
  'validation.agenda_date': 'agenda.field.dateInvalid',
  'validation.agenda_series_empty': 'agenda.field.seriesEmpty',
  'validation.agenda_series_end': 'agenda.field.seriesEnd',
  'validation.agenda_hours_overlap': 'agenda.field.hoursOverlap',
  'validation.agenda_member': 'agenda.field.member',
  'validation.agenda_not_started': 'agenda.field.notStarted',
  'validation.required': 'agenda.field.required',
};

/** Field errors of a validation_failed answer, in the person's language. */
export function agendaFieldErrors(error: unknown, t: TFunction): Record<string, string> {
  if (!(error instanceof ApiError) || error.code !== 'validation_failed') return {};
  const out: Record<string, string> = {};
  for (const [field, key] of Object.entries(error.fields)) out[field] = FIELD_KEYS[key] ? t(FIELD_KEYS[key]) : t('agenda.field.invalid');
  return out;
}
