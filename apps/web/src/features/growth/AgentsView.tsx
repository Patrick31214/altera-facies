'use client';

import {
  Avatar,
  Button,
  Card,
  DataTable,
  EmptyState,
  Icon,
  Pill,
  PillTabs,
  TopBar,
  type PillTone,
} from '@af/ui';
import { Kanban, Link as LinkIcon, ListChecks, Plus } from '@phosphor-icons/react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { FounderTopActions } from '@/components/shell/FounderShell';
import type { MessageKey } from '@/i18n';
import { useApp } from '@/lib/app-context';
import { useFmt } from '../founder/shared';
import type { Agent, AgentList, Hierarchy, OrganizationPage, TemporaryAccessList } from '../founder/types';
import '../founder/founder.css';
import './growth.css';

export type AgentsTab = 'agentes' | 'equipe' | 'clinicas';
type TeamMember = Hierarchy['items'][number];

const LEVELS = ['founder', 'manager', 'lead', 'agent'] as const;
export const TEMP_TONE: Record<string, PillTone> = {
  pending: 'warn',
  active: 'ok',
  expired: 'line',
  revoked: 'line',
};

/** Orders the team as a tree (each person under their manager) with its depth. */
export function teamTree(items: readonly TeamMember[]): { member: TeamMember; depth: number }[] {
  const ids = new Set(items.map((m) => m.userId));
  const founder = items.find((m) => m.level === 'founder');
  const children = new Map<string | null, TeamMember[]>();
  for (const m of items) {
    if (m.level === 'founder') continue;
    const parent = m.managerUserId && ids.has(m.managerUserId) ? m.managerUserId : (founder?.userId ?? null);
    children.set(parent, [...(children.get(parent) ?? []), m]);
  }
  const out: { member: TeamMember; depth: number }[] = [];
  const seen = new Set<string>();
  const walk = (m: TeamMember, depth: number) => {
    if (seen.has(m.userId)) return;
    seen.add(m.userId);
    out.push({ member: m, depth });
    for (const c of children.get(m.userId) ?? []) walk(c, depth + 1);
  };
  if (founder) walk(founder, 0);
  for (const m of children.get(null) ?? []) walk(m, 0);
  for (const m of items) walk(m, 0);
  return out;
}

