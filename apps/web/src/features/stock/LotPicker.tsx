'use client';

import { Select } from '@af/ui';
import { useEffect, useState } from 'react';
import { useApi } from '@/lib/api/client';
import { useApp } from '@/lib/app-context';
import { calendarDate, defaultLot, withUnit } from './format';
import { useToday } from './hooks';
import type { FefoLot } from './types';

/**
 * Lot picker with FEFO by default (first expiry, first out): it offers only usable lots of the
 * unit (active, in stock, not expired), soonest expiry first, and selects the earliest-expiring one
 * that covers `needed` (or the earliest one). Choosing another lot stays possible.
 */
export function LotPicker({
  productId,
  stockUnit,
  value,
  onValueChange,
  needed,
  locationId,
  id,
  'aria-label': ariaLabel,
}: {
  productId: string;
  stockUnit: string;
  value: string;
  onValueChange: (lotId: string, lot: FefoLot | null) => void;
  needed?: number;
  locationId?: string | null;
  id?: string;
  'aria-label'?: string;
}) {
  const { t, locale } = useApp();
  const { call } = useApi();
  const today = useToday();
  const [lots, setLots] = useState<FefoLot[] | null>(null);
  useEffect(() => {
    let live = true;
    call((api) =>
      api.GET('/stock/products/{productId}/fefo', {
        params: { path: { productId }, query: needed ? { quantity: needed } : {} },
      }),
    ).then(
      (r) => live && setLots(r.lots),
      () => live && setLots([]),
    );
    return () => {
      live = false;
    };
  }, [call, productId, needed]);

  // Select the FEFO default once the lots are known (and again if the chosen lot is not offered).
  const offered = lots?.some((l) => l.id === value) ?? false;
  useEffect(() => {
    if (!lots || offered) return;
    const fallback = defaultLot(lots, today, { needed, locationId });
    onValueChange(fallback?.id ?? '', fallback);
  }, [lots, offered, today, needed, locationId, onValueChange]);

  if (lots && lots.length === 0) return <p className="small stock-bad">{t('stock.picker.none')}</p>;
  return (
    <Select
      id={id}
      aria-label={ariaLabel}
      disabled={!lots}
      value={offered ? value : ''}
      placeholder={t('stock.picker.loading')}
      onValueChange={(v) => onValueChange(v, lots?.find((l) => l.id === v) ?? null)}
      options={(lots ?? []).map((l, i) => ({
        value: l.id,
        label: `${l.code} · ${withUnit(t, l.remaining, stockUnit, locale)}`,
        description: `${t('stock.picker.expires', { date: calendarDate(l.expiresOn, locale) })}${i === 0 ? ` · ${t('stock.picker.first')}` : ''}`,
      }))}
    />
  );
}
