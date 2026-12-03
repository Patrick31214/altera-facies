'use client';

import { ApiError } from '@af/sdk';
import { Button, Eyebrow, Field, Icon, MetricRow, MoneyInput, Pill, RadioCardGroup, Skeleton, Textarea, useToast } from '@af/ui';
import { Sparkle, Warning } from '@af/ui/icons';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import type { MessageKey } from '@/i18n';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError } from '../founder/shared';
import { ReasonModal } from '../founder/ReasonModal';
import { fieldMessage } from './fields';
import { day, money, percentBp, priceChangeBp, signedPercentBp } from './format';
import type { SuggestionDetail } from './types';
import { carriedQuery } from './url';

type Source = 'suggested' | 'ai' | 'custom';

/**
 * One price suggestion (sheet over /financeiro/precos, its own URL). Shows how the engine got there
 * (cost per session, target margin, market band, demand) and its reasons; the optional AI
 * explanation is requested by a person, is metered and labelled as a proposal (laws 8 and 15). A
 * person with permission confirms the suggested price, the AI's refinement or a price they type —
 * the backend validates and changes the procedure's price — or dismisses it with a reason.
 */
export function SuggestionSheet({ mode, suggestionId }: { mode: 'intercepted' | 'page'; suggestionId: string }) {
  const { t } = useApp();
  const params = useSearchParams();
  return (
    <RouteSheet mode={mode} size="lg" parentHref={`/financeiro/precos${carriedQuery(params)}`} title={t('finance.suggestion.title')} eyebrow={t('finance.nav.pricing')}>
      <SuggestionBody suggestionId={suggestionId} />
    </RouteSheet>
  );
}

