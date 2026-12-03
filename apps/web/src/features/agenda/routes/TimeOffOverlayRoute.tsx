import { AgendaOverlayDenied } from '../AgendaOverlayDenied';
import { firstParam } from '../params';
import { agendaContext } from '../server';
import { isDate } from '../time';
import { TimeOffOverlay } from '../TimeOffOverlay';
import { type Mode, type SearchParams, PARENT } from './shared';

export async function TimeOffOverlayRoute({ mode, searchParams = {} }: { mode: Mode; searchParams?: SearchParams }) {
  const gate = await agendaContext();
  if (gate.kind !== 'ok' || !gate.scope.caps.availability) return <AgendaOverlayDenied mode={mode} parentHref={PARENT} reason="denied" />;
  const dia = firstParam(searchParams.dia);
  return <TimeOffOverlay mode={mode} scope={gate.scope} resources={gate.resources} date={isDate(dia) ? dia : null} />;
}
