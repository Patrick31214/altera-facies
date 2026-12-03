'use client';

import { Button, EmptyState, Pill, Skeleton, Toggle, TopBar } from '@af/ui';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { MarketingTabs, MarketingTopActions, P, useMktFormat } from './shared';
import { segmentHref, type Segment } from './types';
import './marketing.css';

/** The saved audiences (filters, not lists: who matches is computed when counted or sent). */
export function SegmentsList() {
  const { t, can, selection } = useApp();
  const { call } = useApi();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const f = useMktFormat();
  const archived = params.get('arquivados') === '1';
  const [items, setItems] = useState<Segment[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const qs = params.toString() ? `?${params.toString()}` : '';

  const load = useCallback(
    () =>
      call((api) =>
        api.GET('/marketing/segments', {
          params: { query: { archived: archived ? 'true' : undefined, limit: 50 } },
        }),
      ).then(
        (r) => {
          setItems(r.items);
          setCursor(r.nextCursor);
        },
        () => setItems([]),
      ),
    [call, archived],
  );

  const atList = pathname === '/marketing/publicos';
  const loadedOnce = useRef(false);
  useEffect(() => {
    if (!selection.orgId || (!atList && loadedOnce.current)) return;
    loadedOnce.current = true;
    void load();
  }, [load, selection.orgId, atList]);

  const loadMore = async () => {
    if (!cursor) return;
    setMore(true);
    try {
      const r = await call((api) =>
        api.GET('/marketing/segments', {
          params: { query: { archived: archived ? 'true' : undefined, limit: 50, cursor } },
        }),
      );
      setItems((prev) => [...(prev ?? []), ...r.items]);
      setCursor(r.nextCursor);
    } finally {
      setMore(false);
    }
  };

  return (
    <div className="page mkt">
      <TopBar
        title={t('marketing.segments.title')}
        subtitle={t('marketing.segments.subtitle')}
        actions={
          <>
            {can(P.segmentManage) && (
              <Button href="/marketing/publicos/novo" size="sm">
                {t('marketing.segments.new')}
              </Button>
            )}
            <MarketingTopActions />
          </>
        }
      />
      <MarketingTabs current="segments" />
      <label className="mkt-actions">
        <Toggle
          size="sm"
          checked={archived}
          aria-label={t('marketing.showArchived')}
          onCheckedChange={(v) =>
            router.replace(v ? `${pathname}?arquivados=1` : pathname, { scroll: false })
          }
        />
        <span className="mkt-muted">{t('marketing.showArchived')}</span>
      </label>
      {!items ? (
        <Skeleton height={240} />
      ) : items.length === 0 ? (
        <EmptyState
          size="roomy"
          title={archived ? t('marketing.segments.noneArchived') : t('marketing.segments.empty')}
          description={archived ? undefined : t('marketing.segments.emptyHint')}
          action={
            can(P.segmentManage) && !archived ? (
              <Button href="/marketing/publicos/novo" size="sm">
                {t('marketing.segments.new')}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <ul className="mkt-list">
            {items.map((s) => (
              <li key={s.id}>
                <Link href={`${segmentHref(s.id)}${qs}`} className="mkt-row" scroll={false}>
                  <span className="mkt-row__main">
                    <span className="mkt-row__title">{s.name}</span>
                    <span className="mkt-muted">
                      {s.clinicId ? t('marketing.segment.scopeUnit') : t('marketing.segment.scopeOrg')}
                      {s.lastCountedAt &&
                        ` · ${t('marketing.segments.countedOn', { date: f.date(s.lastCountedAt) })}`}
                      {s.campaigns > 0 && ` · ${t('marketing.segments.usedBy', { n: f.num(s.campaigns) })}`}
                    </span>
                  </span>
                  <span className="mkt-row__side">
                    {s.lastCount !== null && (
                      <span className="mkt-muted">
                        {t('marketing.segments.lastCount', { n: f.num(s.lastCount) })}
                      </span>
                    )}
                    {s.archived && (
                      <Pill size="sm" tone="line">
                        {t('marketing.archived')}
                      </Pill>
                    )}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          {cursor && (
            <Button variant="ghost" size="sm" loading={more} onClick={() => void loadMore()}>
              {t('marketing.loadMore')}
            </Button>
          )}
        </>
      )}
    </div>
  );
}
