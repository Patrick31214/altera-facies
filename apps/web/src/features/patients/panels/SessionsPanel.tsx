'use client';

import { Button, EmptyState, Icon, Skeleton, Timeline } from '@af/ui';
import { Play } from '@af/ui/icons';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { useFmt } from '../../founder/shared';
import { sessionFailure } from '../../sessions/errors';
import { sessionHref } from '../../sessions/types';
import type { PanelProps } from '../PatientRecord';
import { recordStates, type SessionRecordState } from '../../sessions/logic';
import { sessionItems } from './sessionItems';

/**
 * Sessions tab: every session of the patient, newest first, each opening the session screen (checklist,
 * record, photos) over the record, with its clinical record's state; booked ones also open their appointment.
 */
export function SessionsPanel({ patient, sessions }: PanelProps) {
  const { t, can } = useApp();
  const { call } = useApi();
  const router = useRouter();
  const fmt = useFmt();
  const [records, setRecords] = useState<Map<string, SessionRecordState> | undefined>(undefined);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const readRecords = can('clinical.record.read');

  useEffect(() => {
    if (!readRecords) return;
    let live = true;
    call((api) => api.GET('/patients/{patientId}/records', { params: { path: { patientId: patient.id }, query: { limit: 200 } } })).then(
      (r) => live && setRecords(recordStates(r.items)),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [call, patient.id, readRecords]);

  if (sessions === null) return can('clinical.session.read') ? <Skeleton height={200} /> : <EmptyState size="compact" title={t('patients.sessions.noAccess')} />;

  const startNow = async () => {
    setStarting(true);
    setError(null);
    try {
      const s = await call((api) => api.POST('/sessions', { body: { patientId: patient.id, startsAt: new Date().toISOString() } }));
      router.push(sessionHref(s.id), { scroll: false });
    } catch (e) {
      setError(sessionFailure(t, e) ?? t('sessions.err.generic'));
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="patient-stack">
      {!patient.archived && (can('agenda.appointment.book') || can('clinical.session.manage')) && (
        <div className="patient-actions-row">
          {can('clinical.session.manage') && (
            <Button size="sm" leadingIcon={<Icon icon={Play} />} loading={starting} onClick={() => void startNow()}>
              {t('sessions.new')}
            </Button>
          )}
          {can('agenda.appointment.book') && (
            <Button size="sm" variant="ghost" href={`/agenda/nova?paciente=${patient.id}`}>
              {t('patients.action.book')}
            </Button>
          )}
        </div>
      )}
      {error && (
        <p className="af-error-text" role="alert">
          {error}
        </p>
      )}
      {sessions.length === 0 ? (
        <EmptyState size="compact" title={t('patients.sessions.empty')} />
      ) : (
        <Timeline
          aria-label={t('patients.tab.sessoes')}
          items={sessionItems(t, fmt, sessions, records).map((item, i) => {
            const s = sessions[i]!;
            return {
              ...item,
              children: (
                <div className="patient-actions-row">
                  <Button size="sm" variant="ghost" href={sessionHref(s.id)}>
                    {t('sessions.open')}
                  </Button>
                  {s.appointmentId && can('agenda.appointment.read') && (
                    <Button size="sm" variant="quiet" href={`/agenda/consultas/${s.appointmentId}`}>
                      {t('patients.sessions.openAppointment')}
                    </Button>
                  )}
                </div>
              ),
            };
          })}
        />
      )}
    </div>
  );
}
