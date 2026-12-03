'use client';

import { Button, DataTable, EmptyState, Pill, useToast } from '@af/ui';
import { Sparkle } from '@af/ui/icons';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { failure } from './errors';
import { instant, money } from './format';
import { usePaged } from './hooks';
import { HREF, withQuery, type SuggestionSummary } from './types';

const TONE = { open: 'warn', ordered: 'ok', dismissed: 'line' } as const;

/**
 * Purchase suggestions: computed on request by the deterministic engine (minimums, reorder points,
 * consumption forecast, expiry, hyaluronidase safety, what is already on order). Generating one
 * opens it; nothing is ordered until a person confirms its lines.
 */
export function SuggestionsTab({
  atHome,
  timeZone,
  query,
}: {
  atHome: boolean;
  timeZone: string | undefined;
  query: string;
}) {
  const { t, can, locale } = useApp();
  const { call } = useApi();
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const list = usePaged<SuggestionSummary>('suggestions', atHome, (cursor) =>
    call((api) =>
      api.GET('/purchasing/suggestions', { params: { query: { limit: 30, ...(cursor ? { cursor } : {}) } } }),
    ),
  );
  const generate = async () => {
    setBusy(true);
    try {
      const s = await call((api) => api.POST('/purchasing/suggestions', { body: {} }));
      router.push(withQuery(HREF.suggestion(s.id), query), { scroll: false });
    } catch (err) {
      toast.error(failure(t, err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="stock-section" aria-label={t('stock.tab.sugestoes')}>
      <div className="stock-toolbar">
        <p className="small muted stock-toolbar__grow">{t('purchasing.suggestion.intro')}</p>
        {can('purchasing.suggestion.generate') && (
          <Button
            size="sm"
            loading={busy}
            onClick={() => void generate()}
            leadingIcon={<Sparkle aria-hidden="true" />}
          >
            {t('purchasing.suggestion.generate')}
          </Button>
        )}
      </div>
      <DataTable
        caption={t('stock.tab.sugestoes')}
        rows={list.rows ?? []}
        loading={list.rows === null && !list.failed}
        rowKey={(s) => s.id}
        getRowHref={(s) => withQuery(HREF.suggestion(s.id), query)}
        nextCursor={list.cursor}
        onLoadMore={() => void list.more()}
        loadingMore={list.loadingMore}
        empty={
          <EmptyState
            size="compact"
            title={list.failed ? t('stock.loadFailed') : t('purchasing.suggestion.empty')}
            description={list.failed ? undefined : t('purchasing.suggestion.emptyHint')}
          />
        }
        columns={[
          {
            key: 'at',
            header: t('purchasing.col.generatedAt'),
            cell: (s) => (
              <span className="stock-cell">
                <strong>{instant(s.generatedAt, locale, timeZone)}</strong>
                {s.generatedBy && <span className="small muted">{s.generatedBy.name}</span>}
              </span>
            ),
          },
          {
            key: 'lines',
            header: t('purchasing.col.items'),
            numeric: true,
            cell: (s) =>
              t('purchasing.suggestion.linesPackages', { lines: s.lineCount, packages: s.packages }),
          },
          {
            key: 'total',
            header: t('purchasing.col.total'),
            numeric: true,
            hideOnMobile: true,
            cell: (s) => (s.totals.length ? s.totals.map((m) => money(m, locale)).join(' + ') : '—'),
          },
          {
            key: 'status',
            header: t('stock.col.status'),
            cell: (s) => (
              <span className="stock-pills">
                <Pill size="sm" tone={TONE[s.status]}>
                  {t(`purchasing.suggestion.status.${s.status}`)}
                </Pill>
                {s.aiStatus === 'done' && (
                  <Pill size="sm" tone="neutral">
                    {t('purchasing.suggestion.aiDone')}
                  </Pill>
                )}
              </span>
            ),
          },
        ]}
      />
    </section>
  );
}
