'use client';

import { AppShell, ComingSoon, Logo, SearchField, SideNav, SideNavItem, SideNavSection, Wordmark } from '@af/ui';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { useApp } from '@/lib/app-context';
import type { NavIcons } from './icons';
import { CLINIC_MODULES } from './modules';
import { ProfileMenu } from './ProfileMenu';
import { TenantSwitcher } from './TenantSwitcher';
// Build 2
import { NotificationBell } from '@/features/platform/NotificationBell';
import { EmergencyButton } from '@/features/platform/EmergencyButton';

/** The clinic app shell (screen 1): left navigation, then each page renders its TopBar. */
export function ClinicShell({ icons, children }: { icons: NavIcons; children: ReactNode }) {
  const pathname = usePathname();
  const { t, can, session } = useApp();
  const active = (href: string) => pathname === href || pathname.startsWith(`${href}/`);
  const soon = <ComingSoon />;
  return (
    <AppShell
      sidebar={
        <SideNav
          header={
            <Link href="/inicio" className="brand-link" aria-label="Início">
              <Logo size={28} decorative />
              <Wordmark size="sm" />
            </Link>
          }
          footer={
            <SideNavSection>
              {session?.platformAccess && (
                <SideNavItem icon={icons.Key} label={t('shell.nav.founderConsole')} href="/founder" />
              )}
              <SideNavItem icon={icons.Question} label={t('shell.nav.help')} href="/ajuda" active={active('/ajuda')} />
              <SideNavItem icon={icons.GearSix} label={t('shell.nav.settings')} href="/conta" active={active('/conta')} />
            </SideNavSection>
          }
        >
          <SideNavSection>
            {CLINIC_MODULES.filter((m) => !m.anyOf || m.anyOf.some((key) => can(key))).map((m) => (
              <SideNavItem
                key={m.slug}
                icon={icons[m.icon]}
                label={t(m.label)}
                href={`/${m.slug}`}
                active={active(`/${m.slug}`)}
                aside={m.built ? undefined : soon}
              />
            ))}
            {/* Build 2 · documents: consent terms and other templates (documents are issued from the patient record) */}
            {can('documents.template.read') && (
              <SideNavItem icon={icons.ClipboardText} label={t('documents.nav.templates')} href="/documentos/modelos" active={active('/documentos')} />
            )}
            {/* Build 2 · LGPD: privacy requests queue, data protection officer and Passport link rules */}
            {(can('lgpd.request.read') || can('lgpd.settings.manage') || can('passport.settings.manage')) && (
              <SideNavItem icon={icons.ShieldCheck} label={t('lgpd.nav')} href="/privacidade" active={active('/privacidade')} />
            )}
            {can('team.member.read') && (
              <SideNavItem icon={icons.UsersThree} label={t('shell.nav.team')} href="/equipe" active={active('/equipe')} />
            )}
            {/* Build 4: receiving accounts and patient charges; the organization's subscription */}
            {can('payments.account.read') && (
              <SideNavItem icon={icons.Receipt} label={t('payments.nav')} href="/financeiro/recebimentos" active={active('/financeiro/recebimentos')} />
            )}
            {can('billing.subscription.read') && (
              <SideNavItem icon={icons.CreditCard} label={t('billing.nav')} href="/assinatura" active={active('/assinatura')} />
            )}
          </SideNavSection>
        </SideNav>
      }
    >
      {children}
    </AppShell>
  );
}

/** Top-bar actions shared by clinic pages: people search, tenant switcher, profile menu. */
export function ClinicTopActions() {
  const { t, can } = useApp();
  const router = useRouter();
  const [q, setQ] = useState('');
  return (
    <div className="topbar-actions">
      {can('team.member.read') && (
        <SearchField
          aria-label={t('shell.search.label')}
          placeholder={t('shell.search.placeholder')}
          value={q}
          onValueChange={setQ}
          onSearch={(v) => {
            if (v.trim().length >= 2) router.push(`/equipe?q=${encodeURIComponent(v.trim())}`);
          }}
          size="sm"
        />
      )}
      <TenantSwitcher />
      <EmergencyButton />
      <NotificationBell />
      <ProfileMenu />
    </div>
  );
}
