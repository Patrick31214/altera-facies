import { type CountryTab } from '../CountryOverlay';
import { TABS } from './shared';

export function countryTabOf(v: string | string[] | undefined): CountryTab {
  const s = Array.isArray(v) ? v[0] : v;
  return (TABS as readonly string[]).includes(s ?? '') ? (s as CountryTab) : 'vendas';
}
