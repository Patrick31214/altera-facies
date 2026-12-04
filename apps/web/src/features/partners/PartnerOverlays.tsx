'use client';

import { DataTable, EmptyState } from '@af/ui';
import type { MessageKey } from '@/i18n';
import { useApp } from '@/lib/app-context';
import { useFmt } from '../founder/shared';
import { PayoutPill, type LedgerEntry, type Payout } from './shared';
import './partners.css';

export function LedgerTable({ rows, nextCursor, onLoadMore, loadingMore }: { rows: readonly LedgerEntry[]; nextCursor?: string | null; onLoadMore?: () => void; loadingMore?: boolean }) {
  const { t } = useApp();
  const fmt = useFmt();
  return (
    <DataTable
      caption={t('partners.detail.ledger')}
      density="compact"
      rows={rows}
      rowKey={(e) => e.id}
      nextCursor={nextCursor}
      onLoadMore={onLoadMore ? () => onLoadMore() : undefined}
      loadingMore={loadingMore}
      empty={<EmptyState size="compact" title={t('partners.empty')} />}
      columns={[
        { key: 'when', header: t('partners.payouts.col.requested'), cell: (e) => fmt.date(e.createdAt) },
        {
          key: 'kind',
          header: t('partners.rules.kind'),
          cell: (e) => (
            <span className="founder-cell-stack">
              <strong>{t(`partners.entry.${e.kind}` as MessageKey)}</strong>
              <span className="muted small">{[e.organizationName, e.rateBp !== null ? fmt.pct(e.rateBp, 2) : null, e.reason].filter(Boolean).join(' · ')}</span>
            </span>
          ),
        },
        { key: 'available', header: t('partners.detail.available'), hideOnMobile: true, cell: (e) => (e.available ? '✓' : t('partners.entry.availableOn', { date: fmt.date(e.availableAt) })) },
        { key: 'amount', header: t('partners.payouts.col.amount'), numeric: true, cell: (e) => <strong className={e.amountCents < 0 ? 'pt-negative' : undefined}>{fmt.money(e.amountCents, e.currency)}</strong> },
      ]}
    />
  );
}

export function PayoutTable({ rows, hrefOf, nextCursor, onLoadMore, loadingMore, showPartner }: { rows: readonly Payout[]; hrefOf?: (p: Payout) => string; nextCursor?: string | null; onLoadMore?: () => void; loadingMore?: boolean; showPartner?: boolean }) {
  const { t } = useApp();
  const fmt = useFmt();
  return (
    <DataTable
      caption={t('partners.payouts.title')}
      density="compact"
      rows={rows}
      rowKey={(p) => p.id}
      getRowHref={hrefOf}
      nextCursor={nextCursor}
      onLoadMore={onLoadMore ? () => onLoadMore() : undefined}
      loadingMore={loadingMore}
      empty={<EmptyState size="compact" title={t('partners.detail.noPayouts')} />}
      columns={[
        ...(showPartner ? [{ key: 'partner', header: t('partners.payouts.col.partner'), cell: (p: Payout) => <strong>{p.partnerName ?? p.agentName ?? '—'}</strong> }] : []),
        { key: 'when', header: t('partners.payouts.col.requested'), cell: (p) => fmt.date(p.requestedAt) },
        { key: 'dest', header: t('partners.payouts.col.destination'), hideOnMobile: true, cell: (p) => p.destinationHint ?? p.provider },
        { key: 'status', header: t('partners.col.status'), cell: (p) => <PayoutPill status={p.status} /> },
        { key: 'amount', header: t('partners.payouts.col.amount'), numeric: true, cell: (p) => <strong>{fmt.money(p.amountCents, p.currency)}</strong> },
      ]}
    />
  );
}