export function AgentsView({
  params,
  agents,
  hierarchy,
  temporary,
  organizations,
}: {
  params: { tab: AgentsTab; country: string | null };
  agents: AgentList;
  hierarchy: Hierarchy;
  temporary: TemporaryAccessList | null;
  organizations: OrganizationPage | null;
}) {
  const { t, can } = useApp();
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const P = { kind: 'platform' } as const;
  const qs = search.toString();
  const go = (changes: Record<string, string | null>) => {
    const sp = new URLSearchParams(qs);
    for (const [k, v] of Object.entries(changes)) {
      if (v) sp.set(k, v);
      else sp.delete(k);
    }
    const s = sp.toString();
    router.replace(s ? `${pathname}?${s}` : pathname, { scroll: false });
  };
  const chipHref = (code: string | null) => {
    const sp = new URLSearchParams(qs);
    if (code) sp.set('pais', code.toLowerCase());
    else sp.delete('pais');
    const s = sp.toString();
    return s ? `${pathname}?${s}` : pathname;
  };
  const visible = params.country
    ? agents.items.filter((a) => a.countries.length === 0 || a.countries.includes(params.country!))
    : agents.items;

  return (
    <div className="page">
      <TopBar
        title={t('growth.agents.title')}
        subtitle={t('growth.agents.subtitle')}
        actions={
          <div className="topbar-actions">
            {can('sales.lead.work', P) && (
              <Button variant="ghost" href="/founder/agentes/leads" leadingIcon={<Icon icon={Kanban} />}>
                {t('growth.agents.leads')}
              </Button>
            )}
            {can('sales.lead.work', P) && (
              <Button variant="ghost" href="/founder/agentes/filas" leadingIcon={<Icon icon={ListChecks} />}>
                {t('growth.agents.queues')}
              </Button>
            )}
            <FounderTopActions />
          </div>
        }
      />
      <PillTabs
        aria-label={t('growth.agents.title')}
        value={params.tab}
        onValueChange={(v) => go({ aba: v === 'agentes' ? null : v })}
        items={[
          { value: 'agentes', label: t('growth.agents.tab.agents'), count: agents.items.length || undefined },
          { value: 'equipe', label: t('growth.agents.tab.team') },
          { value: 'clinicas', label: t('growth.agents.tab.clinics') },
        ]}
      />
      <div className="stack stack--lg growth-tab-body">
        {params.tab === 'agentes' && (
          <>
            <div className="growth-toolbar">
              <nav className="growth-chips" aria-label={t('growth.content.country')}>
                <Link
                  className="growth-chip"
                  href={chipHref(null)}
                  scroll={false}
                  aria-current={params.country === null ? 'page' : undefined}
                >
                  {t('growth.agents.allCountries')}
                </Link>
                {agents.countries.map((c) => (
                  <Link
                    key={c.code}
                    className="growth-chip"
                    href={chipHref(c.code)}
                    scroll={false}
                    aria-current={params.country === c.code ? 'page' : undefined}
                  >
                    {c.code} <span className="growth-chip__count">· {c.clinics}</span>
                  </Link>
                ))}
              </nav>
              {can('platform.agent.manage', P) && (
                <div className="growth-toolbar__end">
                  <Button
                    href={`/founder/agentes/novo${qs ? `?${qs}` : ''}`}
                    leadingIcon={<Icon icon={Plus} />}
                  >
                    {t('growth.agents.new')}
                  </Button>
                </div>
              )}
            </div>
            {visible.length === 0 ? (
              <Card>
                <EmptyState description={t('growth.agents.none')} />
              </Card>
            ) : (
              <div className="growth-agents">
                {visible.map((a) => (
                  <AgentCard key={a.id} agent={a} qs={qs} />
                ))}
              </div>
            )}
            <HierarchyCard items={hierarchy.items} compact />
          </>
        )}
        {params.tab === 'equipe' && (
          <>
            <HierarchyCard items={hierarchy.items} />
            {temporary && temporary.items.length > 0 && <TemporaryList items={temporary.items} />}
          </>
        )}
        {params.tab === 'clinicas' &&
          (organizations ? (
            <Card eyebrow={t('growth.agents.tab.clinics')} count={organizations.items.length}>
              <DataTable
                caption={t('growth.agents.tab.clinics')}
                rows={organizations.items.filter((o) => !o.deleted)}
                rowKey={(o) => o.id}
                getRowHref={(o) => `/founder/clinicas/${o.id}?aba=equipe`}
                empty={<EmptyState size="compact" />}
                columns={[
                  { key: 'name', header: t('growth.leads.clinic'), cell: (o) => <strong>{o.name}</strong> },
                  {
                    key: 'members',
                    header: t('growth.agents.col.members'),
                    numeric: true,
                    cell: (o) => t('growth.agents.clinicMembers', { n: o.membersCount }),
                  },
                  {
                    key: 'units',
                    header: t('growth.agents.col.units'),
                    numeric: true,
                    hideOnMobile: true,
                    cell: (o) => o.clinicsCount,
                  },
                  {
                    key: 'plan',
                    header: t('growth.agents.col.plan'),
                    hideOnMobile: true,
                    cell: (o) => o.planName ?? '—',
                  },
                ]}
              />
            </Card>
          ) : (
            <Card>
              <EmptyState title={t('founder.forbidden.title')} description={t('founder.forbidden.body')} />
            </Card>
          ))}
        {can('team.member.invite', P) && (
          <div className="growth-tempbar">
            <Icon icon={LinkIcon} />
            <span className="growth-tempbar__text">
              <strong>{t('growth.agents.temp.title')}</strong>
              <span className="muted small">{t('growth.agents.temp.body')}</span>
            </span>
            <Button
              variant="ghost"
              size="sm"
              href={`/founder/agentes/acesso-temporario${qs ? `?${qs}` : ''}`}
            >
              {t('growth.agents.temp.create')}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

function AgentCard({ agent: a, qs }: { agent: Agent; qs: string }) {
  const { t } = useApp();
  const fmt = useFmt();
  const mrr = a.stats.mrr[0];
  return (
    <Link
      href={`/founder/agentes/perfil/${a.userId}${qs ? `?${qs}` : ''}`}
      scroll={false}
      className="growth-agent"
      aria-label={t('growth.agents.open', { name: a.name })}
    >
      <span className="growth-agent__head">
        <Avatar name={a.name} size="md" />
        <span className="growth-agent__who">
          <strong>{a.name}</strong>
          <span className="muted small">
            {[
              a.region,
              t(`growth.agents.kind.${a.kind}`),
              a.status === 'paused' ? t('growth.agents.status.paused') : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </span>
        <Pill size="sm" tone={a.demo?.active ? 'ok' : 'line'}>
          {a.demo?.active ? t('growth.agents.demoActive') : t('growth.agents.demoNone')}
        </Pill>
      </span>
      <span className="growth-agent__figures">
        <span className="growth-figure">
          <span className="growth-figure__value">{fmt.int(a.stats.clinics)}</span>
          <span className="growth-figure__label">{t('growth.agents.clinics')}</span>
        </span>
        <span className="growth-figure">
          <span className="growth-figure__value">
            {mrr ? fmt.moneyCompact(mrr.cents, mrr.currency) : '—'}
          </span>
          <span className="growth-figure__label">{t('growth.agents.mrr')}</span>
        </span>
        <span className="growth-figure">
          <span className="growth-figure__value">{fmt.pct(a.commissionBp, 0)}</span>
          <span className="growth-figure__label">{t('growth.agents.commission')}</span>
        </span>
      </span>
    </Link>
  );
}

function HierarchyCard({ items, compact = false }: { items: Hierarchy['items']; compact?: boolean }) {
  const { t } = useApp();
  const fmt = useFmt();
  const rows = teamTree(items);
  const shown = compact ? rows.filter((r) => r.member.level !== 'founder').slice(0, 8) : rows;
  return (
    <Card
      eyebrow={t('growth.agents.hierarchy')}
      actions={<span className="muted small">{t('growth.agents.mfaRequired')}</span>}
    >
      <div className="growth-levels" aria-hidden="true">
        {LEVELS.map((l, i) => (
          <span key={l} className="growth-levels">
            {i > 0 && <span className="growth-levels__sep">›</span>}
            <Pill size="sm" tone={l === 'founder' ? 'ink' : 'neutral'}>
              {t(`growth.agents.level.${l}`)}
            </Pill>
          </span>
        ))}
      </div>
      <DataTable
        caption={t('growth.agents.hierarchy')}
        rows={shown}
        rowKey={(r) => r.member.userId}
        empty={<EmptyState size="compact" />}
        columns={[
          {
            key: 'person',
            header: t('growth.agents.col.person'),
            cell: ({ member: m, depth }) => (
              <span className={`growth-person growth-indent-${Math.min(depth, 3)}`}>
                <Avatar name={m.name} size="xs" />
                <span className="founder-cell-stack">
                  <span>{m.name}</span>
                  {m.temporaryUntil && (
                    <span className="muted small">
                      {t('growth.agents.tempUntil', { time: fmt.dateTime(m.temporaryUntil) })}
                    </span>
                  )}
                </span>
              </span>
            ),
          },
          {
            key: 'role',
            header: t('growth.agents.col.role'),
            cell: ({ member: m }) => t(`growth.agents.level.${m.level}` as MessageKey),
          },
          {
            key: 'perms',
            header: t('growth.agents.col.permissions'),
            numeric: true,
            hideOnMobile: true,
            cell: ({ member: m }) => (m.level === 'founder' ? '—' : fmt.int(m.permissions)),
          },
          {
            key: 'mfa',
            header: t('growth.agents.col.mfa'),
            cell: ({ member: m }) => (
              <Pill size="sm" tone={m.mfaEnabled ? 'ok' : 'warn'}>
                {m.mfaEnabled ? t('growth.agents.mfaOn') : t('growth.agents.mfaOff')}
              </Pill>
            ),
          },
        ]}
      />
    </Card>
  );
}

function TemporaryList({ items }: { items: TemporaryAccessList['items'] }) {
  const { t } = useApp();
  const fmt = useFmt();
  return (
    <Card eyebrow={t('growth.agents.temp.active')} count={items.length}>
      <DataTable
        caption={t('growth.agents.temp.active')}
        rows={items}
        rowKey={(i) => i.id}
        getRowHref={() => '/founder/agentes/acesso-temporario'}
        columns={[
          { key: 'name', header: t('growth.agents.col.person'), cell: (i) => i.acceptedName ?? i.name },
          {
            key: 'perms',
            header: t('growth.agents.col.permissions'),
            numeric: true,
            cell: (i) => fmt.int(i.permissions.length),
          },
          {
            key: 'until',
            header: t('growth.leads.nextDue'),
            hideOnMobile: true,
            cell: (i) => fmt.dateTime(i.accessExpiresAt),
          },
          {
            key: 'status',
            header: t('growth.waitlist.col.status'),
            cell: (i) => (
              <Pill size="sm" tone={TEMP_TONE[i.status] ?? 'line'}>
                {t(`growth.agents.temp.status.${i.status}`)}
              </Pill>
            ),
          },
        ]}
      />
    </Card>
  );
}
