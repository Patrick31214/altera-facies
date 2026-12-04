import { load, serverApi } from '@/lib/api/server';
import { AgendaOverlayDenied } from '../AgendaOverlayDenied';
import { firstParam } from '../params';
import { isUuid, agendaContext } from '../server';
import { WaitlistOverlay } from '../WaitlistOverlay';
import { type Mode, type SearchParams, PARENT } from './shared';

export async function WaitlistOverlayRoute({ mode, searchParams = {} }: { mode: Mode; searchParams?: SearchParams }) {
  const gate = await agendaContext();
  if (gate.kind !== 'ok' || !gate.scope.caps.waitlistRead) return <AgendaOverlayDenied mode={mode} parentHref={PARENT} reason="denied" />;
  const api = await serverApi();
  const clinicId = gate.scope.clinicId;
  const vaga = firstParam(searchParams.vaga);
  const [page, matches] = await Promise.all([
    load(api.GET('/agenda/clinics/{clinicId}/waitlist', { params: { path: { clinicId }, query: { status: 'waiting' } } })),
    isUuid(vaga) ? load(api.GET('/agenda/clinics/{clinicId}/waitlist/matches', { params: { path: { clinicId }, query: { appointmentId: vaga } } })) : null,
  ]);
  return <WaitlistOverlay mode={mode} scope={gate.scope} resources={gate.resources} initial={page ?? { items: [], nextCursor: null }} matches={matches} />;
}
