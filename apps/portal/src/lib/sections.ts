import type { MessageKey } from '@/i18n';

/**
 * The portal's sections: one registry drives the bottom tab bar (phone), the side navigation
 * (tablet and desktop), the home tiles and the profile entries. A module that adds a portal
 * section (Beauty Plan, Passport, documents to sign, payments, privacy self-service) adds:
 *   1. its route folder under src/app/(app)/<path>/ (page.tsx, reading the active patient record);
 *   2. one entry here (path, label key, icon, and where it appears);
 *   3. its message area in src/i18n/areas/ (pt-BR, en, es).
 * Nothing is listed for a section that is not built: no placeholder pages.
 */
export type SectionIcon = 'home' | 'calendar' | 'care' | 'messages' | 'photos' | 'profile' | 'plan' | 'passport' | 'documents' | 'payments' | 'privacy';
export type SectionBadge = 'messages' | 'care';

export interface PortalSection {
  readonly id: string;
  /** The section's root path (its pages live under it). */
  readonly href: `/${string}`;
  readonly label: MessageKey;
  readonly icon: SectionIcon;
  /** Position in the phone's bottom tab bar (lower first; at most five tabs are shown). */
  readonly tab?: number;
  /** Position among the home tiles (screen 11: "Documentos", "Minha evolução"). */
  readonly homeTile?: number;
  /** Listed in the profile (e.g. the privacy self-service). */
  readonly profileEntry?: boolean;
  /** The count shown on its tab. */
  readonly badge?: SectionBadge;
}

export const MAX_TABS = 5;

/**
 * Tab positions leave room for the sections other modules add, so the bar ends up as on
 * screen 11 (Início · Meu plano · Passaporte · Mensagens …): Beauty Plan 20, Passport 30.
 */
export const SECTIONS: readonly PortalSection[] = [
  { id: 'home', href: '/', label: 'shell.nav.home', icon: 'home', tab: 10 },
  { id: 'passport', href: '/passaporte', label: 'shell.nav.passport', icon: 'passport', tab: 30 },
  // Build 2 · Beauty Plan ("Meu plano"), documents to sign and payments
  { id: 'plan', href: '/plano', label: 'shell.nav.plan', icon: 'plan', tab: 20 },
  { id: 'documents', href: '/documentos', label: 'shell.nav.documents', icon: 'documents', homeTile: 10, profileEntry: true },
  { id: 'payments', href: '/pagamentos', label: 'shell.nav.payments', icon: 'payments', homeTile: 30, profileEntry: true },
  { id: 'messages', href: '/mensagens', label: 'shell.nav.messages', icon: 'messages', tab: 40, badge: 'messages' },
  { id: 'appointments', href: '/consultas', label: 'shell.nav.appointments', icon: 'calendar', tab: 50 },
  // Past the five tabs on a phone (screen 11), so Care also has a home tile and stays one tap away.
  { id: 'care', href: '/cuidados', label: 'shell.nav.care', icon: 'care', tab: 60, badge: 'care', homeTile: 25 },
  { id: 'photos', href: '/fotos', label: 'shell.nav.photos', icon: 'photos', homeTile: 20 },
  { id: 'privacy', href: '/privacidade', label: 'shell.nav.privacy', icon: 'privacy', profileEntry: true },
  { id: 'profile', href: '/perfil', label: 'shell.nav.profile', icon: 'profile' },
];

const byOrder = (key: 'tab' | 'homeTile') => (a: PortalSection, b: PortalSection) => (a[key] ?? 0) - (b[key] ?? 0);

/** The bottom tab bar: the sections with a tab position, in order, at most MAX_TABS. */
export function tabsOf(sections: readonly PortalSection[], max = MAX_TABS): PortalSection[] {
  return sections.filter((s) => s.tab !== undefined).sort(byOrder('tab')).slice(0, max);
}

/** Every section for the side navigation: tabs first (in tab order), then the others. */
export function navOf(sections: readonly PortalSection[]): PortalSection[] {
  const tabs = sections.filter((s) => s.tab !== undefined).sort(byOrder('tab'));
  return [...tabs, ...sections.filter((s) => s.tab === undefined)];
}

export function homeTilesOf(sections: readonly PortalSection[]): PortalSection[] {
  return sections.filter((s) => s.homeTile !== undefined).sort(byOrder('homeTile'));
}

export function profileEntriesOf(sections: readonly PortalSection[]): PortalSection[] {
  return sections.filter((s) => s.profileEntry);
}

/** The section a path belongs to (the longest matching root; "/" only for the home itself). */
export function activeSection(pathname: string, sections: readonly PortalSection[]): PortalSection | null {
  let best: PortalSection | null = null;
  for (const s of sections) {
    const match = s.href === '/' ? pathname === '/' : pathname === s.href || pathname.startsWith(`${s.href}/`);
    if (match && (!best || s.href.length > best.href.length)) best = s;
  }
  return best;
}
