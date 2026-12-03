'use client';

import { useEffect, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { PatientRecordBackdrop } from '../patients/PatientRecordBackdrop';
import { SessionSheet } from './SessionSheet';

/**
 * A session opened directly (deep link, notification, reload): the patient's record on the Sessions tab
 * underneath and the session over it; closing returns to that tab.
 */
export function SessionPage({ sessionId }: { sessionId: string }) {
  const { call } = useApi();
  const [patientId, setPatientId] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    call((api) => api.GET('/sessions/{sessionId}', { params: { path: { sessionId } } })).then(
      (s) => live && setPatientId(s.patient.id),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [call, sessionId]);
  return (
    <>
      {patientId && <PatientRecordBackdrop patientId={patientId} />}
      <SessionSheet mode="page" sessionId={sessionId} parentHref={patientId ? `/pacientes/${patientId}?aba=sessoes` : '/agenda'} />
    </>
  );
}
