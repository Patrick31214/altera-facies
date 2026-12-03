import { load, serverApi } from '@/lib/api/server';
import { MemberOverlay } from '../MemberOverlay';
import { OverlayDenied } from '../OverlayDenied';
import { loadCatalog, loadRoles, teamContext } from '../server';
import type { TeamSpace } from '../types';
import { type Mode, UUID } from './shared';

export async function MemberOverlayRoute({
  space,
  mode,
  userId,
}: {
  space: TeamSpace;
  mode: Mode;
  userId: string;
}) {
  const { scope, gate } = await teamContext(space);
  if (gate.kind !== 'ok') return <OverlayDenied mode={mode} parentHref={scope.base} reason="denied" />;
  if (!UUID.test(userId)) return <OverlayDenied mode={mode} parentHref={scope.base} reason="not_found" />;
  const api = await serverApi();
  const [member, catalog, roles] = await Promise.all([
    load(api.GET('/team/members/{userId}', { params: { path: { userId } } })),
    loadCatalog(scope),
    scope.caps.grantManage ? loadRoles(scope) : null,
  ]);
  if (!member) return <OverlayDenied mode={mode} parentHref={scope.base} reason="not_found" />;
  return (
    <MemberOverlay
      key={member.userId}
      mode={mode}
      scope={scope}
      member={member}
      catalog={catalog}
      roles={roles}
    />
  );
}
