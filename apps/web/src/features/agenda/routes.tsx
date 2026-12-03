import { load, serverApi } from '@/lib/api/server';
import { AgendaOverlayDenied } from './AgendaOverlayDenied';
import { AppointmentOverlay } from './AppointmentOverlay';
import { BookingOverlay } from './BookingOverlay';
import { firstParam } from './params';
import { isUuid, agendaContext } from './server';
import { SettingsOverlay } from './SettingsOverlay';
import { isDate } from './time';
import { TimeOffOverlay } from './TimeOffOverlay';
import { WaitlistEntryOverlay } from './WaitlistEntryOverlay';
import { WaitlistOverlay } from './WaitlistOverlay';

/**
 * Server entry points of the agenda overlays, shared by the intercepted routes (opened from the
 * agenda or the Daily Briefing, the page stays underneath) and the full-page routes (direct link,
 * reload, a notification). Each loads exactly what it shows.
 */
type Mode = 'intercepted' | 'page';
type SearchParams = Record<string, string | string[] | undefined>;
const PARENT = '/agenda';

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

export async function BookingOverlayRoute({ mode, searchParams = {} }: { mode: Mode; searchParams?: SearchParams }) {
  const gate = await agendaContext();
  if (gate.kind !== 'ok' || !gate.scope.caps.book) return <AgendaOverlayDenied mode={mode} parentHref={PARENT} reason="denied" />;
  const api = await serverApi();
  const procedures = (await load(api.GET('/procedures', { params: { query: {} } })))?.items ?? [];
  const inicio = firstParam(searchParams.inicio);
  const dia = firstParam(searchParams.dia);
  const pro = firstParam(searchParams.profissional);
  const patient = firstParam(searchParams.paciente);
  return (
    <BookingOverlay
      mode={mode}
      scope={gate.scope}
      resources={gate.resources}
      procedures={procedures}
      defaults={{
        startsAt: inicio && !Number.isNaN(Date.parse(inicio)) ? new Date(inicio).toISOString() : null,
        date: isDate(dia) ? dia : null,
        professionalId: isUuid(pro) ? pro : null,
        patientId: isUuid(patient) ? patient : null,
      }}
    />
  );
}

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

export async function WaitlistEntryOverlayRoute({ mode }: { mode: Mode }) {
  const gate = await agendaContext();
  if (gate.kind !== 'ok' || !gate.scope.caps.waitlistManage) return <AgendaOverlayDenied mode={mode} parentHref={`${PARENT}/lista-de-espera`} reason="denied" />;
  const api = await serverApi();
  const procedures = (await load(api.GET('/procedures', { params: { query: {} } })))?.items ?? [];
  return <WaitlistEntryOverlay mode={mode} scope={gate.scope} resources={gate.resources} procedures={procedures} />;
}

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

export async function TimeOffOverlayRoute({ mode, searchParams = {} }: { mode: Mode; searchParams?: SearchParams }) {
  const gate = await agendaContext();
  if (gate.kind !== 'ok' || !gate.scope.caps.availability) return <AgendaOverlayDenied mode={mode} parentHref={PARENT} reason="denied" />;
  const dia = firstParam(searchParams.dia);
  return <TimeOffOverlay mode={mode} scope={gate.scope} resources={gate.resources} date={isDate(dia) ? dia : null} />;
}
