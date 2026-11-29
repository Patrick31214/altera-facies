import 'server-only';
import { cache } from 'react';
import { load, requireSession, serverApi, tenantSelection } from '@/lib/api/server';
import { can, selectionTarget, type UiTarget } from '@/lib/permissions';
import type { Session } from '@/lib/session';
import {
  teamBase,
  type CatalogItem,
  type Role,
  type TeamCaps,
  type TeamGate,
  type TeamScope,
  type TeamSpace,
  type Unit,
} from './types';

export interface TeamContext {
  readonly session: Session;
  readonly scope: TeamScope;
  readonly gate: TeamGate;
  readonly orgName: string | null;
  readonly unitName: string | null;
}

const NO_CAPS: TeamCaps = {
  memberRead: false,
  invite: false,
  memberUpdate: false,
  memberRemove: false,
  sessionRevoke: false,
  invitationRead: false,
  invitationRevoke: false,
  roleRead: false,
  roleManage: false,
  grantRead: false,
  grantManage: false,
};

function capsFor(session: Session, target: UiTarget): TeamCaps {
  const c = (key: string) => can(session, key, target);
  return {
    memberRead: c('team.member.read'),
    invite: c('team.member.invite'),
    memberUpdate: c('team.member.update'),
    memberRemove: c('team.member.remove'),
    sessionRevoke: c('team.session.revoke'),
    invitationRead: c('team.invitation.read'),
    invitationRevoke: c('team.invitation.revoke'),
    roleRead: c('team.role.read'),
    roleManage: c('team.role.manage'),
    grantRead: c('team.grant.read'),
    grantManage: c('team.grant.manage'),
  };
}

/**
 * The space the team screens work in and what the person may do there. The capabilities are
 * computed for the exact target each action checks on the API: the selected unit, else the
 * organization (clinic space), or the platform (Founder console). Roles and member removal are
 * organization-level actions even when a unit is selected.
 */
export const teamContext = cache(async (space: TeamSpace): Promise<TeamContext> => {
  const session = await requireSession();
  const base = teamBase(space);
  if (space === 'platform') {
    const caps = capsFor(session, { kind: 'platform' });
    return {
      session,
      scope: { space, base, orgId: null, clinicId: null, units: [], caps, actorId: session.user.id },
      gate: caps.memberRead ? { kind: 'ok' } : { kind: 'denied', pickUnit: false },
      orgName: null,
      unitName: null,
    };
  }
  const sel = await tenantSelection();
  if (!sel.orgId) {
    // Without an organization the API would act on the platform team: never do that from /equipe.
    return {
      session,
      scope: { space, base, orgId: null, clinicId: null, units: [], caps: NO_CAPS, actorId: session.user.id },
      gate: { kind: 'no_org' },
      orgName: null,
      unitName: null,
    };
  }
  const target = selectionTarget(sel);
  const orgTarget: UiTarget = { kind: 'organization', orgId: sel.orgId };
  const atTarget = capsFor(session, target);
  const atOrg = capsFor(session, orgTarget);
  // These actions are always checked at the organization (see packages/core/src/domain/team.ts).
  const caps: TeamCaps = {
    ...atTarget,
    memberRemove: atOrg.memberRemove,
    sessionRevoke: atOrg.sessionRevoke,
    roleRead: atOrg.roleRead,
    roleManage: atOrg.roleManage,
  };
  const membership = session.memberships.find((m) => m.organizationId === sel.orgId) ?? null;
  const units = new Map<string, Unit>(
    (membership?.clinics ?? []).map((c) => [c.id, { id: c.id, name: c.name }]),
  );
  if (can(session, 'org.clinic.read', target)) {
    const api = await serverApi();
    const list = await load(api.GET('/org/clinics', { params: { query: { view: 'current' } } }));
    for (const c of list?.items ?? []) units.set(c.id, { id: c.id, name: c.name });
  }
  const pickUnit =
    !sel.clinicId &&
    session.grants.some((g) => g.key === 'team.member.read' && g.organizationId === sel.orgId);
  const unitList = [...units.values()].sort((a, b) => a.name.localeCompare(b.name));
  return {
    session,
    scope: {
      space,
      base,
      orgId: sel.orgId,
      clinicId: sel.clinicId,
      units: unitList,
      caps,
      actorId: session.user.id,
    },
    gate: caps.memberRead ? { kind: 'ok' } : { kind: 'denied', pickUnit },
    orgName: membership?.organizationName ?? null,
    unitName: sel.clinicId ? (units.get(sel.clinicId)?.name ?? null) : null,
  };
});

/** The permission catalog for this space (null when the person may not read grants). */
export async function loadCatalog(scope: TeamScope): Promise<CatalogItem[] | null> {
  if (!scope.caps.grantRead) return null;
  const api = await serverApi();
  return (await load(api.GET('/team/permissions')))?.items ?? null;
}

/** Role templates of this space, including the ones in the trash. */
export async function loadRoles(scope: TeamScope): Promise<Role[] | null> {
  if (!scope.caps.roleRead) return null;
  const api = await serverApi();
  return (await load(api.GET('/team/roles', { params: { query: { includeDeleted: true } } })))?.items ?? null;
}
