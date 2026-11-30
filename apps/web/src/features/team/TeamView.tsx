'use client';

import { ArrowCounterClockwise, Plus, UserPlus } from '@phosphor-icons/react';
import {
  Avatar,
  Button,
  Card,
  DataTable,
  EmptyState,
  Icon,
  Pill,
  PillTabs,
  PillTabsPanel,
  SearchField,
  SegmentedControl,
  useToast,
  type DataTableColumn,
} from '@af/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ErrorText } from '@/components/ErrorText';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import {
  ConfirmDialog,
  CopyLink,
  InfoDialog,
  MemberStatusPill,
  MfaPill,
  useTeamFormat,
  useUnitNames,
} from './parts';
import { usePaged } from './usePaged';
import type { Invitation, InvitationPage, Member, MemberPage, Role, TeamScope, TeamTab } from './types';

export interface TeamParams {
  readonly tab: TeamTab;
  readonly q: string;
  readonly status: 'active' | 'removed';
  readonly inv: 'pending' | 'all';
}

const DEFAULTS: Record<keyof TeamParams, string> = {
  tab: 'membros',
  q: '',
  status: 'active',
  inv: 'pending',
};

/** Changes the tab/filters in the URL (replace: the Back button keeps closing overlays, not undoing filters). */
function useTeamUrl(scope: TeamScope, params: TeamParams) {
  const router = useRouter();
  return (patch: Partial<Record<keyof TeamParams, string>>) => {
    const next = { ...params, ...patch };
    const qs = new URLSearchParams();
    for (const key of ['tab', 'q', 'status', 'inv'] as const) {
      const value = next[key];
      if (value && value !== DEFAULTS[key]) qs.set(key, value);
    }
    const s = qs.toString();
    router.replace(s ? `${scope.base}?${s}` : scope.base, { scroll: false });
  };
}

export function TeamView({
  scope,
  params,
  members,
  invitations,
  roles,
}: {
  scope: TeamScope;
  params: TeamParams;
  members: MemberPage;
  invitations: InvitationPage | null;
  roles: Role[] | null;
}) {
  const { t } = useApp();
  const go = useTeamUrl(scope, params);
  const tabs = [
    { value: 'membros', label: t('team.tabMembers') },
    ...(invitations
      ? [
          {
            value: 'convites',
            label: t('team.tabInvitations'),
            count: params.inv === 'pending' && !invitations.nextCursor ? invitations.items.length : undefined,
          },
        ]
      : []),
    ...(roles ? [{ value: 'funcoes', label: t('team.tabRoles') }] : []),
  ];
  const tab = tabs.some((x) => x.value === params.tab) ? params.tab : 'membros';
  return (
    <div className="stack team">
      <PillTabs
        items={tabs}
        value={tab}
        onValueChange={(v) => go({ tab: v })}
        aria-label={t('team.tabsLabel')}
      >
        <PillTabsPanel value="membros">
          <MembersPanel scope={scope} params={params} page={members} onChange={go} />
        </PillTabsPanel>
        {invitations && (
          <PillTabsPanel value="convites">
            <InvitationsPanel scope={scope} params={params} page={invitations} roles={roles} onChange={go} />
          </PillTabsPanel>
        )}
        {roles && (
          <PillTabsPanel value="funcoes">
            <RolesPanel scope={scope} roles={roles} />
          </PillTabsPanel>
        )}
      </PillTabs>
    </div>
  );
}

function InviteButton({ scope }: { scope: TeamScope }) {
  const { t } = useApp();
  if (!scope.caps.invite) return null;
  return (
    <Button href={`${scope.base}/convidar`} leadingIcon={<Icon icon={UserPlus} />} size="sm">
      {t('team.invite')}
    </Button>
  );
}

