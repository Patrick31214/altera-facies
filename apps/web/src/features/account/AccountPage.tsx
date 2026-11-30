import { EmptyState, TopBar } from '@af/ui';
import { ClinicTopActions } from '@/components/shell/ClinicShell';
import { load, requireSession, serverApi } from '@/lib/api/server';
import { getLocale, getT } from '@/lib/locale';
import { AccountView } from './AccountView';

/** "Horário de Brasília (America/Sao_Paulo)": the zone's everyday name, then its id. */
function timeZoneLabel(timeZone: string, locale: string): string {
  try {
    const name = new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: 'longGeneric' })
      .formatToParts(new Date(0))
      .find((p) => p.type === 'timeZoneName')?.value;
    return name ? `${name} (${timeZone})` : timeZone;
  } catch {
    return timeZone;
  }
}

async function loadAccount(api: Awaited<ReturnType<typeof serverApi>>) {
  const [profile, security, sessions] = await Promise.all([
    load(api.GET('/account/profile')),
    load(api.GET('/account/security')),
    load(api.GET('/account/sessions')),
  ]);
  // Taken once per request so the server and the browser print the same relative times.
  return { profile, security, sessions, now: Date.now() };
}

/** "Minha conta" (/conta). Also rendered under its overlays when they are opened directly. */
export async function AccountPage() {
  const [session, api, t, locale] = await Promise.all([requireSession(), serverApi(), getT(), getLocale()]);
  const { profile, security, sessions, now } = await loadAccount(api);
  return (
    <div className="page">
      <TopBar
        title={t('account.title')}
        subtitle={t('account.subtitle', { email: session.user.email })}
        actions={<ClinicTopActions />}
      />
      {profile ? (
        <AccountView
          profile={profile}
          security={security}
          sessions={sessions ? { active: sessions.sessions.length, devices: sessions.devices.length } : null}
          now={now}
          timeZoneLabel={timeZoneLabel(profile.timeZone, locale)}
        />
      ) : (
        <EmptyState title={t('account.unavailable')} size="roomy" />
      )}
    </div>
  );
}
