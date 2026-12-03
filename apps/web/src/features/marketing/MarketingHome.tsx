'use client';

import { ApiError } from '@af/sdk';
import { Button, Card, EmptyState, Icon, Pill, Skeleton, TopBar, useToast } from '@af/ui';
import { ChartLineUp, Sparkle } from '@af/ui/icons';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { MessageKey, TFunction, TParams } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { CampaignRow } from './CampaignsList';
import {
  errorText,
  evidenceValue,
  MarketingTabs,
  MarketingTopActions,
  P,
  useAtPath,
  useMktFormat,
  type MktFormat,
} from './shared';
import type { AiCost, Campaign, Insight } from './types';
import './marketing.css';

interface NarrativeRun {
  id: string;
  status: 'completed' | 'failed';
  errorCode: string | null;
  costCents: number;
  currency: string;
  createdAt: string;
  narrative: { headline: string; summary: string; priorities: { insightKey: string; why: string }[] } | null;
}

/**
 * Business AI (screen "Marketing"): what the clinic's own data says today. Every insight is computed
 * by a deterministic detector and shows its evidence and the exact place to act (law 13). The AI
 * explanation is optional, asked for by a person after seeing its maximum cost (law 15).
 * `?insight=<key>` (from the Daily Briefing) scrolls to and highlights that card.
 */
