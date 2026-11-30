import { isDate, today } from './time';
import type { AgendaFilter, AgendaView } from './types';

type SearchParams = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;

/** View, date, professional and filter of the agenda, from the URL (they survive overlays and reloads). */
export function parseAgendaParams(sp: SearchParams, timeZone: string): { view: AgendaView; date: string; professionalId: string | null; filter: AgendaFilter } {
  const dia = first(sp.dia);
  const vista = first(sp.vista);
  const filtro = first(sp.filtro);
  const pro = first(sp.profissional);
  return {
    view: vista === 'semana' || vista === 'mes' ? vista : 'dia',
    date: isDate(dia) ? dia : today(timeZone),
    professionalId: pro && /^[0-9a-f-]{36}$/i.test(pro) ? pro : null,
    filter: filtro === 'nao-confirmadas' || filtro === 'primeira-consulta' ? filtro : null,
  };
}

export const firstParam = first;
