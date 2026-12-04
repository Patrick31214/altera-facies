import { Suspense } from 'react';
import { BeautyPlansPage } from '@/features/beautyplan/BeautyPlansPage';
import { SettingsSheet } from '@/features/beautyplan/SettingsSheet';

/** Opened directly: the plans list with the presentation and payment defaults over it. */
export default function BeautyPlanSettingsPage() {
  return (
    <Suspense>
      <BeautyPlansPage backdrop />
      <SettingsSheet mode="page" />
    </Suspense>
  );
}
