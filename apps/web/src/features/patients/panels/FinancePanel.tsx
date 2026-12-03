'use client';

import { EmptyState, Pill } from '@af/ui';
import { useApp } from '@/lib/app-context';
import type { PanelProps } from '../PatientRecord';

/** Finance tab: its engine arrives with its module (law 14: "Em breve" only until then). */
export function FinancePanel(_: PanelProps) {
  const { t } = useApp();
  return <EmptyState size="compact" icon={<Pill size="sm">{t('common.comingSoon')}</Pill>} title={t('patients.tab.financeiro')} description={t('patients.finance.soon')} />;
}
