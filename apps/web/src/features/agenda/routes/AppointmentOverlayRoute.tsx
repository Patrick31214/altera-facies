import { load, serverApi } from '@/lib/api/server';
import { AgendaOverlayDenied } from '../AgendaOverlayDenied';
import { AppointmentOverlay } from '../AppointmentOverlay';
import { firstParam } from '../params';
import { isUuid, agendaContext } from '../server';
import { type Mode, type SearchParams, PARENT } from './shared';

export async function AppointmentOverlayRoute({ mode, appointmentId, searchParams = {} }: { mode: Mode; appointmentId: string; searchParams?: SearchParams }) {
  const gate = await agendaContext();
  if (gate.kind !== 'ok') return <AgendaOverlayDenied mode={mode} parentHref={PARENT} reason="denied" />;
  if (!isUuid(appointmentId)) return <AgendaOverlayDenied mode={mode} parentHref={PARENT} reason="not_found" />;
  const api = await serverApi();
  const detail = await load(api.GET('/agenda/appointments/{appointmentId}', { params: { path: { appointmentId } } }));
  if (!detail) return <AgendaOverlayDenied mode={mode} parentHref={PARENT} reason="not_found" />;
  const section = firstParam(searchParams.secao);
  return <AppointmentOverlay key={detail.id} mode={mode} scope={gate.scope} resources={gate.resources} detail={detail} section={section} />;
}
