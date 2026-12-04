'use client';

import { ApiError, unwrap } from '@af/sdk';
import { Button, Card, DataTable, EmptyState, Field, Icon, IconButton, Pill, ProgressBar, Select, TopBar, Tooltip, useToast } from '@af/ui';
import { ArrowCounterClockwise, PencilSimple, Plus, Trash } from '@af/ui/icons';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { FounderTopActions } from '@/components/shell/FounderShell';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError, useFmt, usePaged } from '../shared';
import { ReasonModal } from '../ReasonModal';
import type { LedgerPage, SpendLimit, SpendSummary, UsageMeter } from '../types';
import { KillSwitchButton } from './KillSwitchButton';
import { METER_KEYS, meterLabel, pricePer } from './meters';
import '../founder.css';

export interface SpendViewProps {
  summary: SpendSummary;
  meters: readonly UsageMeter[] | null;
  ledger: LedgerPage;
  orgNames: Record<string, string>;
  filters: { organizationId: string | null; meterKey: string | null };
}

/** /founder/gastos: kill switch, usage prices, counters, limits, top spenders and the spend ledger (law 15). */
export function SpendView({ summary, meters, ledger, orgNames, filters }: SpendViewProps) {
  const { t, can } = useApp();
  const fmt = useFmt();
  const ks = summary.killSwitch;
  return (
    <div className="page">
      <TopBar title={t('founder.spend.title')} subtitle={t('founder.overview.nothingStartsAlone')} actions={<FounderTopActions />} />

      <Card
        id="kill-switch"
        eyebrow={t('founder.spend.killSwitch')}
        actions={can('platform.kill_switch.manage', { kind: 'platform' }) ? <KillSwitchButton active={ks.active} /> : undefined}
      >
        {ks.active ? (
          <div className="founder-paused" role="status">
            <strong>{t('founder.spend.pausedPill')}</strong>
            <p className="small">{t('founder.spend.pausedReason', { reason: ks.reason ?? '—' })}</p>
            {ks.activatedAt && <p className="small">{t('founder.spend.pausedSince', { date: fmt.dateTime(ks.activatedAt) })}</p>}
          </div>
        ) : (
          <p className="small">{t('founder.spend.running')}</p>
        )}
      </Card>

      <div className="page-split founder-align-start">
        <Counters summary={summary} />
        <TopAndPaused summary={summary} />
      </div>

      <Limits limits={summary.limits} orgNames={orgNames} />
      {meters && <Prices meters={meters} />}
      <Ledger first={ledger} orgNames={orgNames} filters={filters} />
    </div>
  );
}

function Counters({ summary }: { summary: SpendSummary }) {
  const { t } = useApp();
  const fmt = useFmt();
  const keys = ['*', ...METER_KEYS];
  const rows = keys.map((k) => ({
    key: k,
    day: summary.counters.find((c) => c.meterKey === k && c.period === 'day'),
    month: summary.counters.find((c) => c.meterKey === k && c.period === 'month'),
  }));
  return (
    <Card id="consumo" eyebrow={t('founder.spend.counters')}>
      <DataTable
        caption={t('founder.spend.counters')}
        density="compact"
        rows={rows}
        rowKey={(r) => r.key}
        columns={[
          { key: 'meter', header: t('founder.spend.col.meter'), cell: (r) => (r.key === '*' ? <strong>{meterLabel(t, r.key)}</strong> : meterLabel(t, r.key)) },
          { key: 'dayQty', header: t('founder.spend.col.todayQty'), numeric: true, hideOnMobile: true, cell: (r) => fmt.int(r.day?.quantity ?? 0) },
          { key: 'dayCost', header: t('founder.spend.col.todayCost'), numeric: true, cell: (r) => fmt.money(r.day?.costCents ?? 0) },
          { key: 'monthQty', header: t('founder.spend.col.monthQty'), numeric: true, hideOnMobile: true, cell: (r) => fmt.int(r.month?.quantity ?? 0) },
          { key: 'monthCost', header: t('founder.spend.col.monthCost'), numeric: true, cell: (r) => fmt.money(r.month?.costCents ?? 0) },
          { key: 'monthAmount', header: t('founder.spend.col.monthCharged'), numeric: true, cell: (r) => fmt.money(r.month?.amountCents ?? 0) },
        ]}
      />
    </Card>
  );
}

