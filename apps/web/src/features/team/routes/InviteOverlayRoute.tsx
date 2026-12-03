import { InviteOverlay } from '../InviteOverlay';
import { OverlayDenied } from '../OverlayDenied';
import { loadCatalog, loadRoles, teamContext } from '../server';
import type { TeamSpace } from '../types';
import type { Mode } from './shared';

export async function InviteOverlayRoute({ space, mode }: { space: TeamSpace; mode: Mode }) {
  const { scope, gate } = await teamContext(space);
  if (gate.kind !== 'ok' || !scope.caps.invite)
    return <OverlayDenied mode={mode} parentHref={scope.base} reason="denied" />;
  const [catalog, roles] = await Promise.all([loadCatalog(scope), loadRoles(scope)]);
  return <InviteOverlay mode={mode} scope={scope} catalog={catalog} roles={roles} />;
}
