'use client';

import { Avatar, BottomTabBar, Icon, IconButton, cx } from '@af/ui';
import { Bell, CaretDown } from '@af/ui/icons';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { lazy, Suspense, type ReactNode } from 'react';
import type { ClinicLink } from '@/lib/patient';
import { usePatient, usePortal } from '@/lib/portal';
import { useParamOverlay } from '@/lib/overlay';
import { SECTIONS, activeSection, navOf, tabsOf, type SectionBadge } from '@/lib/sections';
import { SECTION_ICONS } from './icons';

// Opened on demand only: neither overlay is part of a page's first load.
const NotificationsSheet = lazy(() => import('./NotificationsSheet'));
const ClinicSwitcher = lazy(() => import('./ClinicSwitcher'));

export interface ShellCounts {
  readonly messages: number;
  readonly care: number;
  readonly notifications: number;
}

/**
 * The portal shell (mobile-first, law 20): the clinic at the top (switcher when the patient is
 * seen by more than one), the notifications bell, the bottom tab bar on phones and a side
 * navigation from tablets up. Both navigations come from the same section registry.
 */
export function PortalShell({ clinics, counts, children }: { clinics: readonly ClinicLink[]; counts: ShellCounts; children: ReactNode }) {
  const { t } = usePortal();
  const patient = usePatient();
  const pathname = usePathname();
  const notifications = useParamOverlay('avisos');
  const switcher = useParamOverlay('clinicas');
  const active = activeSection(pathname, SECTIONS);
  const badge = (b: SectionBadge | undefined) => (b ? counts[b] : 0);

  const clinicLabel = (
    <>
      <Avatar name={patient.clinic.name} size="sm" />
      <span className="portal-header__clinic-name">{patient.clinic.name}</span>
    </>
  );

  return (
    <div className="portal">
      <a className="portal-skip" href="#conteudo">
        {t('shell.skip')}
      </a>
      <header className="portal-header">
        {clinics.length > 1 ? (
          <button type="button" className="portal-header__clinic" onClick={() => switcher.open()} aria-label={`${patient.clinic.name} · ${t('shell.switchClinic')}`}>
            {clinicLabel}
            <Icon icon={CaretDown} size={14} />
          </button>
        ) : (
          <span className="portal-header__clinic">{clinicLabel}</span>
        )}
        <div className="portal-header__actions">
          <IconButton
            variant="plain"
            icon={<Icon icon={Bell} />}
            aria-label={counts.notifications > 0 ? t('shell.notificationsUnread', { count: counts.notifications }) : t('shell.notifications')}
            badge={counts.notifications > 0 ? counts.notifications : undefined}
            onClick={() => notifications.open()}
          />
          <Link href="/perfil" className="portal-header__me" aria-label={t('shell.nav.profile')} aria-current={active?.id === 'profile' ? 'page' : undefined}>
            <Avatar name={patient.firstName || '·'} size="sm" />
          </Link>
        </div>
      </header>

      <nav className="portal-sidenav" aria-label={t('shell.tabs')}>
        <ul>
          {navOf(SECTIONS).map((s) => {
            const n = badge(s.badge);
            return (
              <li key={s.id}>
                <Link href={s.href} className={cx('portal-sidenav__item', active?.id === s.id && 'portal-sidenav__item--active')} aria-current={active?.id === s.id ? 'page' : undefined}>
                  <Icon icon={SECTION_ICONS[s.icon]} size={20} />
                  <span>{t(s.label)}</span>
                  {n > 0 && (
                    <span className="portal-sidenav__badge" aria-label={t('shell.unread', { count: n })}>
                      {n}
                    </span>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      <main id="conteudo" className="portal-main">
        {children}
      </main>

      <BottomTabBar
        className="portal-tabbar"
        aria-label={t('shell.tabs')}
        value={active?.id ?? ''}
        items={tabsOf(SECTIONS).map((s) => {
          const n = badge(s.badge);
          return {
            value: s.id,
            label: t(s.label),
            href: s.href,
            icon: <Icon icon={SECTION_ICONS[s.icon]} />,
            activeIcon: <Icon icon={SECTION_ICONS[s.icon]} weight="fill" />,
            badge: n > 0 ? n : undefined,
            badgeLabel: n > 0 ? t('shell.unread', { count: n }) : undefined,
          };
        })}
      />

      <Suspense fallback={null}>
        {notifications.value && <NotificationsSheet onClose={notifications.close} />}
        {switcher.value && clinics.length > 1 && <ClinicSwitcher clinics={clinics} onClose={switcher.close} />}
      </Suspense>
    </div>
  );
}
