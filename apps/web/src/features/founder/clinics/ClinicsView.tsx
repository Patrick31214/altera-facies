'use client';

import { unwrap } from '@af/sdk';
import { Button, Card, DataTable, EmptyState, Field, Icon, Pill, SearchField, Select, TopBar, type PillTone } from '@af/ui';
import { Plus } from '@phosphor-icons/react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { FounderTopActions } from '@/components/shell/FounderShell';
import type { MessageKey } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError, useFmt, usePaged } from '../shared';
import type { OrganizationPage, OrganizationRow } from '../types';
import '../founder.css';

export type ClinicStatusFilter = 'active' | 'suspended' | 'deleted' | null;

export const SUB_STATUS: Record<string, { tone: PillTone; label: MessageKey }> = {
  trialing: { tone: 'toxin', label: 'founder.sub.status.trialing' },
  active: { tone: 'ok', label: 'founder.sub.status.active' },
  past_due: { tone: 'warn', label: 'founder.sub.status.pastDue' },
  paused: { tone: 'warn', label: 'founder.sub.status.paused' },
  canceled: { tone: 'line', label: 'founder.sub.status.canceled' },
};

/** /founder/clinicas: the subscribing organizations, searchable and filtered in the URL. */
export function ClinicsView({ first, q, status }: { first: OrganizationPage; q: string; status: ClinicStatusFilter }) {
  const { t, can } = useApp();
  const { api } = useApi();
  const fmt = useFmt();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [search, setSearch] = useState(q);
  const paged = usePaged(first, (cursor) =>
    unwrap(api.GET('/founder/organizations', { params: { query: { cursor, limit: 50, ...(q.length >= 2 ? { q } : {}), ...(status ? { status } : {}) } } })),
  );

  const go = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    const s = next.toString();
    router.push(`${pathname}${s ? `?${s}` : ''}`, { scroll: false });
  };

  const statusTone = (o: OrganizationRow): { tone: PillTone; label: MessageKey } =>
    o.deleted
      ? { tone: 'line', label: 'founder.org.status.deleted' }
      : o.status === 'suspended'
        ? { tone: 'err', label: 'founder.org.status.suspended' }
        : { tone: 'ok', label: 'founder.org.status.active' };

  return (
    <div className="page">
      <TopBar
        title={t('founder.clinics.title')}
        subtitle={t('founder.clinics.subtitle')}
        actions={
          <div className="topbar-actions">
            {can('platform.organization.manage', { kind: 'platform' }) && (
              <Button leadingIcon={<Icon icon={Plus} />} href="/founder/clinicas/nova">
                {t('founder.clinics.new')}
              </Button>
            )}
            <FounderTopActions />
          </div>
        }
      />
      <Card>
        <div className="stack">
          <form
            className="founder-toolbar"
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              go({ q: search.trim().length >= 2 ? search.trim() : null });
            }}
          >
            <Field label={t('founder.clinics.search')} hint={t('founder.clinics.searchHint')}>
              <SearchField
                value={search}
                onValueChange={(v) => {
                  setSearch(v);
                  if (v === '' && q) go({ q: null });
                }}
                onSearch={(v) => go({ q: v.trim().length >= 2 ? v.trim() : null })}
                placeholder={t('founder.clinics.searchPlaceholder')}
              />
            </Field>
            <Field label={t('founder.clinics.status')}>
              <Select
                value={status ?? 'all'}
                onValueChange={(v) => go({ status: v === 'all' ? null : v })}
                options={[
                  { value: 'all', label: t('founder.clinics.statusAll') },
                  { value: 'active', label: t('founder.org.status.active') },
                  { value: 'suspended', label: t('founder.org.status.suspended') },
                  { value: 'deleted', label: t('founder.org.status.deleted') },
                ]}
              />
            </Field>
          </form>
          <DataTable
            caption={t('founder.clinics.title')}
            rows={paged.rows}
            rowKey={(o) => o.id}
            nextCursor={paged.nextCursor}
            onLoadMore={() => void paged.loadMore()}
            loadingMore={paged.loadingMore}
            getRowHref={(o) => `/founder/clinicas/${o.id}`}
            empty={<EmptyState size="compact" title={q || status ? t('founder.clinics.noResults') : t('founder.clinics.empty')} />}
            columns={[
              {
                key: 'name',
                header: t('founder.clinics.col.name'),
                cell: (o) => (
                  <span className="founder-cell-stack">
                    <strong>{o.name}</strong>
                    <span className="muted small">{o.slug}</span>
                  </span>
                ),
              },
              { key: 'units', header: t('founder.clinics.col.units'), numeric: true, cell: (o) => fmt.int(o.clinicsCount) },
              { key: 'members', header: t('founder.clinics.col.members'), numeric: true, hideOnMobile: true, cell: (o) => fmt.int(o.membersCount) },
              { key: 'plan', header: t('founder.clinics.col.plan'), cell: (o) => o.planName ?? <span className="muted">{t('founder.clinics.noPlan')}</span> },
              {
                key: 'sub',
                header: t('founder.clinics.col.subscription'),
                cell: (o) => {
                  const s = o.subscriptionStatus ? SUB_STATUS[o.subscriptionStatus] : undefined;
                  return s ? (
                    <Pill size="sm" tone={s.tone}>
                      {t(s.label)}
                    </Pill>
                  ) : (
                    <span className="muted">—</span>
                  );
                },
              },
              {
                key: 'status',
                header: t('founder.clinics.col.status'),
                hideOnMobile: true,
                cell: (o) => {
                  const s = statusTone(o);
                  return (
                    <Pill size="sm" tone={s.tone}>
                      {t(s.label)}
                    </Pill>
                  );
                },
              },
              { key: 'created', header: t('founder.clinics.col.created'), hideOnMobile: true, cell: (o) => fmt.dateMedium(o.createdAt) },
            ]}
          />
          <ActionError error={paged.error} />
        </div>
      </Card>
    </div>
  );
}