// ── Members ────────────────────────────────────────────────────────────────────────────
function MembersPanel({
  scope,
  params,
  page,
  onChange,
}: {
  scope: TeamScope;
  params: TeamParams;
  page: MemberPage;
  onChange: (p: Partial<Record<keyof TeamParams, string>>) => void;
}) {
  const { t } = useApp();
  const { call } = useApi();
  const fmt = useTeamFormat();
  const unitNames = useUnitNames(scope.units);
  const [q, setQ] = useState(params.q);
  const [qFor, setQFor] = useState(params.q);
  if (qFor !== params.q) {
    setQFor(params.q);
    setQ(params.q);
  }
  const paged = usePaged(page, (cursor) =>
    call((api) =>
      api.GET('/team/members', {
        params: { query: { status: params.status, limit: 50, cursor, ...(params.q ? { q: params.q } : {}) } },
      }),
    ),
  );
  const org = scope.space === 'organization';
  const columns: DataTableColumn<Member>[] = [
    {
      key: 'person',
      header: t('team.colPerson'),
      cell: (m) => (
        <span className="team-person">
          <Avatar name={m.displayName} size="sm" />
          <span className="team-person__text">
            <span className="team-person__name">
              {m.displayName}
              {m.isFounder && (
                <Pill tone="ink" size="sm">
                  {t('team.founder')}
                </Pill>
              )}
              {m.userId === scope.actorId && (
                <Pill tone="line" size="sm">
                  {t('team.you')}
                </Pill>
              )}
            </span>
            <span className="team-person__email">{m.email}</span>
          </span>
        </span>
      ),
    },
    ...(org
      ? [
          {
            key: 'title',
            header: t('team.colTitle'),
            cell: (m: Member) => m.title ?? '—',
            hideOnMobile: true,
          },
          {
            key: 'units',
            header: t('team.colUnits'),
            cell: (m: Member) => unitNames(m.clinicIds),
            hideOnMobile: true,
          },
        ]
      : []),
    {
      key: 'grants',
      header: t('team.colPermissions'),
      cell: (m) => (m.isFounder ? t('team.allPermissions') : m.grantsCount),
      numeric: true,
      hideOnMobile: true,
    },
    { key: 'mfa', header: t('team.colMfa'), cell: (m) => <MfaPill enrolled={m.mfaEnrolled} /> },
    {
      key: 'last',
      header: t('team.colLastSignIn'),
      cell: (m) => (m.lastSignInAt ? fmt.dateTime(m.lastSignInAt) : t('team.never')),
      hideOnMobile: true,
    },
    { key: 'status', header: t('team.colStatus'), cell: (m) => <MemberStatusPill status={m.status} /> },
  ];
  const search = (value: string) => onChange({ q: value.trim().length >= 2 ? value.trim() : '' });
  return (
    <div className="stack">
      <div className="team-toolbar">
        <div className="team-toolbar__filters">
          <SearchField
            aria-label={t('team.searchLabel')}
            placeholder={t('team.searchPlaceholder')}
            value={q}
            onValueChange={(v) => {
              setQ(v);
              if (!v && params.q) search('');
            }}
            onSearch={search}
            size="sm"
            className="team-search"
          />
          <SegmentedControl
            aria-label={t('team.filterStatus')}
            size="sm"
            value={params.status}
            onValueChange={(v) => onChange({ status: v })}
            options={[
              { value: 'active', label: t('team.filterActive') },
              { value: 'removed', label: t('team.filterRemoved') },
            ]}
          />
        </div>
        <InviteButton scope={scope} />
      </div>
      <Card padding="none">
        <DataTable
          caption={t('team.membersCaption')}
          columns={columns}
          rows={paged.rows}
          rowKey={(m) => m.userId}
          getRowHref={(m) => `${scope.base}/membros/${m.userId}`}
          nextCursor={paged.nextCursor}
          onLoadMore={() => void paged.loadMore()}
          loadingMore={paged.loadingMore}
          empty={
            <EmptyState
              title={
                params.q
                  ? t('team.emptySearch', { q: params.q })
                  : params.status === 'removed'
                    ? t('team.emptyRemoved')
                    : t('team.emptyMembers')
              }
              description={
                params.status === 'removed' ? t('team.emptyRemovedBody') : t('team.emptyMembersBody')
              }
            />
          }
        />
      </Card>
      {paged.error ? <ErrorText error={paged.error} /> : null}
    </div>
  );
}

// ── Invitations ────────────────────────────────────────────────────────────────────────
function InvitationStatusPill({ status }: { status: Invitation['status'] }) {
  const { t } = useApp();
  const map = {
    pending: (
      <Pill tone="warn" size="sm" dot>
        {t('team.invPending')}
      </Pill>
    ),
    accepted: (
      <Pill tone="ok" size="sm">
        {t('team.invAccepted')}
      </Pill>
    ),
    revoked: (
      <Pill tone="line" size="sm">
        {t('team.invRevoked')}
      </Pill>
    ),
    expired: (
      <Pill tone="line" size="sm">
        {t('team.invExpired')}
      </Pill>
    ),
  };
  return map[status];
}

