import { OverlayDenied } from '../OverlayDenied';
import { RoleOverlay } from '../RoleOverlay';
import { loadCatalog, loadRoles, teamContext } from '../server';
import type { TeamSpace } from '../types';
import { type Mode, UUID } from './shared';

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
