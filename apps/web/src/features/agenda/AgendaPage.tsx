import { AgendaBoard } from './AgendaBoard';
import { renderAgendaPage, type SearchParams } from './AgendaPageBase';

/** The agenda page (day, week, month). */
export function AgendaPage({ searchParams }: { searchParams?: SearchParams }) {
  return renderAgendaPage(AgendaBoard, searchParams);
}
