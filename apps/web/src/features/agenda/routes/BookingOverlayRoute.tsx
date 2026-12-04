import { load, serverApi } from '@/lib/api/server';
import { AgendaOverlayDenied } from '../AgendaOverlayDenied';
import { BookingOverlay } from '../BookingOverlay';
import { firstParam } from '../params';
import { isUuid, agendaContext } from '../server';
import { isDate } from '../time';
import { type Mode, type SearchParams, PARENT } from './shared';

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
