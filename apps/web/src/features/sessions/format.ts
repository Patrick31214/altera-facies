'use client';

import { useMemo } from 'react';
import type { TFunction } from '@/i18n';
import { useApp } from '@/lib/app-context';
import { productLines } from './logic';
import type { ClinicalRecord } from './types';

/** Quantities with up to three decimals in the person's locale ("0,4", "1.200"). */
export function useQty(): (n: number) => string {
  const { locale } = useApp();
  return useMemo(() => {
    const nf = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 });
    return (n: number) => nf.format(n);
  }, [locale]);
}

/** The products of a record in one line: "Preenchedor 0,4 ml (lote AH-23F9) · Toxina 15 U (lote TX-88A1)". */
export function recordLine(t: TFunction, qty: (n: number) => string, record: Pick<ClinicalRecord, 'applications'>): string {
  return productLines(record)
    .map((l) => `${l.productName ?? t(`records.kind.${l.productKind}`)} ${qty(l.quantity)} ${t(`records.unit.${l.unit}`)}${l.lotCode ? ` (${t('records.lot', { code: l.lotCode })})` : ''}`)
    .join(' · ');
}
