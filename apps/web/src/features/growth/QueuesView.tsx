'use client';

import { unwrap } from '@af/sdk';
import { Button, Card, DataTable, EmptyState, KpiTile, Pill, Select, Toggle, TopBar, useToast } from '@af/ui';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { FounderTopActions } from '@/components/shell/FounderShell';
import type { MessageKey } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError, useFmt, usePaged } from '../founder/shared';
import type { QueuePage } from '../founder/types';
import '../founder/founder.css';
import './growth.css';

export type QueueName = 'lead_contact' | 'demo_follow_up' | 'trial_follow_up' | 'waitlist_invite' | 'custom';
export interface QueuesParams {
  readonly queue: QueueName | null;
  readonly mine: boolean;
  readonly breached: boolean;
  /** The item a notification pointed to (law 13): highlighted and scrolled into view. */
  readonly item: string | null;
}
type Item = QueuePage['items'][number];

export function QueuesView({ first, params }: { first: QueuePage; params: QueuesParams }) {
  const { t, can } = useApp();
  const fmt = useFmt();
  const toast = useToast();
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const qs = search.toString();
  const { api, call } = useApi();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const query = {
    status: 'open' as const,
    ...(params.queue ? { queue: params.queue } : {}),
    ...(params.mine ? { mine: true } : {}),
    ...(params.breached ? { breached: true } : {}),
  };
  const paged = usePaged(first, (cursor) =>
    unwrap(api.GET('/founder/queues', { params: { query: { ...query, cursor, limit: 50 } } })),
  );
  const go = (changes: Record<string, string | null>) => {
    const sp = new URLSearchParams(search.toString());
    for (const [k, v] of Object.entries(changes)) {
      if (v) sp.set(k, v);
      else sp.delete(k);
    }
    const s = sp.toString();
    router.replace(s ? `${pathname}?${s}` : pathname, { scroll: false });
  };

  useEffect(() => {
    if (params.item) document.getElementById(`item-${params.item}`)?.scrollIntoView({ block: 'center' });
  }, [params.item]);

  const done = async (i: Item) => {
    setBusy(i.id);
    setError(null);
    try {
      await call((a) =>
        a.POST('/founder/queues/{itemId}/done', { params: { path: { itemId: i.id } }, body: {} }),
      );
      toast.success(t('common.saved'));
      router.refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };
  const [now] = useState(() => Date.now());

  return (
    <div className="page">
      <TopBar
        title={t('growth.queues.title')}
        subtitle={t('growth.queues.subtitle')}
        actions={
          <div className="topbar-actions">
            {can('platform.queue.read', { kind: 'platform' }) && (
              <Button variant="ghost" href={`/founder/agentes/filas/prazos${qs ? `?${qs}` : ''}`}>
                {t('growth.queues.settings')}
              </Button>
            )}
            {can('platform.queue.manage', { kind: 'platform' }) && (
              <Button href={`/founder/agentes/filas/novo${qs ? `?${qs}` : ''}`}>{t('growth.queues.new')}</Button>
            )}
            <FounderTopActions />
          </div>
        }
      />
      <div className="founder-kpis">
        <KpiTile label={t('growth.queues.open')} value={fmt.int(first.summary.open)} />
        <KpiTile label={t('growth.queues.breached')} value={fmt.int(first.summary.breached)} />
        <KpiTile label={t('growth.queues.dueToday')} value={fmt.int(first.summary.dueToday)} />
      </div>
      <Card>
        <div className="growth-toolbar">
          <Select
            aria-label={t('growth.queues.col.queue')}
            value={params.queue ?? 'all'}
            onValueChange={(v) => go({ fila: v === 'all' ? null : v, item: null })}
            options={[
              { value: 'all', label: t('growth.queues.allQueues') },
              ...(
                ['lead_contact', 'demo_follow_up', 'trial_follow_up', 'waitlist_invite', 'custom'] as const
              ).map((q) => ({ value: q, label: t(`growth.queues.queue.${q}`) })),
            ]}
          />
          <label className="growth-toggle">
            <Toggle
              checked={params.mine}
              onCheckedChange={(on) => go({ meus: on ? '1' : null, item: null })}
              aria-label={t('growth.leads.mine')}
            />
            <span>{t('growth.leads.mine')}</span>
          </label>
          <label className="growth-toggle">
            <Toggle
              checked={params.breached}
              onCheckedChange={(on) => go({ vencidos: on ? '1' : null, item: null })}
              aria-label={t('growth.queues.breached')}
            />
            <span>{t('growth.queues.breached')}</span>
          </label>
        </div>
        <ActionError error={error ?? paged.error} />
        <DataTable<Item>
          caption={t('growth.queues.title')}
          rows={paged.rows}
          rowKey={(i) => i.id}
          nextCursor={paged.nextCursor}
          onLoadMore={() => void paged.loadMore()}
          loadingMore={paged.loadingMore}
          empty={<EmptyState size="compact" description={t('growth.queues.empty')} />}
          columns={[
            {
              key: 'item',
              header: t('growth.queues.col.item'),
              cell: (i) => (
                <span
                  id={`item-${i.id}`}
                  className="founder-cell-stack growth-queue-row"
                  data-highlight={params.item === i.id ? 'true' : undefined}
                >
                  {i.subjectType === 'lead' && i.subjectId ? (
                    <Button size="sm" variant="quiet" href={`/founder/agentes/leads/${i.subjectId}`}>
                      {i.title}
                    </Button>
                  ) : (
                    <strong>{i.title}</strong>
                  )}
                  {i.escalatedToName && (
                    <span className="muted small">
                      {t('growth.queues.escalatedTo', { name: i.escalatedToName })}
                    </span>
                  )}
                </span>
              ),
            },
            {
              key: 'queue',
              header: t('growth.queues.col.queue'),
              hideOnMobile: true,
              cell: (i) => t(`growth.queues.queue.${i.queue}` as MessageKey),
            },
            {
              key: 'owner',
              header: t('growth.queues.col.owner'),
              hideOnMobile: true,
              cell: (i) => i.assigneeName ?? t('growth.leads.unassigned'),
            },
            {
              key: 'due',
              header: t('growth.queues.col.due'),
              cell: (i) => (
                <Pill
                  size="sm"
                  tone={
                    i.breached || new Date(i.dueAt).getTime() < now ? 'err' : i.warned ? 'warn' : 'neutral'
                  }
                >
                  {fmt.dateTime(i.dueAt)}
                </Pill>
              ),
            },
            {
              key: 'done',
              header: <span className="af-visually-hidden">{t('growth.queues.done')}</span>,
              align: 'end',
              cell: (i) => (
                <Button size="sm" variant="ghost" loading={busy === i.id} onClick={() => void done(i)}>
                  {t('growth.queues.done')}
                </Button>
              ),
            },
          ]}
        />
      </Card>
    </div>
  );
}
