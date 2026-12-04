'use client';

import { ApiError } from '@af/sdk';
import { Button, Field, MoneyInput, NumberInput, Skeleton, Textarea, useToast } from '@af/ui';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { ActionError } from '../founder/shared';
import { ReasonModal } from '../founder/ReasonModal';
import { fieldMessage } from './fields';
import { money, percentBp } from './format';
import type { PricingList, PricingItem } from './types';
import { carriedQuery } from './url';

/**
 * The pricing frame of one procedure (sheet over /financeiro/precos, its own URL): its own target
 * margin (or the organization's) and the local market band — the lowest and highest price clinics
 * nearby charge — that Smart Pricing keeps the suggestion inside. Archiving keeps the record and can
 * be restored.
 */
export function BandSheet({ mode, procedureId }: { mode: 'intercepted' | 'page'; procedureId: string }) {
  const { t } = useApp();
  const params = useSearchParams();
  return (
    <RouteSheet mode={mode} parentHref={`/financeiro/precos${carriedQuery(params)}`} title={t('finance.band.title')} eyebrow={t('finance.nav.pricing')} description={t('finance.band.body')}>
      <BandBody procedureId={procedureId} />
    </RouteSheet>
  );
}

function BandBody({ procedureId }: { procedureId: string }) {
  const { t, can, locale, selection } = useApp();
  const { call } = useApi();
  const overlay = useOverlay();
  const toast = useToast();
  const [list, setList] = useState<PricingList | null>(null);
  const [item, setItem] = useState<PricingItem | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [margin, setMargin] = useState<number | null>(null);
  const [min, setMin] = useState<number | null>(null);
  const [max, setMax] = useState<number | null>(null);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [archiving, setArchiving] = useState(false);

  const apply = (l: PricingList) => {
    const found = l.items.find((x) => x.procedure.id === procedureId) ?? null;
    setList(l);
    setItem(found);
    const b = found?.band ?? null;
    setMargin(typeof b?.targetMarginBp === 'number' ? b.targetMarginBp / 100 : null);
    setMin(b?.market?.minCents ?? null);
    setMax(b?.market?.maxCents ?? null);
    setNotes(b?.notes ?? '');
  };
  const load = () => call((api) => api.GET('/finance/pricing', { params: { query: { includeInactive: 'true' } } }));

  useEffect(() => {
    let live = true;
    load().then(
      (l) => live && apply(l),
      (e: unknown) => live && setLoadError(e),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once per procedure
  }, [procedureId]);

  if (loadError) return <ActionError error={loadError} />;
  if (!list) return <Skeleton height={260} />;
  if (!item) return <p>{t('finance.err.notFound')}</p>;
  const org = selection.orgId ? ({ kind: 'organization', orgId: selection.orgId } as const) : ({ kind: 'any' } as const);
  const manage = can('finance.settings.manage', org);
  const currency = item.band?.market?.currency ?? item.procedure.price?.currency ?? list.settings.currency;
  const marketValid = (min === null && max === null) || (min !== null && max !== null && min > 0 && min <= max);
  const marginValid = margin === null || (margin >= 0 && margin < 100);
  const valid = marketValid && marginValid;

  const save = async () => {
    setBusy('save');
    setError(null);
    try {
      await call((api) =>
        api.PUT('/finance/pricing/procedures/{procedureId}/band', {
          params: { path: { procedureId } },
          body: {
            targetMarginBp: margin === null ? null : Math.round(margin * 100),
            market: min !== null && max !== null ? { minCents: min, maxCents: max, currency } : null,
            notes: notes.trim() || null,
          },
        }),
      );
      overlay.closeAfterSave();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  const restore = async () => {
    setBusy('restore');
    setError(null);
    try {
      await call((api) => api.POST('/finance/pricing/procedures/{procedureId}/band/restore', { params: { path: { procedureId } }, body: {} }));
      apply(await load());
      toast.success();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'not_found') toast.error(t('finance.band.nothingToRestore'));
      else setError(e);
    } finally {
      setBusy(null);
    }
  };

  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (manage && valid) void save();
      }}
    >
      <p className="fin-suggestion__name">{item.procedure.name}</p>
      <p className="muted small">
        {item.procedure.price ? t('finance.band.currentPrice', { price: money(item.procedure.price.amountCents, item.procedure.price.currency, locale) }) : t('finance.pricing.noPrice')}
      </p>
      <Field label={t('finance.band.margin')} hint={t('finance.band.marginHint', { margin: percentBp(list.settings.targetMarginBp, locale) })} optional error={marginValid ? fieldMessage(t, error, 'targetMarginBp') : t('finance.err.invalid')}>
        <NumberInput value={margin} onValueChange={setMargin} min={0} max={99.9} step={0.5} decimals={1} unit="%" disabled={!manage} />
      </Field>
      <div className="fin-row2">
        <Field label={t('finance.band.min')} optional error={marketValid ? fieldMessage(t, error, 'market.minCents', 'market') : t('finance.band.invalidRange')}>
          <MoneyInput value={min} currency={currency} onValueChange={setMin} disabled={!manage} />
        </Field>
        <Field label={t('finance.band.max')} optional error={fieldMessage(t, error, 'market.maxCents')}>
          <MoneyInput value={max} currency={currency} onValueChange={setMax} disabled={!manage} />
        </Field>
      </div>
      <Field label={t('finance.band.notes')} optional hint={t('finance.band.notesHint')}>
        <Textarea autoGrow value={notes} maxLength={1000} onChange={(e) => setNotes(e.target.value)} disabled={!manage} />
      </Field>
      <ActionError error={error} />
      {manage && (
        <div className="fin-actions">
          {item.band ? (
            <Button type="button" variant="quiet" onClick={() => setArchiving(true)}>
              {t('finance.band.archive')}
            </Button>
          ) : (
            <Button type="button" variant="quiet" loading={busy === 'restore'} onClick={() => void restore()}>
              {t('finance.band.restore')}
            </Button>
          )}
          <Button type="submit" loading={busy === 'save'} disabled={!valid}>
            {t('common.save')}
          </Button>
        </div>
      )}
      <ReasonModal
        open={archiving}
        onOpenChange={setArchiving}
        title={t('finance.band.archiveTitle')}
        description={t('finance.band.archiveBody')}
        confirmLabel={t('finance.band.archive')}
        onConfirm={async (reason) => {
          await call((api) => api.POST('/finance/pricing/procedures/{procedureId}/band/archive', { params: { path: { procedureId } }, body: { reason } }));
          apply(await load());
          toast.success();
        }}
      />
    </form>
  );
}
