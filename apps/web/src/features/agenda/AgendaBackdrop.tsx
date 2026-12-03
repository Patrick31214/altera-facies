import { AgendaBoardDeferred } from './AgendaBoardDeferred';
import { renderAgendaPage, type SearchParams } from './AgendaPageBase';

/**
 * The agenda page under an overlay opened by direct load (link, reload, notification): the same
 * server-rendered page, with the board's code hydrating after the overlay's.
 */
export function AgendaBackdrop({ searchParams }: { searchParams?: SearchParams }) {
  return renderAgendaPage(AgendaBoardDeferred, searchParams);
}
