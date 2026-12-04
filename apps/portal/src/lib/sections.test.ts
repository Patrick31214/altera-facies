import { describe, expect, it } from 'vitest';
import { SECTIONS, activeSection, homeTilesOf, navOf, profileEntriesOf, tabsOf, type PortalSection } from './sections';

const plan: PortalSection = { id: 'plan', href: '/plano', label: 'shell.nav.home', icon: 'plan', tab: 20 };
const passport: PortalSection = { id: 'passport', href: '/passaporte', label: 'shell.nav.home', icon: 'passport', tab: 30 };
const privacy: PortalSection = { id: 'privacy', href: '/privacidade', label: 'shell.nav.home', icon: 'privacy', profileEntry: true };
const documents: PortalSection = { id: 'documents', href: '/documentos', label: 'shell.nav.home', icon: 'documents', homeTile: 10 };

describe('portal sections', () => {
  it('the built sections give Início · Meu plano · Mensagens · Consultas · Cuidados', () => {
    expect(tabsOf(SECTIONS).map((s) => s.id)).toEqual(['home', 'plan', 'messages', 'appointments', 'care']);
    expect(homeTilesOf(SECTIONS).map((s) => s.id)).toEqual(['documents', 'photos', 'payments']);
    expect(profileEntriesOf(SECTIONS).map((s) => s.id)).toEqual(['documents', 'payments']);
  });

  it('sections added later slot in as on screen 11, keeping at most five tabs', () => {
    const all = [...SECTIONS.filter((s) => s.id !== 'plan' && s.id !== 'documents'), plan, passport, privacy, documents];
    expect(tabsOf(all).map((s) => s.id)).toEqual(['home', 'plan', 'passport', 'messages', 'appointments']);
    expect(homeTilesOf(all).map((s) => s.id)).toEqual(['documents', 'photos', 'payments']);
    expect(profileEntriesOf(all).map((s) => s.id)).toEqual(['payments', 'privacy']);
    // The side navigation lists everything: tabs in order, then the rest.
    expect(navOf(all).map((s) => s.id)).toEqual(['home', 'plan', 'passport', 'messages', 'appointments', 'care', 'payments', 'photos', 'profile', 'privacy', 'documents']);
  });

  it('finds the section of a path (the longest root; "/" only for the home)', () => {
    expect(activeSection('/', SECTIONS)?.id).toBe('home');
    expect(activeSection('/cuidados/0190-x', SECTIONS)?.id).toBe('care');
    expect(activeSection('/mensagens', SECTIONS)?.id).toBe('messages');
    expect(activeSection('/consultasx', SECTIONS)).toBeNull();
    expect(activeSection('/desconhecido', SECTIONS)).toBeNull();
    const nested: PortalSection = { id: 'care-photos', href: '/cuidados/fotos', label: 'shell.nav.home', icon: 'care' };
    expect(activeSection('/cuidados/fotos/1', [...SECTIONS, nested])?.id).toBe('care-photos');
  });
});
