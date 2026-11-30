import 'server-only';
import { headers } from 'next/headers';
import { isLocale } from '@/i18n';
import { load, requireSession, serverApi } from '@/lib/api/server';
import { getT } from '@/lib/locale';
import { AuthenticatorOverlay } from './AuthenticatorOverlay';
import { PasskeyAddOverlay } from './PasskeyAddOverlay';
import { PasswordOverlay } from './PasswordOverlay';
import { ProfileOverlay } from './ProfileOverlay';
import { RecoveryCodesOverlay } from './RecoveryCodesOverlay';
import { timeZoneGroups } from './timezones';

type Mode = 'intercepted' | 'page';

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

export async function AuthenticatorOverlayRoute({ mode }: { mode: Mode }) {
  const api = await serverApi();
  const security = await load(api.GET('/account/security'));
  if (!security) return null;
  return <AuthenticatorOverlay mode={mode} hasTotp={security.totp !== null} />;
}

export async function PasskeyAddOverlayRoute({ mode }: { mode: Mode }) {
  await requireSession();
  const ua = (await headers()).get('user-agent') ?? '';
  return <PasskeyAddOverlay mode={mode} userAgent={ua} />;
}

export async function RecoveryCodesOverlayRoute({ mode }: { mode: Mode }) {
  const api = await serverApi();
  const security = await load(api.GET('/account/security'));
  if (!security) return null;
  return <RecoveryCodesOverlay mode={mode} remaining={security.recoveryCodes.remaining} />;
}

export async function PasswordOverlayRoute({ mode }: { mode: Mode }) {
  await requireSession();
  return <PasswordOverlay mode={mode} />;
}
