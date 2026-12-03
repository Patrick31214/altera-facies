import { CHANNELS, DESK_VIEWS, type Channel, type DeskView } from '../types';

/** The desk's URL state (view, channel, search, open ticket): shared by the server screen and the client view. */
export type SearchParams = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';

export interface DeskParams {
  readonly view: DeskView;
  readonly channel: Channel | null;
  readonly q: string;
  readonly ticketId: string | null;
}

const VIEW_SLUGS: Record<string, DeskView> = { abertos: 'open', meus: 'mine', 'sem-dono': 'unassigned', 'sla-estourado': 'breached', resolvidos: 'resolved', todos: 'all' };
export const viewSlug = (v: DeskView) => Object.entries(VIEW_SLUGS).find(([, x]) => x === v)?.[0] ?? 'abertos';

export function deskParamsOf(sp: SearchParams): DeskParams {
  const view = VIEW_SLUGS[first(sp.vista)] ?? 'open';
  const channel = first(sp.canal);
  const ticket = first(sp.chamado);
  return {
    view: (DESK_VIEWS as readonly string[]).includes(view) ? view : 'open',
    channel: (CHANNELS as readonly string[]).includes(channel) ? (channel as Channel) : null,
    q: first(sp.q).trim().slice(0, 100),
    ticketId: /^[0-9a-f-]{36}$/i.test(ticket) ? ticket : null,
  };
}
