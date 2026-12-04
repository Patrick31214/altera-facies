'use client';

import { unwrap } from '@af/sdk';
import {
  Button,
  Card,
  DataTable,
  EmptyState,
  Icon,
  Pill,
  SegmentedControl,
  Select,
  TextInput,
  TopBar,
} from '@af/ui';
import { Plus, UploadSimple, Wallet } from '@af/ui/icons';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError, useFmt, usePaged } from '../founder/shared';
import type { Lead, LeadPage } from '../founder/types';
import '../founder/founder.css';
import './growth.css';
import { LEAD_STAGES, STAGE_TONE, type LeadStage } from './stages';

export interface LeadsParams {
  readonly view: 'quadro' | 'lista';
  readonly owner: string | null;
  readonly country: string | null;
  readonly stage: LeadStage | null;
}

export function LeadsView({
  params,
  columns,
  list,
  agents,
}: {
  params: LeadsParams;
  columns: Partial<Record<LeadStage, LeadPage>> | null;
  list: LeadPage | null;
  agents: readonly { userId: string; name: string }[];
}) {
  const { t, can } = useApp();
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const qs = search.toString();
  const [country, setCountry] = useState(params.country ?? '');
  const go = (changes: Record<string, string | null>) => {
    const sp = new URLSearchParams(qs);
    for (const [k, v] of Object.entries(changes)) {
      if (v) sp.set(k, v);
      else sp.delete(k);
    }
    const s = sp.toString();
    router.replace(s ? `${pathname}?${s}` : pathname, { scroll: false });
  };
  const manage = can('platform.lead.manage', { kind: 'platform' });
  const leadHref = (id: string) => `/founder/agentes/leads/${id}${qs ? `?${qs}` : ''}`;

  return (
    <div className="page">
      <TopBar
        title={t('growth.leads.title')}
        subtitle={t('growth.leads.subtitle')}
        actions={
          <div className="topbar-actions">
            {can('sales.payout.manage_own', { kind: 'platform' }) && (
              <Button variant="ghost" href="/founder/agentes/meus-ganhos" leadingIcon={<Icon icon={Wallet} />}>
                {t('growth.payouts.mine')}
              </Button>
            )}
            {manage && (
              <Button variant="ghost" href={`/founder/agentes/leads/importar${qs ? `?${qs}` : ''}`} leadingIcon={<Icon icon={UploadSimple} />}>
                {t('growth.import.cta')}
              </Button>
            )}
            <Button
              href={`/founder/agentes/leads/novo${qs ? `?${qs}` : ''}`}
              leadingIcon={<Icon icon={Plus} />}
            >
              {t('growth.leads.new')}
            </Button>
            <FounderTopActions />
          </div>
        }
      />
      <div className="growth-toolbar">
        <SegmentedControl
          aria-label={t('growth.leads.view')}
          value={params.view}
          onValueChange={(v) => go({ vista: v === 'quadro' ? null : v, etapa: null })}
          options={[
            { value: 'quadro', label: t('growth.leads.board') },
            { value: 'lista', label: t('growth.leads.list') },
          ]}
        />
        {manage && (
          <Select
            aria-label={t('growth.leads.owner')}
            value={params.owner ?? 'all'}
            onValueChange={(v) => go({ dono: v === 'all' ? null : v })}
            options={[
              { value: 'all', label: t('growth.leads.all') },
              { value: 'me', label: t('growth.leads.mine') },
              { value: 'none', label: t('growth.leads.unassigned') },
              ...agents.map((a) => ({ value: a.userId, label: a.name })),
            ]}
          />
        )}
        <form
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            go({ pais: country.trim().toLowerCase() || null });
          }}
        >
          <TextInput
            aria-label={t('growth.leads.country')}
            placeholder={t('growth.leads.country')}
            value={country}
            maxLength={2}
            size="sm"
            onChange={(e) => setCountry(e.target.value.toUpperCase())}
            onBlur={() => {
              if ((params.country ?? '') !== country.trim())
                go({ pais: country.trim().toLowerCase() || null });
            }}
          />
        </form>
        {params.view === 'lista' && (
          <Select
            aria-label={t('growth.leads.stage')}
            value={params.stage ?? 'all'}
            onValueChange={(v) => go({ etapa: v === 'all' ? null : v })}
            options={[
              { value: 'all', label: t('growth.leads.allStages') },
              ...LEAD_STAGES.map((s) => ({ value: s, label: t(`growth.leads.stage.${s}`) })),
            ]}
          />
        )}
      </div>
      {columns && (
        <Board
          columns={columns}
          leadHref={leadHref}
          listHref={(s) => {
            const sp = new URLSearchParams(qs);
            sp.set('vista', 'lista');
            sp.set('etapa', s);
            return `${pathname}?${sp.toString()}`;
          }}
        />
      )}
      {list && <LeadList first={list} params={params} leadHref={leadHref} />}
    </div>
  );
}

