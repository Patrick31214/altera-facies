import { EmptyState, TopBar } from '@af/ui';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import { load, requireSession, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import { BackToAccount } from './BackToAccount';
import { SessionsView } from './SessionsView';

async function loadSessions(api: Awaited<ReturnType<typeof serverApi>>) {
  const data = await load(api.GET('/account/sessions'));
  // Taken once per request so the server and the browser print the same relative times.
  return { data, now: Date.now() };
}

/** Sessions and devices (/conta/sessoes). */
export async function SessionsPage() {
  const [session, api, t] = await Promise.all([requireSession(), serverApi(), getT()]);
  const { data, now } = await loadSessions(api);
  return (
    <div className="page">
      <TopBar
        title={t('account.sessions.title')}
        subtitle={t('account.sessions.subtitle')}
        leading={<BackToAccount />}
        actions={<ClinicTopActions />}
      />
      {data ? (
        <SessionsView data={data} now={now} timeZone={session.user.timeZone} />
      ) : (
        <EmptyState title={t('account.unavailable')} size="roomy" />
      )}
    </div>
  );
}