function SuggestionBody({ suggestionId }: { suggestionId: string }) {
  const { t, can, locale, selection } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const toast = useToast();
  const [data, setData] = useState<SuggestionDetail | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [source, setSource] = useState<Source>('suggested');
  const [custom, setCustom] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [dismissing, setDismissing] = useState(false);

  const load = useCallback(
    () =>
      call((api) => api.GET('/finance/pricing/suggestions/{suggestionId}', { params: { path: { suggestionId } } })).then(
        (d) => {
          setData(d);
          setCustom((c) => c ?? d.suggestion.suggestedPriceCents);
        },
        (e: unknown) => setLoadError(e),
      ),
    [call, suggestionId],
  );
  useEffect(() => void load(), [load]);

  if (loadError) return <ActionError error={loadError} />;
  if (!data) return <Skeleton height={360} />;
  const { suggestion: s, procedure: p, band } = data;
  const org = selection.orgId ? ({ kind: 'organization', orgId: selection.orgId } as const) : ({ kind: 'any' } as const);
  const isOpen = s.status === 'open';
  const canConfirm = isOpen && can('finance.pricing.confirm', org) && can('clinical.procedure.manage', org);
  const canDismiss = isOpen && can('finance.pricing.generate', org);
  const canExplain = isOpen && !s.ai && can('finance.pricing.explain', org);
  const change = priceChangeBp(s);
  const i = s.inputs;
  const priceOf: Record<Source, number | null> = { suggested: s.suggestedPriceCents, ai: s.ai?.refinedPriceCents ?? null, custom };
  const chosen = priceOf[source];

  const explain = async () => {
    setBusy('explain');
    setError(null);
    try {
      const next = await call((api) => api.POST('/finance/pricing/suggestions/{suggestionId}/explain', { params: { path: { suggestionId } }, body: {} }));
      setData({ ...data, suggestion: next });
      toast.success(t('finance.suggestion.explained'));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  const confirm = async () => {
    if (chosen === null) return;
    setBusy('confirm');
    setError(null);
    try {
      await call((api) =>
        api.POST('/finance/pricing/suggestions/{suggestionId}/confirm', {
          params: { path: { suggestionId } },
          body: { source, ...(source === 'custom' ? { priceCents: chosen } : {}), ...(note.trim() ? { note: note.trim() } : {}) },
        }),
      );
      overlay.closeAfterSave(t('finance.suggestion.confirmed', { price: money(chosen, s.currency, locale) }));
    } catch (e) {
      setError(e);
      if (e instanceof ApiError && e.code === 'conflict') void load();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="stack fin-suggestion">
      <header className="fin-suggestion__head">
        <div>
          <p className="fin-suggestion__name">{p.name}</p>
          <p className="muted small">{t('finance.suggestion.createdOn', { date: day(s.createdAt.slice(0, 10), locale, true), minutes: p.durationMinutes })}</p>
        </div>
        <Pill tone={isOpen ? 'warn' : s.status === 'confirmed' ? 'ok' : 'line'}>{t(`finance.suggestionStatus.${s.status}` as MessageKey)}</Pill>
      </header>

      <section className="fin-price-compare" aria-label={t('finance.suggestion.prices')}>
        <div>
          <Eyebrow>{t('finance.pricing.current')}</Eyebrow>
          <strong>{s.currentPriceCents !== null ? money(s.currentPriceCents, s.currency, locale) : t('finance.pricing.noPrice')}</strong>
        </div>
        <div>
          <Eyebrow>{t('finance.pricing.suggested')}</Eyebrow>
          <strong>{money(s.suggestedPriceCents, s.currency, locale)}</strong>
          {change !== null && <span className="muted small"> {signedPercentBp(change, locale)}</span>}
        </div>
        <div>
          <Eyebrow>{t('finance.pricing.marginAt')}</Eyebrow>
          <strong>{percentBp(s.marginAtSuggestedBp, locale)}</strong>
          <span className="muted small"> {t('finance.suggestion.target', { margin: percentBp(s.targetMarginBp, locale) })}</span>
        </div>
      </section>

      <section aria-label={t('finance.suggestion.reasons')}>
        <Eyebrow>{t('finance.suggestion.reasons')}</Eyebrow>
        <ul className="fin-reasons">
          {s.reasons.map((r) => (
            <li key={r} data-reason={r}>
              {t(`finance.reason.${r}` as MessageKey)}
            </li>
          ))}
        </ul>
      </section>

      <section aria-label={t('finance.suggestion.inputs')}>
        <Eyebrow>{t('finance.suggestion.inputs')}</Eyebrow>
        {i.estimated && (
          <p className="fin-notice" role="note">
            <Icon icon={Warning} /> {t('finance.suggestion.estimated')}
          </p>
        )}
        <div className="fin-metrics">
          <MetricRow label={t('finance.suggestion.products')} value={money(i.productCents, s.currency, locale)} />
          <MetricRow label={t('finance.suggestion.time')} value={money(i.timeCents, s.currency, locale)} />
          <MetricRow label={t('finance.suggestion.fees')} value={money(i.feeCents, s.currency, locale)} />
          <MetricRow label={t('finance.pricing.costPerSession')} value={money(s.costPerSessionCents, s.currency, locale)} />
          <MetricRow label={t('finance.suggestion.costPlus')} value={money(i.costPlusCents, s.currency, locale)} note={t('finance.suggestion.costPlusNote', { margin: percentBp(s.targetMarginBp, locale) })} />
          <MetricRow
            label={t('finance.suggestion.demand')}
            value={t('finance.suggestion.demandValue', { recent: i.demand.recent, previous: i.demand.previous })}
            note={i.demand.adjustBp !== 0 ? signedPercentBp(i.demand.adjustBp, locale) : undefined}
          />
          <MetricRow
            label={t('finance.suggestion.band')}
            value={i.band ? `${money(i.band.minCents, s.currency, locale)} – ${money(i.band.maxCents, s.currency, locale)}` : t('finance.suggestion.noBand')}
          />
          <MetricRow label={t('finance.suggestion.sessions')} value={t('finance.suggestion.sessionsValue', { count: i.sessions, days: i.lookbackDays })} />
          {i.roundingMinor > 1 && <MetricRow label={t('finance.suggestion.rounding')} value={money(i.roundingMinor, s.currency, locale)} />}
        </div>
        {band?.notes && <p className="muted small">{band.notes}</p>}
      </section>

      <section className="fin-ai" aria-label={t('finance.suggestion.ai')}>
        <Eyebrow>
          <Icon icon={Sparkle} /> {t('finance.suggestion.ai')}
        </Eyebrow>
        {s.ai ? (
          <>
            <p className="fin-ai__label">{t('finance.suggestion.aiLabel')}</p>
            <p className="fin-ai__text">{s.ai.explanation}</p>
            {s.ai.refinedPriceCents !== null && <p>{t('finance.suggestion.aiRefined', { price: money(s.ai.refinedPriceCents, s.currency, locale) })}</p>}
            <p className="muted small">
              {s.ai.cost ? t('finance.suggestion.aiCost', { amount: money(s.ai.cost.amountCents, s.ai.cost.currency, locale) }) : t('finance.suggestion.aiNoCost')}
            </p>
          </>
        ) : canExplain ? (
          <>
            <p className="muted small">{t('finance.suggestion.aiOffer')}</p>
            <Button size="sm" variant="nacre" leadingIcon={<Icon icon={Sparkle} />} loading={busy === 'explain'} onClick={() => void explain()}>
              {t('finance.suggestion.explain')}
            </Button>
          </>
        ) : (
          <p className="muted small">{t('finance.suggestion.aiNone')}</p>
        )}
      </section>

      {!isOpen && s.decidedAt && (
        <section aria-label={t('finance.suggestion.decision')}>
          <Eyebrow>{t('finance.suggestion.decision')}</Eyebrow>
          <p>
            {s.status === 'confirmed' && s.confirmedPriceCents !== null
              ? t('finance.suggestion.confirmedOn', { price: money(s.confirmedPriceCents, s.currency, locale), date: day(s.decidedAt.slice(0, 10), locale, true) })
              : t('finance.suggestion.decidedOn', { date: day(s.decidedAt.slice(0, 10), locale, true) })}
          </p>
          {s.decisionNote && <p className="muted small">{s.decisionNote}</p>}
        </section>
      )}

      {canConfirm && (
        <form
          className="stack fin-confirm"
          onSubmit={(e) => {
            e.preventDefault();
            void confirm();
          }}
        >
          <Eyebrow>{t('finance.suggestion.decide')}</Eyebrow>
          <p className="muted small">{t('finance.suggestion.decideHint')}</p>
          <RadioCardGroup<Source>
            aria-label={t('finance.suggestion.whichPrice')}
            value={source}
            onValueChange={setSource}
            options={[
              { value: 'suggested', title: t('finance.suggestion.useSuggested'), aside: money(s.suggestedPriceCents, s.currency, locale) },
              ...(s.ai && s.ai.refinedPriceCents !== null ? [{ value: 'ai' as const, title: t('finance.suggestion.useAi'), aside: money(s.ai.refinedPriceCents, s.currency, locale) }] : []),
              { value: 'custom', title: t('finance.suggestion.useCustom') },
            ]}
          />
          {source === 'custom' && (
            <Field label={t('finance.suggestion.customPrice')} error={fieldMessage(t, error, 'priceCents')} hint={custom !== null && custom < s.costPerSessionCents ? t('finance.suggestion.belowCostWarning') : undefined}>
              <MoneyInput value={custom} currency={s.currency} onValueChange={setCustom} maxCents={100_000_000} />
            </Field>
          )}
          <Field label={t('finance.suggestion.note')} optional>
            <Textarea autoGrow value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <ActionError error={error} />
          <div className="fin-actions">
            {canDismiss && (
              <Button type="button" variant="quiet" onClick={() => setDismissing(true)}>
                {t('finance.suggestion.dismiss')}
              </Button>
            )}
            <Button type="submit" loading={busy === 'confirm'} disabled={chosen === null}>
              {chosen !== null ? t('finance.suggestion.confirm', { price: money(chosen, s.currency, locale) }) : t('finance.suggestion.confirmEmpty')}
            </Button>
          </div>
        </form>
      )}
      {!canConfirm && <ActionError error={error} />}
      {!canConfirm && canDismiss && (
        <div className="fin-actions">
          <Button type="button" variant="ghost" onClick={() => setDismissing(true)}>
            {t('finance.suggestion.dismiss')}
          </Button>
        </div>
      )}
      <ReasonModal
        open={dismissing}
        onOpenChange={setDismissing}
        title={t('finance.suggestion.dismissTitle')}
        description={t('finance.suggestion.dismissBody')}
        confirmLabel={t('finance.suggestion.dismiss')}
        onConfirm={async (reason) => {
          await call((api) => api.POST('/finance/pricing/suggestions/{suggestionId}/dismiss', { params: { path: { suggestionId } }, body: { reason } }));
          overlay.closeAfterSave();
        }}
      />
    </div>
  );
}