function TopAndPaused({ summary }: { summary: SpendSummary }) {
  const { t } = useApp();
  const fmt = useFmt();
  return (
    <div className="stack">
      <Card id="top" eyebrow={t('founder.spend.top')}>
        {summary.topOrganizations.length === 0 ? (
          <p className="muted small">{t('founder.spend.topEmpty')}</p>
        ) : (
          <ul className="founder-now__list">
            {summary.topOrganizations.map((o) => (
              <li key={o.organizationId}>
                <Link className="founder-now__item" href={`/founder/clinicas/${o.organizationId}#gastos`}>
                  <span>{o.organizationName}</span>
                  <span className="af-num small">
                    {t('founder.spend.topLine', { cost: fmt.money(o.costCents), charged: fmt.money(o.amountCents) })}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card id="pausadas" eyebrow={t('founder.spend.pausedOrgs')}>
        {summary.pausedOrganizations.length === 0 ? (
          <p className="muted small">{t('founder.spend.pausedOrgsEmpty')}</p>
        ) : (
          <ul className="founder-now__list">
            {summary.pausedOrganizations.map((o) => (
              <li key={o.organizationId}>
                <Link className="founder-now__item" href={`/founder/clinicas/${o.organizationId}#gastos`}>
                  <span>
                    <strong>{o.organizationName}</strong> · {o.reason}
                  </span>
                  <span className="muted small">{fmt.dateMedium(o.activatedAt)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

export function limitEditHref(l: Pick<SpendLimit, 'scopeType' | 'organizationId' | 'meterKey' | 'period' | 'measure' | 'limitCents' | 'alertAtPct'>): string {
  const q = new URLSearchParams({
    escopo: l.scopeType,
    medidor: l.meterKey,
    periodo: l.period,
    medida: l.measure,
    valor: String(l.limitCents),
    alerta: String(l.alertAtPct),
  });
  if (l.organizationId) q.set('org', l.organizationId);
  return `/founder/gastos/limites/novo?${q.toString()}`;
}

function Limits({ limits, orgNames }: { limits: readonly SpendLimit[]; orgNames: Record<string, string> }) {
  const { t, can } = useApp();
  const { call } = useApi();
  const router = useRouter();
  const toast = useToast();
  const fmt = useFmt();
  const manage = can('platform.spend_limit.manage', { kind: 'platform' });
  const [deleting, setDeleting] = useState<SpendLimit | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [restoring, setRestoring] = useState<string | null>(null);
  const active = limits.filter((l) => !l.deleted);
  const trashed = limits.filter((l) => l.deleted);
  const describe = (l: SpendLimit) =>
    [
      l.scopeType === 'platform' ? t('founder.spend.scopePlatform') : l.organizationId ? (orgNames[l.organizationId] ?? t('founder.spend.scopeOrganization')) : t('founder.spend.scopeOrganization'),
      meterLabel(t, l.meterKey),
      l.period === 'day' ? t('founder.spend.perDay') : t('founder.spend.perMonth'),
      l.measure === 'cost' ? t('founder.spend.measureCost') : t('founder.spend.measureAmount'),
      fmt.money(l.limitCents),
    ].join(' · ');

  const restore = async (id: string) => {
    setRestoring(id);
    setError(null);
    try {
      await call((api) => api.POST('/founder/spend/limits/{limitId}/restore', { params: { path: { limitId: id } }, body: {} }));
      toast.success(t('founder.spend.limitRestored'));
      router.refresh();
    } catch (e) {
      // Restoring a limit while another one with the same scope, meter, period and measure is active is refused.
      setError(e instanceof ApiError && e.code === 'already_exists' ? new Error(t('founder.spend.limitClash')) : e);
    } finally {
      setRestoring(null);
    }
  };

  return (
    <Card
      id="limites"
      eyebrow={t('founder.spend.limits')}
      actions={
        manage ? (
          <Button size="sm" leadingIcon={<Icon icon={Plus} />} href="/founder/gastos/limites/novo">
            {t('founder.spend.newLimit')}
          </Button>
        ) : undefined
      }
    >
      <DataTable
        caption={t('founder.spend.limits')}
        rows={active}
        rowKey={(l) => l.id}
        empty={<EmptyState size="compact" title={t('founder.spend.limitsEmpty')} />}
        columns={[
          {
            key: 'scope',
            header: t('founder.spend.col.scope'),
            cell: (l) =>
              l.scopeType === 'platform' ? (
                t('founder.spend.scopePlatform')
              ) : l.organizationId ? (
                <Link className="founder-link" href={`/founder/clinicas/${l.organizationId}#gastos`}>
                  {orgNames[l.organizationId] ?? t('founder.spend.scopeOrganization')}
                </Link>
              ) : (
                t('founder.spend.scopeOrganization')
              ),
          },
          { key: 'meter', header: t('founder.spend.col.meter'), cell: (l) => meterLabel(t, l.meterKey) },
          { key: 'period', header: t('founder.spend.col.period'), cell: (l) => (l.period === 'day' ? t('founder.spend.perDay') : t('founder.spend.perMonth')) },
          { key: 'measure', header: t('founder.spend.col.measure'), hideOnMobile: true, cell: (l) => (l.measure === 'cost' ? t('founder.spend.measureCost') : t('founder.spend.measureAmount')) },
          {
            key: 'used',
            header: t('founder.spend.col.used'),
            cell: (l) => {
              const ratio = l.limitCents > 0 ? l.usedCents / l.limitCents : 1;
              return (
                <span className="founder-cell-stack">
                  <span className="af-num small">{t('founder.spend.usedOf', { used: fmt.money(l.usedCents), limit: fmt.money(l.limitCents) })}</span>
                  <ProgressBar
                    value={l.usedCents}
                    max={l.limitCents}
                    size="sm"
                    tone={ratio >= 1 ? 'danger' : ratio * 100 >= l.alertAtPct ? 'warn' : 'pearl'}
                    aria-label={t('founder.spend.usedOf', { used: fmt.money(l.usedCents), limit: fmt.money(l.limitCents) })}
                  />
                </span>
              );
            },
          },
          { key: 'alert', header: t('founder.spend.col.alert'), numeric: true, hideOnMobile: true, cell: (l) => `${fmt.int(l.alertAtPct)}%` },
          {
            key: 'actions',
            header: <span className="visually-hidden">{t('founder.actions')}</span>,
            align: 'end',
            cell: (l) =>
              manage ? (
                <span className="founder-cell-actions">
                  <Tooltip content={t('founder.spend.replaceLimit')}>
                    <IconButton icon={<Icon icon={PencilSimple} />} size="sm" aria-label={t('founder.spend.replaceLimit')} onClick={() => router.push(limitEditHref(l), { scroll: false })} />
                  </Tooltip>
                  <Tooltip content={t('common.delete')}>
                    <IconButton icon={<Icon icon={Trash} />} size="sm" aria-label={t('founder.spend.deleteLimit')} onClick={() => setDeleting(l)} />
                  </Tooltip>
                </span>
              ) : null,
          },
        ]}
      />
      {error instanceof Error && !(error instanceof ApiError) ? (
        <p role="alert" className="af-error-text">
          {error.message}
        </p>
      ) : (
        <ActionError error={error} />
      )}
      {trashed.length > 0 && (
        <details id="limites-lixeira" className="founder-trash">
          <summary className="small">{t('founder.spend.limitsTrash', { count: trashed.length })}</summary>
          <p className="muted small">{t('common.trashNote')}</p>
          <ul className="founder-now__list">
            {trashed.map((l) => (
              <li key={l.id} className="founder-trash__item">
                <span className="small">{describe(l)}</span>
                {manage && (
                  <Button size="sm" variant="ghost" leadingIcon={<Icon icon={ArrowCounterClockwise} />} loading={restoring === l.id} onClick={() => void restore(l.id)}>
                    {t('common.restore')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      <ReasonModal
        open={deleting !== null}
        onOpenChange={(o) => {
          if (!o) setDeleting(null);
        }}
        danger
        title={t('founder.spend.deleteLimitTitle')}
        description={t('founder.spend.deleteLimitBody')}
        confirmLabel={t('common.delete')}
        onConfirm={async (reason) => {
          if (!deleting) return;
          const id = deleting.id;
          await call((api) => api.POST('/founder/spend/limits/{limitId}/delete', { params: { path: { limitId: id } }, body: { reason } }));
          toast.success(t('founder.spend.limitDeleted'), {
            duration: 10_000,
            action: { label: t('common.restore'), altText: t('founder.spend.restoreLimit'), onClick: () => void restore(id) },
          });
          router.refresh();
        }}
      />
    </Card>
  );
}

function Prices({ meters }: { meters: readonly UsageMeter[] }) {
  const { t } = useApp();
  const fmt = useFmt();
  return (
    <Card id="precos" eyebrow={t('founder.spend.prices')}>
      <DataTable
        caption={t('founder.spend.prices')}
        rows={meters}
        rowKey={(m) => m.key}
        getRowHref={(m) => `/founder/gastos/precos/${m.key}`}
        columns={[
          { key: 'meter', header: t('founder.spend.col.meter'), cell: (m) => meterLabel(t, m.key) },
          {
            key: 'price',
            header: t('founder.spend.col.price'),
            numeric: true,
            cell: (m) => (m.current ? pricePer(t, m.key, fmt.money(m.current.unitPriceCents, m.current.currency), m.current.perQuantity, fmt.int(m.current.perQuantity)) : <Pill size="sm" tone="warn">{t('founder.spend.noPrice')}</Pill>),
          },
          { key: 'cost', header: t('founder.spend.col.cost'), numeric: true, cell: (m) => (m.current ? fmt.money(m.current.unitCostCents, m.current.currency) : '—') },
          {
            key: 'margin',
            header: t('founder.spend.col.margin'),
            numeric: true,
            hideOnMobile: true,
            cell: (m) =>
              m.current && m.current.unitPriceCents > 0 ? fmt.pct(Math.round(((m.current.unitPriceCents - m.current.unitCostCents) * 10_000) / m.current.unitPriceCents), 0) : '—',
          },
          { key: 'since', header: t('founder.spend.col.since'), hideOnMobile: true, cell: (m) => (m.current ? fmt.dateMedium(m.current.effectiveFrom) : '—') },
          { key: 'versions', header: t('founder.spend.col.versions'), numeric: true, hideOnMobile: true, cell: (m) => fmt.int(m.history.length) },
        ]}
      />
    </Card>
  );
}

function Ledger({ first, orgNames, filters }: { first: LedgerPage; orgNames: Record<string, string>; filters: SpendViewProps['filters'] }) {
  const { t } = useApp();
  const { api } = useApi();
  const fmt = useFmt();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const paged = usePaged(first, (cursor) =>
    unwrap(
      api.GET('/founder/spend/ledger', {
        params: { query: { cursor, limit: 50, ...(filters.organizationId ? { organizationId: filters.organizationId } : {}), ...(filters.meterKey ? { meterKey: filters.meterKey } : {}) } },
      }),
    ),
  );
  const go = (k: string, v: string | null) => {
    const next = new URLSearchParams(params.toString());
    if (v) next.set(k, v);
    else next.delete(k);
    const s = next.toString();
    router.push(`${pathname}${s ? `?${s}` : ''}#livro`, { scroll: false });
  };
  const orgOptions = Object.entries(orgNames)
    .sort((a, b) => a[1].localeCompare(b[1]))
    .map(([id, name]) => ({ value: id, label: name }));

  return (
    <Card id="livro" eyebrow={t('founder.spend.ledger')}>
      <div className="stack">
        <div className="founder-toolbar">
          <Field label={t('founder.spend.filterOrg')}>
            <Select value={filters.organizationId ?? 'all'} onValueChange={(v) => go('org', v === 'all' ? null : v)} options={[{ value: 'all', label: t('founder.spend.allOrgs') }, ...orgOptions]} />
          </Field>
          <Field label={t('founder.spend.filterMeter')}>
            <Select
              value={filters.meterKey ?? 'all'}
              onValueChange={(v) => go('medidor', v === 'all' ? null : v)}
              options={[{ value: 'all', label: t('founder.meter.all') }, ...METER_KEYS.map((k) => ({ value: k, label: meterLabel(t, k) }))]}
            />
          </Field>
        </div>
        <DataTable
          caption={t('founder.spend.ledger')}
          rows={paged.rows}
          rowKey={(r) => r.id}
          nextCursor={paged.nextCursor}
          onLoadMore={() => void paged.loadMore()}
          loadingMore={paged.loadingMore}
          empty={<EmptyState size="compact" title={t('founder.spend.ledgerEmpty')} />}
          columns={[
            { key: 'when', header: t('founder.spend.col.when'), cell: (r) => fmt.dateTime(r.occurredAt) },
            {
              key: 'org',
              header: t('founder.spend.col.org'),
              cell: (r) =>
                r.organizationId ? (
                  <Link className="founder-link" href={`/founder/clinicas/${r.organizationId}#gastos`}>
                    {r.organizationName ?? orgNames[r.organizationId] ?? '—'}
                  </Link>
                ) : (
                  t('founder.spend.scopePlatform')
                ),
            },
            { key: 'meter', header: t('founder.spend.col.meter'), cell: (r) => meterLabel(t, r.meterKey) },
            { key: 'qty', header: t('founder.spend.col.qty'), numeric: true, cell: (r) => fmt.int(r.quantity) },
            { key: 'cost', header: t('founder.spend.col.cost'), numeric: true, cell: (r) => fmt.money(r.costCents, r.currency) },
            { key: 'amount', header: t('founder.spend.col.charged'), numeric: true, cell: (r) => fmt.money(r.amountCents, r.currency) },
            { key: 'source', header: t('founder.spend.col.source'), hideOnMobile: true, cell: (r) => <span className="founder-mono">{r.sourceType}</span> },
          ]}
        />
        <ActionError error={paged.error} />
      </div>
    </Card>
  );
}
