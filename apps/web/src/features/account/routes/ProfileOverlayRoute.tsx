import 'server-only';
import { isLocale } from '@/i18n';
import { load, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import { ProfileOverlay } from '../ProfileOverlay';
import { timeZoneGroups } from '../timezones';
import type { Mode } from './shared';

/** Server halves of the account overlays: load what each needs, for both the intercepted and the full-page route. */
export async function ProfileOverlayRoute({ mode }: { mode: Mode }) {
  const [api, t] = await Promise.all([serverApi(), getT()]);
  const profile = await load(api.GET('/account/profile'));
  if (!profile) return null;
  const timeZones = timeZoneGroups({
    America: t('account.tz.America'),
    Europe: t('account.tz.Europe'),
    Africa: t('account.tz.Africa'),
    Asia: t('account.tz.Asia'),
    Atlantic: t('account.tz.Atlantic'),
    Australia: t('account.tz.Australia'),
    Indian: t('account.tz.Indian'),
    Pacific: t('account.tz.Pacific'),
    Antarctica: t('account.tz.Antarctica'),
    Arctic: t('account.tz.Arctic'),
    other: t('account.tz.other'),
  });
  return (
    <ProfileOverlay
      mode={mode}
      profile={{
        displayName: profile.displayName,
        email: profile.email,
        locale: isLocale(profile.locale) ? profile.locale : 'pt-BR',
        timeZone: profile.timeZone,
      }}
      timeZones={timeZones}
    />
  );
}
