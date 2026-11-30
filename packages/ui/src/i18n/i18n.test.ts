import { describe, expect, it } from 'vitest';
import { formatMessage, mergeMessages, resolveUiLocale, uiCatalogs } from './index';

function keysOf(value: unknown, prefix = ''): string[] {
  if (typeof value !== 'object' || value === null) return [prefix];
  return Object.entries(value).flatMap(([key, child]) => keysOf(child, prefix ? `${prefix}.${key}` : key));
}

describe('UI message catalogs', () => {
  const reference = keysOf(uiCatalogs['pt-BR']).sort();

  it.each(['en', 'es'] as const)('%s has exactly the pt-BR keys', (locale) => {
    expect(keysOf(uiCatalogs[locale]).sort()).toEqual(reference);
  });

  it.each(['pt-BR', 'en', 'es'] as const)('%s has no empty strings and keeps placeholders', (locale) => {
    const catalog = uiCatalogs[locale] as unknown as Record<string, Record<string, string>>;
    const base = uiCatalogs['pt-BR'] as unknown as Record<string, Record<string, string>>;
    for (const [section, values] of Object.entries(catalog)) {
      for (const [key, text] of Object.entries(values)) {
        expect(text.trim(), `${section}.${key}`).not.toBe('');
        const placeholders = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
        expect(placeholders(text), `${section}.${key}`).toEqual(placeholders(base[section]![key]!));
      }
    }
  });

  it('has the standard pt-BR texts', () => {
    const t = uiCatalogs['pt-BR'];
    expect(t.table.loadMore).toBe('Carregar mais');
    expect(t.common.comingSoon).toBe('Em breve');
    expect(t.common.saved).toBe('Alterações salvas');
    expect(t.simulation.watermark).toBe('simulação ilustrativa');
    expect(t.common.close).toBe('Fechar');
    expect(t.common.noResults).toBe('Nenhum resultado');
  });

  it('resolves locales and fills placeholders', () => {
    expect(resolveUiLocale('en-GB')).toBe('en');
    expect(resolveUiLocale('es-MX')).toBe('es');
    expect(resolveUiLocale('pt')).toBe('pt-BR');
    expect(resolveUiLocale(undefined)).toBe('pt-BR');
    expect(formatMessage('{used} de {limit}', { used: 'US$ 3,10', limit: 'US$ 5,00' })).toBe(
      'US$ 3,10 de US$ 5,00',
    );
    expect(formatMessage('{missing}', {})).toBe('{missing}');
  });

  it('merges overrides without losing other strings', () => {
    const merged = mergeMessages(uiCatalogs['pt-BR'], { common: { saved: 'Salvo' } });
    expect(merged.common.saved).toBe('Salvo');
    expect(merged.common.close).toBe('Fechar');
  });
});
