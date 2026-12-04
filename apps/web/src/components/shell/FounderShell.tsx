'use client';

import { AppShell, Eyebrow, Logo, SideNav, SideNavItem, SideNavSection, Theme, Wordmark } from '@af/ui';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { useApp } from '@/lib/app-context';
import type { NavIcons } from './icons';
import { ProfileMenu } from './ProfileMenu';

/** The Founder console shell (screens 15 and 19): dark theatre sidebar. */
export function FounderShell({ icons, children }: { icons: NavIcons; children: ReactNode }) {
  const pathname = usePathname();
  const { t, can } = useApp();
  const active = (href: string, exact = false) => (exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`));
  const p = (key: string) => can(key, { kind: 'platform' });
  return (
    <AppShell
      sidebarTheme="theatre"
      sidebar={
        <Theme theme="theatre">
          <SideNav
            header={
              <div className="stack">
                <Link href="/founder" className="brand-link">
                  <Logo size={28} variant="dark" decorative />
                  <Wordmark size="sm" />
                </Link>
                <Eyebrow>{t('shell.founder.eyebrow')}</Eyebrow>
              </div>
            }
            footer={
              <SideNavSection>
                <SideNavItem icon={icons.ShieldCheck} label={t('shell.founder.permissions')} href="/founder/permissoes" active={active('/founder/permissoes')} />
                <SideNavItem icon={icons.House} label={t('shell.founder.backToClinic')} href="/inicio" />
              </SideNavSection>
            }
          >
            <SideNavSection>
              {p('platform.overview.read') && <SideNavItem icon={icons.ChartLineUp} label={t('shell.founder.overview')} href="/founder" active={active('/founder', true)} />}
              {p('platform.organization.read') && <SideNavItem icon={icons.Buildings} label={t('shell.founder.clinics')} href="/founder/clinicas" active={active('/founder/clinicas')} />}
              {p('platform.plan.read') && <SideNavItem icon={icons.Tag} label={t('shell.founder.plans')} href="/founder/planos" active={active('/founder/planos')} />}
              {p('platform.promo.read') && <SideNavItem icon={icons.Ticket} label={t('shell.founder.promotions')} href="/founder/promocoes" active={active('/founder/promocoes')} />}
            </SideNavSection>
            <SideNavSection title={t('shell.founder.growth')}>
              {p('platform.partner.read') && <SideNavItem icon={icons.Handshake} label={t('shell.founder.partners')} href="/founder/parceiros" active={active('/founder/parceiros')} />}
              {p('platform.partner.read') && <SideNavItem icon={icons.Users} label={t('shell.founder.affiliates')} href="/founder/afiliados" active={active('/founder/afiliados')} />}
              {(p('platform.agent.read') || p('sales.lead.work')) && <SideNavItem icon={icons.UserCircle} label={t('shell.founder.agents')} href="/founder/agentes" active={active('/founder/agentes')} />}
              {p('platform.site.read') && <SideNavItem icon={icons.RocketLaunch} label={t('shell.founder.prelaunch')} href="/founder/pre-lancamento" active={active('/founder/pre-lancamento')} />}
            </SideNavSection>
            <SideNavSection title={t('shell.founder.operation')}>
              {p('team.member.read') && <SideNavItem icon={icons.UsersThree} label={t('shell.founder.team')} href="/founder/equipe" active={active('/founder/equipe')} />}
              {p('platform.ticket.read') && <SideNavItem icon={icons.Lifebuoy} label={t('shell.founder.support')} href="/founder/suporte" active={active('/founder/suporte')} />}
              {/* Build 4: invoices, dunning and payments */}
              {p('platform.invoice.read') && <SideNavItem icon={icons.Receipt} label={t('fbilling.nav')} href="/founder/cobranca" active={active('/founder/cobranca')} />}
              {p('platform.spend.read') && <SideNavItem icon={icons.Coins} label={t('shell.founder.spend')} href="/founder/gastos" active={active('/founder/gastos')} />}
              {/* Build 3B · 3D engine and licensed packs */}
              {p('platform.face_engine.read') && <SideNavItem icon={icons.Cube} label={t('face3d.founder.nav')} href="/founder/motor-3d" active={active('/founder/motor-3d')} />}
              {p('platform.audit.read') && <SideNavItem icon={icons.ClipboardText} label={t('shell.founder.audit')} href="/founder/auditoria" active={active('/founder/auditoria')} />}
              {p('platform.country.read') && <SideNavItem icon={icons.Globe} label={t('shell.founder.countries')} href="/founder/paises" active={active('/founder/paises')} />}
            </SideNavSection>
          </SideNav>
        </Theme>
      }
    >
      {children}
    </AppShell>
  );
}

export function FounderTopActions() {
  return (
    <div className="topbar-actions">
      <ProfileMenu />
    </div>
  );
}
