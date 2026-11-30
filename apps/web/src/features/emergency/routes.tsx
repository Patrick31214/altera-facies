import { Emph, TopBar } from '@af/ui';
import { Suspense } from 'react';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import { load, requireSession, serverApi, tenantSelection } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import { canHere } from '@/lib/permissions';
import { ContactSheet, type ContactPrefill } from './ContactSheet';
import { EmergencyAssist, type EmergencyContext } from './EmergencyAssist';
import { EmergencyManage } from './EmergencyManage';
import { MANAGE_TABS, type ManageTab } from './tabs';
import { ProtocolSheet } from './ProtocolSheet';

/**
 * Server entry points of Emergency Assist: the screen itself (works offline once opened), the
 * management page and its overlays (protocols, contacts), shared by the full-page and intercepted routes.
 */
type SearchParams = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function caps() {
  const [session, sel] = await Promise.all([requireSession(), tenantSelection()]);
  const can = (k: string) => canHere(session, k, sel);
  return {
    use: can('emergency.assist.use'),
    protocolRead: can('emergency.protocol.read'),
    protocolManage: can('emergency.protocol.manage'),
    protocolApprove: can('emergency.protocol.approve'),
    contactManage: can('emergency.contact.manage'),
    settingsManage: can('emergency.settings.manage'),
    incidentRead: can('emergency.incident.read'),
  };
}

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

export async function ManagePage({ searchParams }: { searchParams: SearchParams }) {
  const [t, c] = await Promise.all([getT(), caps()]);
  const tab = first(searchParams.tab);
  return (
    <div className="page">
      <TopBar
        title={
          <>
            {t('emergency.manage.titleLead')} <Emph>{t('emergency.manage.titleEmph')}</Emph>
          </>
        }
        subtitle={t('emergency.manage.subtitle')}
        actions={<ClinicTopActions />}
      />
      <Suspense>
        <EmergencyManage tab={(MANAGE_TABS as readonly string[]).includes(tab) ? (tab as ManageTab) : 'protocolos'} caps={c} />
      </Suspense>
    </div>
  );
}

export async function ProtocolRoute({ mode, protocolId, searchParams }: { mode: 'intercepted' | 'page'; protocolId: string | null; searchParams: SearchParams }) {
  const c = await caps();
  if (!c.protocolRead || (protocolId === null && !c.protocolManage)) return null;
  if (protocolId !== null && !UUID.test(protocolId)) return null;
  const version = first(searchParams.versao);
  return <ProtocolSheet mode={mode} protocolId={protocolId} versionId={UUID.test(version) ? version : null} caps={{ manage: c.protocolManage, approve: c.protocolApprove }} />;
}

export async function ContactRoute({ mode, contactId, searchParams }: { mode: 'intercepted' | 'page'; contactId: string | null; searchParams: SearchParams }) {
  const c = await caps();
  if (!c.contactManage) return null;
  if (contactId !== null && !UUID.test(contactId)) return null;
  const prefill: ContactPrefill = { name: first(searchParams.nome), phone: first(searchParams.telefone), role: first(searchParams.funcao), kind: first(searchParams.tipo) };
  return <ContactSheet mode={mode} contactId={contactId} prefill={prefill} />;
}
