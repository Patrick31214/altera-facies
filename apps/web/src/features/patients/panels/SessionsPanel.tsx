'use client';

import { Button, EmptyState, Skeleton, Timeline } from '@af/ui';
import { useApp } from '@/lib/app-context';
import { useFmt } from '../../founder/shared';
import type { PanelProps } from '../PatientRecord';
import { sessionItems } from './sessionItems';

/** Sessions tab: every session of the patient, newest first; booked ones open their appointment. */
export function SessionsPanel({ patient, sessions }: PanelProps) {
  const { t, can } = useApp();
  const fmt = useFmt();
  if (sessions === null) return can('clinical.session.read') ? <Skeleton height={200} /> : <EmptyState size="compact" title={t('patients.sessions.noAccess')} />;
  return (
    <div className="patient-stack">
      {can('agenda.appointment.book') && !patient.archived && (
        <div className="patient-actions-row">
          <Button size="sm" href={`/agenda/nova?paciente=${patient.id}`}>
            {t('patients.action.book')}
          </Button>
        </div>
      )}
      {sessions.length === 0 ? (
        <EmptyState size="compact" title={t('patients.sessions.empty')} />
      ) : (
        <Timeline
          aria-label={t('patients.tab.sessoes')}
          items={sessionItems(t, fmt, sessions).map((item, i) => {
            const s = sessions[i]!;
            return s.appointmentId
              ? {
                  ...item,
                  children: (
                    <Button size="sm" variant="ghost" href={`/agenda/consultas/${s.appointmentId}`}>
                      {t('patients.sessions.openAppointment')}
                    </Button>
                  ),
                }
              : item;
          })}
        />
      )}
    </div>
  );
}
