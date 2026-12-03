import { load, serverApi } from '@/lib/api/server';
import { AgendaOverlayDenied } from '../AgendaOverlayDenied';
import { firstParam } from '../params';
import { agendaContext } from '../server';
import { SettingsOverlay } from '../SettingsOverlay';
import { type Mode, type SearchParams, PARENT } from './shared';

export async function SettingsOverlayRoute({ mode, searchParams = {} }: { mode: Mode; searchParams?: SearchParams }) {
  const gate = await agendaContext();
  if (gate.kind !== 'ok' || (!gate.scope.caps.resources && !gate.scope.caps.reminders)) return <AgendaOverlayDenied mode={mode} parentHref={PARENT} reason="denied" />;
  const api = await serverApi();
  const clinicId = gate.scope.clinicId;
  const [all, staff, rules] = await Promise.all([
    load(api.GET('/agenda/clinics/{clinicId}/resources', { params: { path: { clinicId }, query: { includeArchived: true } } })),
    gate.scope.caps.resources ? load(api.GET('/agenda/clinics/{clinicId}/staff', { params: { path: { clinicId } } })) : null,
    load(api.GET('/agenda/clinics/{clinicId}/reminder-rules', { params: { path: { clinicId } } })),
  ]);
  return <SettingsOverlay mode={mode} scope={gate.scope} resources={all ?? gate.resources} staff={staff?.items ?? []} rules={rules?.items ?? []} section={firstParam(searchParams.secao)} />;
}
