import { describe, expect, it } from 'vitest';
import { BRAND_NAME } from '@af/config/brand';
import { en } from './en';
import { es } from './es';
import { ptBR } from './pt-BR';
import { L, catalogKeys, hasMessage, isLocale, negotiateLocale, registerMessages, t } from './index';

describe('message catalogs', () => {
  it('en and es define exactly the pt-BR keys, none empty', () => {
    const keys = Object.keys(ptBR).sort();
    expect(Object.keys(en).sort()).toEqual(keys);
    expect(Object.keys(es).sort()).toEqual(keys);
    for (const k of keys) {
      expect((en as Record<string, string>)[k]?.length, k).toBeGreaterThan(0);
      expect((es as Record<string, string>)[k]?.length, k).toBeGreaterThan(0);
    }
  });
  it('interpolates parameters and the brand name (never hard-coded)', () => {
    expect(t('pt-BR', 'email.password_reset.subject')).toBe(`Redefinição de senha · ${BRAND_NAME}`);
    expect(t('en', 'email.invitation.subject', { organization: 'Aurora' })).toBe(`Invitation to Aurora on ${BRAND_NAME}`);
    expect(t('pt-BR', 'common.saved')).toBe('Alterações salvas');
    expect(t('es', 'common.coming_soon')).toBe('Próximamente');
    expect(t('pt-BR', 'errors.not_found', {})).toBe('Não encontrado.');
    expect(t('pt-BR', 'permissions.unknown.key.here')).toBe('permissions.unknown.key.here');
    expect(t('pt-BR', 'email.invitation.subject')).toContain('{organization}');
  });
  it('negotiates locales', () => {
    expect(negotiateLocale('en-US,en;q=0.9')).toBe('en');
    expect(negotiateLocale('fr-FR, es;q=0.8, pt;q=0.5')).toBe('es');
    expect(negotiateLocale('de')).toBe('pt-BR');
    expect(negotiateLocale(undefined)).toBe('pt-BR');
    expect(negotiateLocale('pt-PT;q=1')).toBe('pt-BR');
    expect(isLocale('es')).toBe(true);
    expect(isLocale('fr')).toBe(false);
  });
  it('registers families of messages and refuses conflicting re-registration', () => {
    registerMessages({ 'test.family.key': L('Olá', 'Hello', 'Hola') });
    expect(t('en', 'test.family.key' as never)).toBe('Hello');
    expect(hasMessage('test.family.key', 'es')).toBe(true);
    expect(catalogKeys('pt-BR')).toContain('test.family.key');
    registerMessages({ 'test.family.key': L('Olá', 'Hello', 'Hola') });
    expect(() => registerMessages({ 'test.family.key': L('Oi', 'Hi', 'Hola') })).toThrow(/twice/);
  });
});
