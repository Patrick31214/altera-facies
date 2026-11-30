import { TopBar } from '@af/ui';
import type { Metadata } from 'next';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import { BackToAccount } from '@/features/account/BackToAccount';
import { NotificationSettings } from '@/features/platform/NotificationSettings';
import { requireSession } from '@/lib/api/server';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('platform.settings.title') };
}

export default async function NotificationSettingsPage() {
  const [, t] = await Promise.all([requireSession(), getT()]);
  return (
    <div className="page">
      <TopBar title={t('platform.settings.title')} subtitle={t('platform.settings.subtitle')} leading={<BackToAccount />} actions={<ClinicTopActions />} />
      <NotificationSettings />
    </div>
  );
}
