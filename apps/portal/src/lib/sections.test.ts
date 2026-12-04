import { describe, expect, it } from 'vitest';
import { MAX_TABS, SECTIONS, activeSection, homeTilesOf, navOf, profileEntriesOf, tabsOf, type PortalSection } from './sections';

describe('portal sections', () => {
  it('the built sections give the bar of screen 11: Início · Meu plano · Passaporte · Mensagens · Consultas', () => {
    expect(tabsOf(SECTIONS).map((s) => s.id)).toEqual(['home', 'plan', 'passport', 'messages', 'appointments']);
    expect(tabsOf(SECTIONS)).toHaveLength(MAX_TABS);
    expect(homeTilesOf(SECTIONS).map((s) => s.id)).toEqual(['documents', 'photos', 'care', 'payments']);
    expect(profileEntriesOf(SECTIONS).map((s) => s.id)).toEqual(['documents', 'payments', 'privacy']);
  });

  it('every section is reachable on a phone: a tab, a home tile, a profile entry or the profile itself', () => {
    const tabs = new Set(tabsOf(SECTIONS).map((s) => s.id));
    for (const s of SECTIONS) {
      expect(tabs.has(s.id) || s.homeTile !== undefined || s.profileEntry || s.id === 'profile', s.id).toBe(true);
    }
  });

  it('the side navigation lists everything: tabs in order, then the rest', () => {
    expect(navOf(SECTIONS).map((s) => s.id)).toEqual(['home', 'plan', 'passport', 'messages', 'appointments', 'care', 'documents', 'payments', 'photos', 'privacy', 'profile']);
    expect(activeSection('/passaporte', SECTIONS)?.id).toBe('passport');
    expect(activeSection('/privacidade', SECTIONS)?.id).toBe('privacy');
    expect(activeSection('/plano', SECTIONS)?.id).toBe('plan');
    expect(activeSection('/pagamentos', SECTIONS)?.id).toBe('payments');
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
