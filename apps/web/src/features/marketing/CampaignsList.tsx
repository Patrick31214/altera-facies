'use client';

import { Button, EmptyState, Pill, Select, Skeleton, Toggle, TopBar } from '@af/ui';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { MarketingTabs, MarketingTopActions, P, useMktFormat } from './shared';
import {
  CAMPAIGN_STATUSES,
  campaignHref,
  STATUS_TONE,
  statusLabel,
  type Campaign,
  type CampaignStatus,
} from './types';
import './marketing.css';

/** One campaign in a list: name, audience, channel, status and the main figure of its stage. */
export function CampaignRow({ c }: { c: Campaign }) {
  const { t } = useApp();
  const f = useMktFormat();
  const params = useSearchParams();
  const qs = params.toString() ? `?${params.toString()}` : '';
  const when = c.completedAt
    ? t('marketing.campaign.completedOn', { date: f.date(c.completedAt) })
    : c.startedAt
      ? t('marketing.campaign.startedOn', { date: f.date(c.startedAt) })
      : c.scheduledAt
        ? t('marketing.campaign.scheduledFor', { date: f.dateTime(c.scheduledAt) })
        : t('marketing.campaign.updatedOn', { date: f.date(c.updatedAt) });
  return (
    <li>
      <Link href={`${campaignHref(c.id)}${qs}`} className="mkt-row" scroll={false}>
        <span className="mkt-row__main">
          <span className="mkt-row__title">{c.name}</span>
          <span className="mkt-muted">
            {t(`marketing.channel.${c.channel}`)} · {c.segmentName} · {when}
          </span>
        </span>
        <span className="mkt-row__side">
          {c.recipientsTotal > 0 && (
            <span className="mkt-muted">
              {t('marketing.campaign.recipientsN', { n: f.num(c.recipientsTotal) })}
            </span>
          )}
          {c.archived ? (
            <Pill size="sm" tone="line">
              {t('marketing.archived')}
            </Pill>
          ) : (
            <Pill size="sm" tone={STATUS_TONE[c.status]}>
              {t(statusLabel(c.status))}
            </Pill>
          )}
        </span>
      </Link>
    </li>
  );
}

function parseStatus(v: string | null): CampaignStatus | undefined {
  return v && (CAMPAIGN_STATUSES as readonly string[]).includes(v) ? (v as CampaignStatus) : undefined;
}

/** Every campaign of the unit, filtered by status in the URL; each opens over this list. */
export function CampaignsList() {
  const { t, can, selection } = useApp();
  const { call } = useApi();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const status = parseStatus(params.get('status'));
  const archived = params.get('arquivadas') === '1';
  const [items, setItems] = useState<Campaign[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [more, setMore] = useState(false);

  const load = useCallback(
    () =>
      call((api) =>
        api.GET('/marketing/campaigns', {
          params: { query: { status, archived: archived ? 'true' : undefined, limit: 30 } },
        }),
      ).then(
        (r) => {
          setItems(r.items);
          setCursor(r.nextCursor);
        },
        () => setItems([]),
      ),
    [call, status, archived],
  );

  const atList = pathname === '/marketing/campanhas';
  const loadedOnce = useRef(false);
  useEffect(() => {
    if (!selection.clinicId || (!atList && loadedOnce.current)) return;
    loadedOnce.current = true;
    void load();
  }, [load, selection.clinicId, atList]);

  const loadMore = async () => {
    if (!cursor) return;
    setMore(true);
    try {
      const r = await call((api) =>
        api.GET('/marketing/campaigns', {
          params: { query: { status, archived: archived ? 'true' : undefined, limit: 30, cursor } },
        }),
      );
      setItems((prev) => [...(prev ?? []), ...r.items]);
      setCursor(r.nextCursor);
    } finally {
      setMore(false);
    }
  };

  const setParam = (key: string, value: string | null) => {
    const p = new URLSearchParams(params.toString());
    if (value) p.set(key, value);
    else p.delete(key);
    router.replace(`${pathname}${p.toString() ? `?${p.toString()}` : ''}`, { scroll: false });
  };

  return (
    <div className="page mkt">
      <TopBar
        title={t('marketing.campaigns.title')}
        subtitle={t('marketing.campaigns.subtitle')}
        actions={
          <>
            {can(P.campaignWrite) && selection.clinicId && (
              <Button href="/marketing/campanhas/nova" size="sm">
                {t('marketing.campaigns.new')}
              </Button>
            )}
            <MarketingTopActions />
          </>
        }
      />
      <MarketingTabs current="campaigns" />
      {!selection.clinicId ? (
        <EmptyState
          size="roomy"
          title={t('messaging.pickUnit.title')}
          description={t('marketing.pickUnit.body')}
        />
      ) : (
        <>
          <div className="mkt-actions">
            <Select
              aria-label={t('marketing.campaigns.filterStatus')}
              size="sm"
              value={status ?? 'all'}
              onValueChange={(v) => setParam('status', v === 'all' ? null : v)}
              options={[
                { value: 'all', label: t('marketing.campaigns.allStatuses') },
                ...CAMPAIGN_STATUSES.map((s) => ({ value: s, label: t(statusLabel(s)) })),
              ]}
            />
            <label className="mkt-actions">
              <Toggle
                size="sm"
                checked={archived}
                onCheckedChange={(v) => setParam('arquivadas', v ? '1' : null)}
                aria-label={t('marketing.showArchived')}
              />
              <span className="mkt-muted">{t('marketing.showArchived')}</span>
            </label>
          </div>
          {!items ? (
            <Skeleton height={240} />
          ) : items.length === 0 ? (
            <EmptyState
              size="roomy"
              title={
                status || archived ? t('marketing.campaigns.noneFiltered') : t('marketing.campaigns.empty')
              }
              description={status || archived ? undefined : t('marketing.campaigns.emptyHint')}
              action={
                can(P.campaignWrite) && !status && !archived ? (
                  <Button href="/marketing/campanhas/nova" size="sm">
                    {t('marketing.campaigns.new')}
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <>
              <ul className="mkt-list">
                {items.map((c) => (
                  <CampaignRow key={c.id} c={c} />
                ))}
              </ul>
              {cursor && (
                <Button variant="ghost" size="sm" loading={more} onClick={() => void loadMore()}>
                  {t('marketing.loadMore')}
                </Button>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
