import { type CountryFilters } from '../CountriesView';
import { CONTINENTS, type Continent } from './shared';

export function countryFiltersOf(sp: Record<string, string | string[] | undefined>): CountryFilters {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';
  const continent = one(sp.continente).toUpperCase();
  const sale = one(sp.vendas);
  return {
    q: one(sp.q).slice(0, 80),
    continent: (CONTINENTS as readonly string[]).includes(continent) ? (continent as Continent) : null,
    sale: sale === 'ligadas' ? 'on' : sale === 'desligadas' ? 'off' : null,
  };
}