function InvitationsPanel({
  scope,
  params,
  page,
  roles,
  onChange,
}: {
  scope: TeamScope;
  params: TeamParams;
  page: InvitationPage;
  roles: Role[] | null;
  onChange: (p: Partial<Record<keyof TeamParams, string>>) => void;
}) {
  const { t } = useApp();
  const { call } = useApi();
  const router = useRouter();
  const toast = useToast();
  const fmt = useTeamFormat();
  const unitNames = useUnitNames(scope.units);
  const paged = usePaged(page, (cursor) =>
    call((api) =>
      api.GET('/team/invitations', { params: { query: { status: params.inv, limit: 50, cursor } } }),
    ),
  );
  const [revoking, setRevoking] = useState<Invitation | null>(null);
  const [resent, setResent] = useState<{ email: string; link: string; expiresAt: string } | null>(null);
  const [resending, setResending] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const roleName = (id: string) => roles?.find((r) => r.id === id)?.name ?? t('team.invRoleHidden');
  const grantsSummary = (i: Invitation) => {
    if (i.roleId)
      return i.grantsCount
        ? t('team.invRolePlus', { role: roleName(i.roleId), count: i.grantsCount })
        : roleName(i.roleId);
    return i.grantsCount ? t('team.invIndividual', { count: i.grantsCount }) : t('team.invNoGrants');
  };

  const resend = async (inv: Invitation) => {
    setResending(inv.id);
    setError(null);
    try {
      const r = await call((api) =>
        api.POST('/team/invitations/{invitationId}/resend', {
          params: { path: { invitationId: inv.id } },
          body: {},
        }),
      );
      setResent({ email: inv.email, link: r.link, expiresAt: r.expiresAt });
      router.refresh();
    } catch (e) {
      setError(e);
    } finally {
      setResending(null);
    }
  };

  const columns: DataTableColumn<Invitation>[] = [
    {
      key: 'email',
      header: t('team.invColInvitee'),
      cell: (i) => (
        <span className="team-person__text">
          <span className="team-person__name">{i.displayName ?? i.email}</span>
          {i.displayName && <span className="team-person__email">{i.email}</span>}
        </span>
      ),
    },
    {
      key: 'role',
      header: t('team.invColRole'),
      cell: grantsSummary,
      hideOnMobile: true,
    },
    ...(scope.space === 'organization'
      ? [
          {
            key: 'units',
            header: t('team.colUnits'),
            cell: (i: Invitation) => unitNames(i.clinicIds),
            hideOnMobile: true,
          },
        ]
      : []),
    {
      key: 'expires',
      header: t('team.invColExpires'),
      cell: (i) => fmt.date(i.expiresAt),
      hideOnMobile: true,
    },
    { key: 'status', header: t('team.colStatus'), cell: (i) => <InvitationStatusPill status={i.status} /> },
    {
      key: 'actions',
      header: <span className="visually-hidden">{t('team.invColActions')}</span>,
      align: 'end',
      cell: (i) =>
        i.status === 'pending' ? (
          <span className="row team-actions">
            {scope.caps.invite && (
              <Button
                size="sm"
                variant="ghost"
                loading={resending === i.id}
                onClick={() => void resend(i)}
                aria-label={t('team.invResendFor', { email: i.email })}
              >
                {t('team.invResend')}
              </Button>
            )}
            {scope.caps.invitationRevoke && (
              <Button
                size="sm"
                variant="quiet"
                onClick={() => setRevoking(i)}
                aria-label={t('team.invRevokeFor', { email: i.email })}
              >
                {t('team.invRevoke')}
              </Button>
            )}
          </span>
        ) : null,
    },
  ];

  return (
    <div className="stack">
      <div className="team-toolbar">
        <SegmentedControl
          aria-label={t('team.invFilter')}
          size="sm"
          value={params.inv}
          onValueChange={(v) => onChange({ inv: v })}
          options={[
            { value: 'pending', label: t('team.invFilterPending') },
            { value: 'all', label: t('team.invFilterAll') },
          ]}
        />
        <InviteButton scope={scope} />
      </div>
      <Card padding="none">
        <DataTable
          caption={t('team.invCaption')}
          columns={columns}
          rows={paged.rows}
          rowKey={(i) => i.id}
          nextCursor={paged.nextCursor}
          onLoadMore={() => void paged.loadMore()}
          loadingMore={paged.loadingMore}
          empty={
            <EmptyState
              title={params.inv === 'pending' ? t('team.invEmpty') : t('team.invEmptyAll')}
              description={t('team.invEmptyBody')}
            />
          }
        />
      </Card>
      {error || paged.error ? <ErrorText error={error ?? paged.error} /> : null}
      <ConfirmDialog
        open={!!revoking}
        onOpenChange={(o) => !o && setRevoking(null)}
        title={t('team.invRevokeTitle')}
        description={revoking ? t('team.invRevokeBody', { email: revoking.email }) : undefined}
        confirmLabel={t('team.invRevoke')}
        danger
        onConfirm={async () => {
          if (!revoking) return;
          await call((api) =>
            api.POST('/team/invitations/{invitationId}/revoke', {
              params: { path: { invitationId: revoking.id } },
              body: {},
            }),
          );
          setRevoking(null);
          toast.success(t('team.invRevokedToast'));
          router.refresh();
        }}
      />
      {resent && (
        <InfoDialog
          title={t('team.invResentTitle')}
          description={t('team.invResentBody', { email: resent.email, date: fmt.date(resent.expiresAt) })}
          onClose={() => setResent(null)}
        >
          <CopyLink label={t('team.inviteLinkLabel')} value={resent.link} />
        </InfoDialog>
      )}
    </div>
  );
}