function LeadCard({ lead: l, href, now }: { lead: Lead; href: string; now: number }) {
  const { t } = useApp();
  const fmt = useFmt();
  return (
    <Link
      href={href}
      scroll={false}
      className="growth-lead"
      aria-label={t('growth.leads.open', { name: l.clinicName ?? l.name })}
    >
      <strong>{l.clinicName ?? l.name}</strong>
      {l.clinicName && <span className="small">{l.name}</span>}
      <span className="growth-lead__meta">
        <span>{l.countryCode}</span>
        <span>· {t(`growth.leads.source.${l.source}` as 'growth.leads.source.manual')}</span>
        <span>· {l.ownerName ?? t('growth.leads.unassigned')}</span>
        {l.demoAt && l.stage === 'demo_scheduled' && (
          <Pill size="sm" tone="toxin">
            {fmt.dateTime(l.demoAt)}
          </Pill>
        )}
        {l.nextActionDueAt && (
          <Pill size="sm" tone={new Date(l.nextActionDueAt).getTime() < now ? 'err' : 'neutral'}>
            {fmt.date(l.nextActionDueAt)}
          </Pill>
        )}
      </span>
    </Link>
  );
}

function Board({
  columns,
  leadHref,
  listHref,
}: {
  columns: Partial<Record<LeadStage, LeadPage>>;
  leadHref: (id: string) => string;
  listHref: (stage: LeadStage) => string;
}) {
  const { t } = useApp();
  const fmt = useFmt();
  const counts = columns.new?.stages ?? {};
  const [now] = useState(() => Date.now());
  return (
    <div className="growth-board" role="list" aria-label={t('growth.leads.board')}>
      {LEAD_STAGES.map((s) => {
        const page = columns[s];
        const n = counts[s] ?? page?.items.length ?? 0;
        return (
          <section key={s} className="growth-column" role="listitem" aria-labelledby={`stage-${s}`}>
            <h2 id={`stage-${s}`} className="growth-column__head">
              <span>{t(`growth.leads.stage.${s}`)}</span>
              <Pill size="sm" tone={STAGE_TONE[s]}>
                {fmt.int(n)}
              </Pill>
            </h2>
            {page && page.items.length > 0 ? (
              page.items.map((l) => <LeadCard key={l.id} lead={l} href={leadHref(l.id)} now={now} />)
            ) : (
              <p className="muted small">{t('growth.leads.empty')}</p>
            )}
            {page?.nextCursor && (
              <Button size="sm" variant="quiet" href={listHref(s)}>
                {t('growth.leads.seeAll', { n: fmt.int(n) })}
              </Button>
            )}
          </section>
        );
      })}
    </div>
  );
}

function LeadList({
  first,
  params,
  leadHref,
}: {
  first: LeadPage;
  params: LeadsParams;
  leadHref: (id: string) => string;
}) {
  const { t } = useApp();
  const fmt = useFmt();
  const { api } = useApi();
  const query = {
    ...(params.owner ? { ownerUserId: params.owner } : {}),
    ...(params.country ? { countryCode: params.country } : {}),
    ...(params.stage ? { stage: params.stage } : {}),
  };
  const paged = usePaged(first, (cursor) =>
    unwrap(api.GET('/founder/leads', { params: { query: { ...query, cursor, limit: 50 } } })),
  );
  return (
    <Card>
      <ActionError error={paged.error} />
      <DataTable<Lead>
        caption={t('growth.leads.title')}
        rows={paged.rows}
        rowKey={(l) => l.id}
        getRowHref={(l) => leadHref(l.id)}
        nextCursor={paged.nextCursor}
        onLoadMore={() => void paged.loadMore()}
        loadingMore={paged.loadingMore}
        empty={<EmptyState size="compact" description={t('growth.leads.empty')} />}
        columns={[
          {
            key: 'lead',
            header: t('growth.leads.clinic'),
            cell: (l) => (
              <span className="founder-cell-stack">
                <strong>{l.clinicName ?? l.name}</strong>
                <span className="muted small">
                  {l.name} · {l.countryCode}
                </span>
              </span>
            ),
          },
          {
            key: 'stage',
            header: t('growth.leads.stage'),
            cell: (l) => (
              <Pill size="sm" tone={STAGE_TONE[l.stage]}>
                {t(`growth.leads.stage.${l.stage}`)}
              </Pill>
            ),
          },
          {
            key: 'owner',
            header: t('growth.leads.owner'),
            hideOnMobile: true,
            cell: (l) => l.ownerName ?? t('growth.leads.unassigned'),
          },
          {
            key: 'source',
            header: t('growth.waitlist.col.source'),
            hideOnMobile: true,
            cell: (l) => t(`growth.leads.source.${l.source}` as 'growth.leads.source.manual'),
          },
          {
            key: 'next',
            header: t('growth.leads.nextAction'),
            hideOnMobile: true,
            cell: (l) =>
              l.nextAction
                ? `${l.nextAction}${l.nextActionDueAt ? ` · ${fmt.date(l.nextActionDueAt)}` : ''}`
                : '—',
          },
          {
            key: 'created',
            header: t('growth.waitlist.col.date'),
            hideOnMobile: true,
            cell: (l) => fmt.date(l.createdAt),
          },
        ]}
      />
    </Card>
  );
}
