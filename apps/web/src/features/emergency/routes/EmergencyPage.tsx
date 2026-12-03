import { Emph, TopBar } from '@af/ui';
import { Suspense } from 'react';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import { load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import { EmergencyAssist, type EmergencyContext } from '../EmergencyAssist';
import { type SearchParams, first, UUID, caps } from './shared';

/** Emergency Assist (screen 9). Opened from a session (`?sessao=`), it carries the patient and context. */
export async function EmergencyPage({ searchParams, incidentId }: { searchParams: SearchParams; incidentId?: string }) {
  const [t, c] = await Promise.all([getT(), caps()]);
  const sessionId = first(searchParams.sessao);
  let start: EmergencyContext = { sessionId: null, patientId: null, patientName: null, context: null };
  if (UUID.test(sessionId)) {
    const api = await serverApi();
    const s = await load(api.GET('/sessions/{sessionId}', { params: { path: { sessionId } } }));
    if (s) start = { sessionId: s.id, patientId: s.patient.id, patientName: s.patient.displayName, context: s.procedureSummary ?? null };
  }
  const canManage = c.protocolRead || c.contactManage || c.settingsManage || c.incidentRead;
  return (
    <div className="page">
      {!incidentId && (
        <TopBar
          title={
            <>
              {t('emergency.titleLead')} <Emph>{t('emergency.titleEmph')}</Emph>
            </>
          }
          subtitle={t('emergency.subtitle')}
          actions={<ClinicTopActions />}
        />
      )}
      {c.use ? (
        <Suspense>
          <EmergencyAssist start={start} canManage={canManage} {...(incidentId && UUID.test(incidentId) ? { incidentId } : {})} />
        </Suspense>
      ) : (
        <p>{t('emergency.denied')}</p>
      )}
    </div>
  );
}