// ── Roles ──────────────────────────────────────────────────────────────────────────────
function RolesPanel({ scope, roles }: { scope: TeamScope; roles: Role[] }) {
  const { t } = useApp();
  const { call } = useApi();
  const router = useRouter();
  const toast = useToast();
  const [error, setError] = useState<unknown>(null);
  const [restoring, setRestoring] = useState<string | null>(null);
  const active = roles.filter((r) => !r.deleted);
  const trash = roles.filter((r) => r.deleted);
  const columns: DataTableColumn<Role>[] = [
    {
      key: 'name',
      header: t('team.rolesColName'),
      cell: (r) => (
        <span className="team-person__text">
          <span className="team-person__name">
            {r.name}
            {r.systemKey && (
              <Pill tone="line" size="sm">
                {t('team.rolesSystem')}
              </Pill>
            )}
          </span>
          {r.description && <span className="team-person__email">{r.description}</span>}
        </span>
      ),
    },
    { key: 'perms', header: t('team.rolesColPermissions'), cell: (r) => r.permissions.length, numeric: true },
    {
      key: 'members',
      header: t('team.rolesColMembers'),
      cell: (r) => r.membersCount,
      numeric: true,
      hideOnMobile: true,
    },
  ];
  const restore = async (role: Role) => {
    setRestoring(role.id);
    setError(null);
    try {
      await call((api) =>
        api.POST('/team/roles/{roleId}/restore', { params: { path: { roleId: role.id } }, body: {} }),
      );
      toast.success(t('team.roleRestoredToast'));
      router.refresh();
    } catch (e) {
      setError(e);
    } finally {
      setRestoring(null);
    }
  };
  return (
    <div className="stack">
      <div className="team-toolbar">
        <p className="muted small team-note">{t('team.rolesTemplateNote')}</p>
        {scope.caps.roleManage && (
          <Button href={`${scope.base}/funcoes/nova`} leadingIcon={<Icon icon={Plus} />} size="sm">
            {t('team.rolesNew')}
          </Button>
        )}
      </div>
      <Card padding="none">
        <DataTable
          caption={t('team.rolesCaption')}
          columns={columns}
          rows={active}
          rowKey={(r) => r.id}
          getRowHref={(r) => `${scope.base}/funcoes/${r.id}`}
          empty={<EmptyState title={t('team.rolesEmpty')} />}
        />
      </Card>
      {trash.length > 0 && (
        <Card eyebrow={t('team.rolesTrash')} count={trash.length} padding="none">
          <DataTable
            caption={t('team.rolesTrash')}
            columns={[
              ...columns.slice(0, 2),
              {
                key: 'restore',
                header: <span className="visually-hidden">{t('team.invColActions')}</span>,
                align: 'end',
                cell: (r: Role) =>
                  scope.caps.roleManage ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      leadingIcon={<Icon icon={ArrowCounterClockwise} />}
                      loading={restoring === r.id}
                      onClick={() => void restore(r)}
                      aria-label={t('team.roleRestoreFor', { name: r.name })}
                    >
                      {t('common.restore')}
                    </Button>
                  ) : null,
              },
            ]}
            rows={trash}
            rowKey={(r) => r.id}
            getRowHref={(r) => `${scope.base}/funcoes/${r.id}`}
            density="compact"
          />
        </Card>
      )}
      {error ? <ErrorText error={error} /> : null}
    </div>
  );
}
