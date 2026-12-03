import { type CountryTab } from '../CountryOverlay';

export const CONTINENTS = ['AF', 'AN', 'AS', 'EU', 'NA', 'OC', 'SA'] as const;

export type Continent = (typeof CONTINENTS)[number];

export const TABS: readonly CountryTab[] = ['vendas', 'idioma', 'pagamentos', 'precos', 'uso', 'formatos'];
