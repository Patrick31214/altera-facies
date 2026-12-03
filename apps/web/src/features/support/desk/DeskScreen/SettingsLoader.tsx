import { notFound } from 'next/navigation';
import { load, serverApi } from '@/lib/api/server';
import { SettingsOverlay } from '../SettingsOverlay';

export async function SettingsLoader({ mode }: { mode: 'intercepted' | 'page' }) {
  const api = await serverApi();
  const [settings, overview] = await Promise.all([load(api.GET('/founder/support/settings')), load(api.GET('/founder/support'))]);
  if (!settings || !overview) notFound();
  return <SettingsOverlay mode={mode} settings={settings} team={overview.team} />;
}
