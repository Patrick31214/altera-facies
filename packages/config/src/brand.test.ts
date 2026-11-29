import { describe, expect, it } from 'vitest';
import { BRAND_NAME, brand, brandSlug, wordmarkOf } from './brand';

describe('brand', () => {
  it('splits the wordmark into upright and italic parts', () => {
    expect(wordmarkOf('Altera Facies')).toEqual({ upright: 'Altera', italic: 'Facies' });
    expect(wordmarkOf('  Nome   Final  Novo ')).toEqual({ upright: 'Nome', italic: 'Final Novo' });
    expect(wordmarkOf('Solo')).toEqual({ upright: 'Solo', italic: '' });
  });

  it('derives an ASCII slug', () => {
    expect(brandSlug('Clínica Ãurea')).toBe('clinica-aurea');
    expect(brand.slug).toBe(brandSlug(BRAND_NAME));
  });
});
