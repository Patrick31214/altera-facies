import { Emph, TopBar } from '@af/ui';
import { Suspense } from 'react';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import { load, requireSession, serverApi, tenantSelection } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import { canHere } from '@/lib/permissions';
import { VoiceClinic, type VoiceSubject } from '../VoiceClinic';
import { type SearchParams, first, UUID } from './shared';

/** Opened from a session (`?sessao=`) the dictation is for that session and its patient. */
export async function VoicePage({ searchParams }: { searchParams: SearchParams }) {
  const [session, sel, t] = await Promise.all([requireSession(), tenantSelection(), getT()]);
  const allowed = canHere(session, 'voice.dictation.use', sel) || session.grants.some((g) => g.key === 'voice.dictation.use' && g.scopeType === 'own' && g.organizationId === sel.orgId);
  const sessionId = first(searchParams.sessao);
  let subject: VoiceSubject = { sessionId: null, patientId: null, label: null };
  if (UUID.test(sessionId)) {
    const api = await serverApi();
    const s = await load(api.GET('/sessions/{sessionId}', { params: { path: { sessionId } } }));
    if (s) subject = { sessionId: s.id, patientId: s.patient.id, label: t('voice.sessionLabel', { name: s.patient.displayName, n: s.number }) };
  }
  return (
    <div className="page">
      <TopBar
        title={
          <>
            {t('voice.titleLead')} <Emph>{t('voice.titleEmph')}</Emph>
          </>
        }
        subtitle={t('voice.subtitle')}
        actions={<ClinicTopActions />}
      />
      {allowed && sel.clinicId ? (
        <Suspense>
          <VoiceClinic subject={subject} />
        </Suspense>
      ) : (
        <p>{sel.clinicId ? t('voice.denied') : t('voice.chooseUnit')}</p>
      )}
    </div>
  );
}
