import { describe, expect, it } from 'vitest';
import { catalogs, messagesFor, translator } from './index';

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('portal catalogs (law 19)', () => {
  it('en and es have every pt-BR key, with the same placeholders, and no empty text', () => {
    const source = catalogs['pt-BR'];
    for (const locale of ['en', 'es'] as const) {
      const other = catalogs[locale];
      expect(Object.keys(other).sort()).toEqual(Object.keys(source).sort());
      for (const [key, text] of Object.entries(source)) {
        const translated = other[key as keyof typeof other];
        expect(translated.trim(), `${locale} ${key}`).not.toBe('');
        expect(placeholders(translated), `${locale} ${key}`).toEqual(placeholders(text));
      }
    }
  });

  it('fills placeholders and keeps unknown ones visible', () => {
    const t = translator('pt-BR');
    expect(t('home.hello', { name: 'Helena' })).toBe('Olá, Helena');
    expect(t('home.hello')).toBe('Olá, {name}');
    expect(translator('es')('shell.nav.home')).toBe('Inicio');
    expect(messagesFor('en')['shell.nav.home']).toBe('Home');
  });
});
