import { load, serverApi } from '@/lib/api/server';
import { AgendaOverlayDenied } from '../AgendaOverlayDenied';
import { agendaContext } from '../server';
import { WaitlistEntryOverlay } from '../WaitlistEntryOverlay';
import { type Mode, PARENT } from './shared';

export async function WaitlistEntryOverlayRoute({ mode }: { mode: Mode }) {
  const gate = await agendaContext();
  if (gate.kind !== 'ok' || !gate.scope.caps.waitlistManage) return <AgendaOverlayDenied mode={mode} parentHref={`${PARENT}/lista-de-espera`} reason="denied" />;
  const api = await serverApi();
  const procedures = (await load(api.GET('/procedures', { params: { query: {} } })))?.items ?? [];
  return <WaitlistEntryOverlay mode={mode} scope={gate.scope} resources={gate.resources} procedures={procedures} />;
}
