import { TeamViewDeferred } from './TeamViewDeferred';
import { renderTeamPage } from './TeamPageBase';

/** TeamPage under an overlay opened by direct load: the same page, its view hydrating after the overlay. */
export function TeamBackdrop(props: Parameters<typeof renderTeamPage>[1]) {
  return renderTeamPage(TeamViewDeferred, props);
}
