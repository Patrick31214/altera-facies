import { Pill, type PillTone, type TimelineItem } from '@af/ui';
import type { TFunction } from '@/i18n';
import type { PatientSession } from '../types';

const TONE: Record<PatientSession['status'], PillTone> = {
  scheduled: 'line',
  in_progress: 'ink',
  completed: 'ok',
  cancelled: 'neutral',
  no_show: 'warn',
};

/** Sessions as timeline items: done, the one in progress, the next ones; cancelled are muted. */
export function sessionItems(t: TFunction, fmt: { date: (iso: string) => string; time: (iso: string) => string }, sessions: readonly PatientSession[]): TimelineItem[] {
  return sessions.map((s) => ({
    id: s.id,
    time: fmt.date(s.startsAt),
    title: s.procedureSummary ?? t('patients.session.untitled', { n: s.number }),
    subtitle: [t('patients.session.number', { n: s.number }), fmt.time(s.startsAt), s.professionalName].filter(Boolean).join(' · '),
    status: (
      <Pill size="sm" tone={TONE[s.status]}>
        {t(`patients.session.status.${s.status}`)}
      </Pill>
    ),
    state: s.status === 'completed' ? 'done' : s.status === 'in_progress' ? 'current' : s.status === 'no_show' ? 'alert' : 'upcoming',
  }));
}