export function MarketingHome() {
  const { t, can, selection } = useApp();
  const { call } = useApi();
  const params = useSearchParams();
  const focus = params.get('insight');
  const [insights, setInsights] = useState<Insight[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [campaigns, setCampaigns] = useState<Campaign[] | null>(null);
  const atHome = useAtPath('/marketing');
  const readInsights = can(P.insightRead);
  const readCampaigns = can(P.campaignRead);

  const load = useCallback(async () => {
    setFailed(false);
    const [i, c] = await Promise.allSettled([
      readInsights ? call((api) => api.GET('/marketing/insights')) : Promise.resolve(null),
      readCampaigns
        ? call((api) => api.GET('/marketing/campaigns', { params: { query: { limit: 5 } } }))
        : Promise.resolve(null),
    ]);
    if (i.status === 'fulfilled') setInsights(i.value?.items ?? []);
    else setFailed(true);
    setCampaigns(c.status === 'fulfilled' ? (c.value?.items ?? []) : []);
  }, [call, readInsights, readCampaigns]);

  const loadedOnce = useRef(false);
  useEffect(() => {
    if (!selection.clinicId || (!atHome && loadedOnce.current)) return;
    loadedOnce.current = true;
    void load();
  }, [load, selection.clinicId, atHome]);

  useEffect(() => {
    if (insights && focus) document.getElementById(`insight-${focus}`)?.scrollIntoView({ block: 'center' });
  }, [insights, focus]);

  if (!selection.clinicId) {
    return (
      <div className="page">
        <TopBar title={t('marketing.title')} actions={<MarketingTopActions />} />
        <EmptyState
          size="roomy"
          title={t('messaging.pickUnit.title')}
          description={t('marketing.pickUnit.body')}
        />
      </div>
    );
  }

  return (
    <div className="page mkt">
      <TopBar
        title={t('marketing.title')}
        subtitle={t('marketing.subtitle')}
        actions={<MarketingTopActions />}
      />
      <MarketingTabs current="insights" />

      {!readInsights ? (
        <EmptyState
          size="roomy"
          title={t('marketing.insights.deniedTitle')}
          description={t('marketing.insights.denied')}
        />
      ) : (
        <>
          <NarrativeCard canAsk={can(P.ai)} />
          <section aria-labelledby="mkt-insights-title" className="mkt">
            <h2 id="mkt-insights-title" className="visually-hidden">
              {t('marketing.insights.title')}
            </h2>
            {failed ? (
              <EmptyState
                title={t('marketing.insights.failed')}
                action={
                  <Button variant="ghost" size="sm" onClick={() => void load()}>
                    {t('common.retry')}
                  </Button>
                }
              />
            ) : !insights ? (
              <div className="mkt-grid">
                <Skeleton height={200} />
                <Skeleton height={200} />
                <Skeleton height={200} />
              </div>
            ) : (
              <div className="mkt-grid">
                {insights.map((i) => (
                  <InsightCard
                    key={i.key}
                    insight={i}
                    focus={focus === i.key}
                    canManage={can(P.insightManage)}
                    onChanged={load}
                  />
                ))}
              </div>
            )}
          </section>
        </>
      )}

      {readCampaigns && (
        <Card
          eyebrow={t('marketing.campaigns.recent')}
          icon={<Icon icon={ChartLineUp} />}
          actions={
            <Button href="/marketing/campanhas" variant="quiet" size="sm">
              {t('marketing.campaigns.all')}
            </Button>
          }
        >
          {!campaigns ? (
            <Skeleton height={80} />
          ) : campaigns.length === 0 ? (
            <EmptyState
              title={t('marketing.campaigns.empty')}
              description={t('marketing.campaigns.emptyHint')}
              action={
                can(P.campaignWrite) ? (
                  <Button href="/marketing/campanhas/nova" size="sm">
                    {t('marketing.campaigns.new')}
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <ul className="mkt-list">
              {campaigns.map((c) => (
                <CampaignRow key={c.id} c={c} />
              ))}
            </ul>
          )}
        </Card>
      )}
    </div>
  );
}

const CATEGORY = (t: TFunction, c: string | number | undefined) =>
  typeof c === 'string' ? t(`marketing.category.${c}` as MessageKey) : '';

/** The sentence of one insight: its catalog text with the figures formatted. */
export function insightText(i: Insight, t: TFunction, f: MktFormat): { title: string; text: string } {
  const p = i.params;
  const n = (k: string) => {
    const v = p[k];
    return typeof v === 'number' ? v : 0;
  };
  const params: TParams = {
    count: f.num(n('count')),
    every: f.num(n('every')),
    rate: f.pct(n('rate')),
    previous: f.pct(n('previous')),
    total: f.num(n('total')),
    idle: f.pct(n('idle')),
    hours: f.num(n('hours')),
    date: typeof p.date === 'string' && p.date ? f.day(p.date) : '',
    top: typeof p.top === 'string' ? p.top : '',
    category: CATEGORY(t, p.category),
  };
  const variant = (() => {
    switch (i.kind) {
      case 'maintenance_due':
      case 'churn_risk':
      case 'top_procedures':
        return n('count') > 0 ? 'some' : 'none';
      case 'returning_rate':
      case 'no_show_trend':
        return p.trend === 'empty' ? 'none' : String(p.trend);
      case 'idle_capacity':
        return p.state === 'no_hours' ? 'noHours' : p.date ? 'some' : 'none';
    }
  })();
  return {
    title: t(`marketing.insight.${i.kind}.title` as MessageKey, params),
    text: t(`marketing.insight.${i.kind}.${variant}` as MessageKey, params),
  };
}

function InsightCard({
  insight: i,
  focus,
  canManage,
  onChanged,
}: {
  insight: Insight;
  focus: boolean;
  canManage: boolean;
  onChanged: () => Promise<void>;
}) {
  const { t } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const f = useMktFormat();
  const [busy, setBusy] = useState(false);
  const { title, text } = insightText(i, t, f);

  const act = async (fn: () => Promise<unknown>, message: string) => {
    setBusy(true);
    try {
      await fn();
      toast.success(message);
      await onChanged();
    } catch (e) {
      toast.error(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      as="article"
      id={`insight-${i.key}`}
      className="mkt-insight"
      data-severity={i.severity}
      data-focus={focus || undefined}
      data-snoozed={i.snoozedUntil ? true : undefined}
      eyebrow={title}
      actions={
        i.snoozedUntil ? (
          <Pill size="sm" tone="line">
            {t('marketing.insight.snoozedUntil', { date: f.date(i.snoozedUntil) })}
          </Pill>
        ) : i.severity === 'attention' ? (
          <Pill size="sm" tone="warn" dot>
            {t('marketing.insight.attention')}
          </Pill>
        ) : undefined
      }
    >
      <p className="mkt-insight__text">{text}</p>
      {i.evidence.length > 0 && (
        <dl className="mkt-evidence" aria-label={t('marketing.insight.evidence')}>
          {i.evidence.map((e) => (
            <div key={e.key}>
              <dt>{t(`marketing.evidence.${e.key}` as MessageKey)}</dt>
              <dd>{evidenceValue(f, t, e)}</dd>
            </div>
          ))}
        </dl>
      )}
      {i.items.length > 0 && (
        <ul className="mkt-list" aria-label={t('marketing.insight.top_procedures.title')}>
          {i.items.map((x) => (
            <li key={x.href}>
              <Link href={x.href} className="mkt-row">
                <span className="mkt-row__main">
                  <span className="mkt-row__title">{x.label}</span>
                  <span className="mkt-muted">
                    {x.amountCents !== undefined && x.currency
                      ? t('marketing.insight.sessionsRevenue', {
                          n: f.num(x.value),
                          amount: f.money(x.amountCents, x.currency),
                        })
                      : t('marketing.insight.sessions', { n: f.num(x.value) })}
                  </span>
                </span>
                <span className="mkt-muted">{t('marketing.action.create_segment')}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {i.kind === 'top_procedures' && i.items.some((x) => x.amountCents !== undefined) && (
        <p className="mkt-muted">{t('marketing.insight.revenueEstimated')}</p>
      )}
      <div className="mkt-actions">
        {i.action && (
          <Button href={i.action.href} size="sm" variant={i.severity === 'attention' ? 'primary' : 'ghost'}>
            {t(`marketing.action.${i.action.kind}`)}
          </Button>
        )}
        {canManage &&
          (i.snoozedUntil ? (
            <Button
              size="sm"
              variant="quiet"
              loading={busy}
              onClick={() =>
                void act(
                  () =>
                    call((api) =>
                      api.POST('/marketing/insights/{key}/restore', {
                        params: { path: { key: i.key } },
                        body: {},
                      }),
                    ),
                  t('marketing.insight.restored'),
                )
              }
            >
              {t('marketing.insight.restore')}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="quiet"
              loading={busy}
              onClick={() =>
                void act(
                  () =>
                    call((api) =>
                      api.POST('/marketing/insights/{key}/snooze', {
                        params: { path: { key: i.key } },
                        body: { days: 7 },
                      }),
                    ),
                  t('marketing.insight.snoozed'),
                )
              }
            >
              {t('marketing.insight.snooze')}
            </Button>
          ))}
      </div>
    </Card>
  );
}

/** The AI explanation: the latest one, and a new one only after the person accepts its maximum cost. */
function NarrativeCard({ canAsk }: { canAsk: boolean }) {
  const { t } = useApp();
  const { call } = useApi();
  const toast = useToast();
  const f = useMktFormat();
  const [run, setRun] = useState<NarrativeRun | null | undefined>(undefined);
  const [cost, setCost] = useState<AiCost | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    call((api) => api.GET('/marketing/insights/narrative')).then(
      (r) => setRun(r.run),
      () => setRun(null),
    );
  }, [call]);

  const ask = async () => {
    setBusy(true);
    try {
      setCost(await call((api) => api.GET('/marketing/insights/narrative/estimate')));
    } catch (e) {
      toast.error(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    if (!cost) return;
    setBusy(true);
    try {
      const r = await call((api) =>
        api.POST('/marketing/insights/narrative', { body: { acceptedMaxCents: cost.maxAmountCents } }),
      );
      setCost(null);
      if (r.status === 'completed') {
        setRun(r);
        toast.success(t('marketing.narrative.done'));
      } else
        toast.error(t(r.errorCode === 'ai_unavailable' ? 'marketing.ai.unavailable' : 'marketing.ai.failed'));
    } catch (e) {
      if (e instanceof ApiError && e.code === 'conflict' && e.details.reason === 'estimate_changed') {
        setCost({
          ...cost,
          maxAmountCents: Number(e.details.maxAmountCents),
          currency: String(e.details.currency),
        });
        toast.error(t('marketing.err.estimate_changed'));
      } else toast.error(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };

  const narrative = run?.narrative ?? null;
  if (run === undefined) return <Skeleton height={90} />;
  if (!narrative && !canAsk) return null;

  return (
    <Card
      eyebrow={t('marketing.narrative.title')}
      icon={<Icon icon={Sparkle} />}
      actions={
        canAsk && !cost ? (
          <Button size="sm" variant="nacre" loading={busy} onClick={() => void ask()}>
            {narrative ? t('marketing.narrative.again') : t('marketing.narrative.ask')}
          </Button>
        ) : undefined
      }
    >
      <div className="mkt-narrative" aria-live="polite">
        {cost && (
          <AiCostConfirm
            cost={cost}
            f={f}
            busy={busy}
            onConfirm={() => void confirm()}
            onCancel={() => setCost(null)}
          />
        )}
        {narrative ? (
          <>
            <p className="mkt-narrative__headline">{narrative.headline}</p>
            <p className="mkt-insight__text">{narrative.summary}</p>
            {narrative.priorities.length > 0 && (
              <ol>
                {narrative.priorities.map((p) => (
                  <li key={p.insightKey}>
                    <Link href={`/marketing?insight=${encodeURIComponent(p.insightKey)}`}>{p.why}</Link>
                  </li>
                ))}
              </ol>
            )}
            <p className="mkt-muted">{t('marketing.narrative.meta', { date: f.dateTime(run!.createdAt) })}</p>
          </>
        ) : (
          !cost && <p className="mkt-muted">{t('marketing.narrative.intro')}</p>
        )}
      </div>
    </Card>
  );
}

/** "This will cost at most …": shown before any AI call is made (law 15). */
export function AiCostConfirm({
  cost,
  f,
  busy,
  onConfirm,
  onCancel,
}: {
  cost: AiCost;
  f: MktFormat;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useApp();
  if (!cost.available)
    return (
      <p className="mkt-note" data-tone="warn">
        {t('marketing.ai.unavailable')}
      </p>
    );
  return (
    <div className="mkt-cost" role="group" aria-label={t('marketing.ai.costTitle')}>
      <span className="mkt-muted">{t('marketing.ai.costTitle')}</span>
      <span className="mkt-cost__amount">{f.money(cost.maxAmountCents, cost.currency)}</span>
      <span className="mkt-muted">
        {cost.priced ? t('marketing.ai.costHint') : t('marketing.ai.unpriced')}
      </span>
      <div className="mkt-actions">
        <Button size="sm" loading={busy} onClick={onConfirm}>
          {t('marketing.ai.confirm')}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
    </div>
  );
}
