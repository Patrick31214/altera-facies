import { describe, expect, it } from 'vitest';
import { SECTIONS, activeSection, homeTilesOf, navOf, profileEntriesOf, tabsOf, type PortalSection } from './sections';

const plan: PortalSection = { id: 'plan', href: '/plano', label: 'shell.nav.home', icon: 'plan', tab: 20 };
const documents: PortalSection = { id: 'documents', href: '/documentos', label: 'shell.nav.home', icon: 'documents', homeTile: 10 };

describe('portal sections', () => {
  it('the built sections give Início · Passaporte · Mensagens · Consultas · Cuidados, with privacy in the profile', () => {
    expect(tabsOf(SECTIONS).map((s) => s.id)).toEqual(['home', 'passport', 'messages', 'appointments', 'care']);
    expect(homeTilesOf(SECTIONS).map((s) => s.id)).toEqual(['photos']);
    expect(profileEntriesOf(SECTIONS).map((s) => s.id)).toEqual(['privacy']);
  });

  it('sections added later slot in as on screen 11, keeping at most five tabs', () => {
    const all = [...SECTIONS, plan, documents];
    expect(tabsOf(all).map((s) => s.id)).toEqual(['home', 'plan', 'passport', 'messages', 'appointments']);
    expect(homeTilesOf(all).map((s) => s.id)).toEqual(['documents', 'photos']);
    expect(profileEntriesOf(all).map((s) => s.id)).toEqual(['privacy']);
    // The side navigation lists everything: tabs in order, then the rest.
    expect(navOf(all).map((s) => s.id)).toEqual(['home', 'plan', 'passport', 'messages', 'appointments', 'care', 'photos', 'privacy', 'profile', 'documents']);
    expect(activeSection('/passaporte', all)?.id).toBe('passport');
    expect(activeSection('/privacidade', all)?.id).toBe('privacy');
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
