import { Emph, TopBar } from '@af/ui';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import { TeamGateState } from './TeamGateState';
import type { ComponentType } from 'react';
import type { TeamView, TeamParams } from './TeamView';
import { loadRoles, teamContext } from './server';
import { TEAM_TABS, type TeamSpace, type TeamTab } from './types';

type SearchParams = Record<string, string | string[] | undefined>;

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';

/** Reads the tab and filters from the URL (law 11: they survive overlays, reloads and Back). */
export function parseTeamParams(sp: SearchParams): TeamParams {
  const tab = first(sp.tab);
  const q = first(sp.q).trim().slice(0, 100);
  return {
    tab: (TEAM_TABS as readonly string[]).includes(tab) ? (tab as TeamTab) : 'membros',
    q: q.length >= 2 ? q : '',
    status: first(sp.status) === 'removed' ? 'removed' : 'active',
    inv: first(sp.inv) === 'all' ? 'all' : 'pending',
  };
}

/** "Equipe e permissões": the same screens for a clinic organization and for the platform team. */
export async function renderTeamPage(View: ComponentType<Parameters<typeof TeamView>[0]>, {
  space,
  searchParams = {},
}: {
  space: TeamSpace;
  searchParams?: SearchParams;
}) {
  const [ctx, t] = await Promise.all([teamContext(space), getT()]);
  const params = parseTeamParams(searchParams);
  const actions = space === 'platform' ? <FounderTopActions /> : <ClinicTopActions />;
  const title =
    space === 'platform' ? (
      <>
        {t('team.platformTitleLead')} <Emph>{t('team.platformTitleEmph')}</Emph>
      </>
    ) : (
      <>
        {t('team.titleLead')} <Emph>{t('team.titleEmph')}</Emph>
      </>
    );
  const subtitle =
    space === 'platform'
      ? t('team.subtitlePlatform')
      : ctx.orgName
        ? ctx.unitName
          ? t('team.subtitleUnit', { org: ctx.orgName, unit: ctx.unitName })
          : t('team.subtitleOrg', { org: ctx.orgName })
        : undefined;

  const header = <TopBar title={title} subtitle={subtitle} actions={actions} />;
  if (ctx.gate.kind !== 'ok') {
    return (
      <div className="page">
        {header}
        <TeamGateState gate={ctx.gate} />
      </div>
    );
  }

  const { scope } = ctx;
  const api = await serverApi();
  const [members, invitations, roles] = await Promise.all([
    load(
      api.GET('/team/members', {
        params: { query: { status: params.status, limit: 50, ...(params.q ? { q: params.q } : {}) } },
      }),
    ),
    scope.caps.invitationRead
      ? load(api.GET('/team/invitations', { params: { query: { status: params.inv, limit: 50 } } }))
      : null,
    loadRoles(scope),
  ]);
  if (!members) {
    return (
      <div className="page">
        {header}
        <TeamGateState gate={{ kind: 'denied', pickUnit: false }} />
      </div>
    );
  }
  return (
    <div className="page">
      {header}
      <View scope={scope} params={params} members={members} invitations={invitations} roles={roles} />
    </div>
  );
}
