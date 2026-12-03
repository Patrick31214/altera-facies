'use client';

import { EmptyState, Pill } from '@af/ui';
import { useApp } from '@/lib/app-context';
import type { PanelProps } from '../PatientRecord';

/** Passport tab: its engine arrives with its module (law 14: "Em breve" only until then). */
export function PassportPanel(_: PanelProps) {
  const { t } = useApp();
  return <EmptyState size="compact" icon={<Pill size="sm">{t('common.comingSoon')}</Pill>} title={t('patients.tab.passaporte')} description={t('patients.passport.soon')} />;
}
