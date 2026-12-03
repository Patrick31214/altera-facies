import { Avatar, Card, ComingSoon, Icon } from '@af/ui';
import { CaretRight, ChatCircleText, EnvelopeSimple, ShieldCheck } from '@af/ui/icons';
import type { Metadata } from 'next';
import Link from 'next/link';
import { AccountActions } from '@/components/profile/AccountActions';
import { DevicesSection } from '@/components/profile/DevicesSection';
import { LanguageSection } from '@/components/profile/LanguageSection';
import { NotificationsSection } from '@/components/profile/NotificationsSection';
import { PasskeysSection } from '@/components/profile/PasskeysSection';
import { SECTION_ICONS } from '@/components/shell/icons';
import { load, requirePortalSession, serverApi } from '@/lib/api/server';
import { formatDate } from '@/lib/format';
import { getLocale, getT } from '@/lib/locale';
import { SECTIONS, profileEntriesOf } from '@/lib/sections';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('profile.title') };
}

/** Profile: language, contacts, clinics, devices, passkeys, notifications, privacy, sign out. */
export default async function ProfilePage() {
  const session = await requirePortalSession();
  const api = await serverApi();
  const [devices, passkeys, pushDevices, prefs, t, locale] = await Promise.all([
    load(api.GET('/portal/devices')),
    load(api.GET('/portal/passkeys')),
    load(api.GET('/portal/push/devices')),
    load(api.GET('/portal/notifications/preferences')),
    getT(),
    getLocale(),
  ]);
  const zone = session.clinics[0]?.clinic.timeZone ?? 'America/Sao_Paulo';
  const privacy = profileEntriesOf(SECTIONS);

  return (
    <div className="page">
      <h1 className="portal-title">{t('profile.title')}</h1>

      <LanguageSection />

      <Card padding="md" title={t('profile.contacts')}>
        <p className="muted small">{t('profile.contactsHint')}</p>
        <ul className="portal-list">
          {session.contacts.map((c) => (
            <li key={c.id} className="portal-row">
              <Icon icon={c.kind === 'phone' ? ChatCircleText : EnvelopeSimple} size={20} />
              <span className="portal-row__title">{c.hint}</span>
            </li>
          ))}
        </ul>
      </Card>

      <Card padding="md" title={t('profile.clinics')}>
        <ul className="portal-list">
          {session.clinics.map((c) => (
            <li key={c.patientId} className="portal-row">
              <Avatar name={c.clinic.name} size="sm" />
              <span className="portal-row__text">
                <span className="portal-row__title">{c.clinic.name}</span>
                {c.since && <span className="portal-row__meta">{t('profile.since', { date: formatDate(c.since, locale, c.clinic.timeZone) })}</span>}
              </span>
            </li>
          ))}
        </ul>
      </Card>

      <NotificationsSection devices={pushDevices?.items ?? []} prefs={prefs} />
      <PasskeysSection items={passkeys?.items ?? []} timeZone={zone} />
      <DevicesSection items={devices?.items ?? []} timeZone={zone} />

      <Card padding="md" title={t('profile.privacy')} icon={<Icon icon={ShieldCheck} />}>
        <p className="muted small">{t('profile.privacyHint')}</p>
        {privacy.length > 0 ? (
          <ul className="portal-list">
            {privacy.map((s) => (
              <li key={s.id}>
                <Link href={s.href} className="portal-tile">
                  <Icon icon={SECTION_ICONS[s.icon]} size={20} />
                  <span className="portal-tile__title">{t(s.label)}</span>
                  <Icon icon={CaretRight} size={16} />
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          // The self-service (export, correction, consent history) is another module's engine.
          <ComingSoon variant="inline" />
        )}
      </Card>

      <AccountActions />
    </div>
  );
}
