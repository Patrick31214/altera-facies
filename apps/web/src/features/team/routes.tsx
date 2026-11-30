import { load, serverApi } from '@/lib/api/server';
import { InviteOverlay } from './InviteOverlay';
import { MemberOverlay } from './MemberOverlay';
import { OverlayDenied } from './OverlayDenied';
import { RoleOverlay } from './RoleOverlay';
import { loadCatalog, loadRoles, teamContext } from './server';
import type { TeamSpace } from './types';

/**
 * Server entry points of the team overlays, shared by the intercepted routes (opened from the
 * list) and the full-page routes (direct link or reload). Each loads exactly what it shows.
 */
type Mode = 'intercepted' | 'page';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function InviteOverlayRoute({ space, mode }: { space: TeamSpace; mode: Mode }) {
  const { scope, gate } = await teamContext(space);
  if (gate.kind !== 'ok' || !scope.caps.invite)
    return <OverlayDenied mode={mode} parentHref={scope.base} reason="denied" />;
  const [catalog, roles] = await Promise.all([loadCatalog(scope), loadRoles(scope)]);
  return <InviteOverlay mode={mode} scope={scope} catalog={catalog} roles={roles} />;
}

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

export async function RoleOverlayRoute({
  space,
  mode,
  roleId,
}: {
  space: TeamSpace;
  mode: Mode;
  roleId: string | null;
}) {
  const { scope, gate } = await teamContext(space);
  const parent = `${scope.base}?tab=funcoes`;
  if (gate.kind !== 'ok' || !scope.caps.roleRead || (roleId === null && !scope.caps.roleManage))
    return <OverlayDenied mode={mode} parentHref={parent} reason="denied" />;
  const [roles, catalog] = await Promise.all([loadRoles(scope), loadCatalog(scope)]);
  if (!catalog) return <OverlayDenied mode={mode} parentHref={parent} reason="denied" />;
  if (roleId === null) return <RoleOverlay mode={mode} scope={scope} template={null} catalog={catalog} />;
  const role = UUID.test(roleId) ? roles?.find((r) => r.id === roleId) : undefined;
  if (!role) return <OverlayDenied mode={mode} parentHref={parent} reason="not_found" />;
  return <RoleOverlay key={role.id} mode={mode} scope={scope} template={role} catalog={catalog} />;
}
