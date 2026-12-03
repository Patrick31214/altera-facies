import { TeamView } from './TeamView';
import { renderTeamPage } from './TeamPageBase';

export { parseTeamParams } from './TeamPageBase';

/** TeamPage: the screen with its client view (see TeamPageBase). */
export function TeamPage(props: Parameters<typeof renderTeamPage>[1]) {
  return renderTeamPage(TeamView, props);
}
