import type { Metadata } from 'next';
import { Suspense } from 'react';
import { SettingsView } from '@/features/finance/SettingsView';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('finance.nav.settings') };
}

/** Finance settings and hourly costs. */
export default function FinanceSettingsPage() {
  return (
    <Suspense>
      <SettingsView />
    </Suspense>
  );
}
