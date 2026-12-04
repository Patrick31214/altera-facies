'use client';

import { ApiError } from '@af/sdk';
import type { IsoDate } from '@af/ui';
import { useMemo, useState, type ReactNode } from 'react';
import { ErrorText } from '@/components/ErrorText';
import { useOverlay } from '@/components/overlay/RouteOverlay';
import type { MessageKey, TFunction } from '@/i18n';
import { useApp } from '@/lib/app-context';
import * as f from './format';

/** Locale-bound formatters for client components. */
export function useFmt() {
  const { locale } = useApp();
  return useMemo(
    () => ({
      locale,
      money: (cents: number, currency?: string) => f.money(cents, locale, currency),
      moneyCompact: (cents: number, currency?: string) => f.moneyCompact(cents, locale, currency),
      pct: (bp: number, digits?: number) => f.percentBp(bp, locale, digits),
      signedPct: (bp: number) => f.signedPercentBp(bp, locale),
      int: (n: number) => f.integer(n, locale),
      date: (iso: string) => f.dateShort(iso, locale),
      dateMedium: (iso: string) => f.dateMedium(iso, locale),
      dateTime: (iso: string) => f.dateTime(iso, locale),
      time: (iso: string) => f.timeOfDay(iso, locale),
      month: (m: string) => f.monthLabel(m, locale),
    }),
    [locale],
  );
}

/** Field-level validation codes the API returns, as readable messages. */
const FIELD_CODES: Record<string, MessageKey> = {
  'validation.required': 'founder.err.required',
  must_be_after_available_from: 'founder.err.untilAfterFrom',
  must_be_after_valid_from: 'founder.err.untilAfterFrom',
  unknown_plan: 'founder.err.unknownPlan',
  self_reference: 'founder.err.selfReference',
  below_current_redemptions: 'founder.err.belowRedemptions',
  'validation.cnpj': 'founder.err.cnpj',
  'validation.email': 'founder.err.email',
  unknown_entitlement: 'founder.err.invalid',
  unknown_meter: 'founder.err.invalid',
  // Build 4 — countries
  'validation.tax_id': 'countries.err.tax_id',
  'validation.tax_id_type': 'countries.err.tax_id_type',
  'validation.postal_code': 'countries.err.postal_code',
  'validation.region': 'countries.err.region',
  'validation.provider': 'countries.err.provider',
  'validation.time_zone': 'countries.err.time_zone',
  'validation.phone': 'founder.err.invalid',
  'validation.cpf': 'founder.err.invalid',
};

/** The message for one field of a validation_failed error (or undefined). */
export function fieldError(t: TFunction, error: unknown, ...paths: string[]): string | undefined {
  if (!(error instanceof ApiError) || error.code !== 'validation_failed') return undefined;
  for (const p of paths) {
    const code = error.fields[p];
    if (code) return t(FIELD_CODES[code] ?? 'founder.err.invalid');
  }
  return undefined;
}

/** Conflict reasons with a specific explanation; everything else falls back to the API's message. */
const REASONS: Record<string, MessageKey> = {
  has_live_subscriptions: 'founder.err.hasLiveSubscriptions',
  already_deleted: 'founder.err.alreadyDeleted',
  not_deleted: 'founder.err.notDeleted',
  not_archivable: 'founder.err.notArchivable',
  not_archived: 'founder.err.notArchived',
  deleted: 'founder.err.deletedRecord',
  organization_has_live_subscription: 'founder.err.orgHasSubscription',
  canceled: 'founder.err.subscriptionCanceled',
  exhausted: 'founder.err.promoExhausted',
  unknown_link: 'founder.err.unknownLink',
  link_code_mismatch: 'founder.err.linkCodeMismatch',
};

export function ActionError({ error }: { error: unknown }) {
  const { t } = useApp();
  if (!error) return null;
  if (error instanceof ApiError) {
    const reason = typeof error.details.reason === 'string' ? error.details.reason : null;
    const key = reason ? REASONS[reason] : undefined;
    if (key) {
      const count = typeof error.details.count === 'number' ? error.details.count : 0;
      return (
        <p role="alert" className="af-error-text">
          {t(key, { count })}
          {error.requestId ? <span className="af-error-text__id"> {t('common.requestId', { id: error.requestId })}</span> : null}
        </p>
      );
    }
    if (error.code === 'already_exists') {
      return (
        <p role="alert" className="af-error-text">
          {t('founder.err.codeTaken')}
        </p>
      );
    }
  }
  return <ErrorText error={error} />;
}

/**
 * Keyset paging over a server-rendered first page: "Carregar mais" appends the next page. When the
 * first page changes (filters in the URL, a refresh after a save) the appended pages are dropped.
 */
export function usePaged<T>(first: { items: readonly T[]; nextCursor: string | null }, fetchPage: (cursor: string) => Promise<{ items: readonly T[]; nextCursor: string | null }>) {
  const [state, setState] = useState({ source: first, extra: [] as readonly T[], cursor: first.nextCursor });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  let current = state;
  if (state.source !== first) {
    current = { source: first, extra: [], cursor: first.nextCursor };
    setState(current);
  }
  const more = async () => {
    if (!current.cursor || loading) return;
    setLoading(true);
    setError(null);
    try {
      const page = await fetchPage(current.cursor);
      setState((s) => (s.source === first ? { ...s, extra: [...s.extra, ...page.items], cursor: page.nextCursor } : s));
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  };
  return { rows: [...first.items, ...current.extra], nextCursor: current.cursor, loadMore: more, loadingMore: loading, error };
}

/** Gives overlay content and footers access to the route overlay (close, closeAfterSave). */
export function WithOverlay({ children }: { children: (overlay: ReturnType<typeof useOverlay>) => ReactNode }) {
  return <>{children(useOverlay())}</>;
}

export type { IsoDate };
