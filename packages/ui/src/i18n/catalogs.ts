import { en } from './en';
import { es } from './es';
import { ptBR } from './pt-BR';
import type { UiLocale, UiMessages } from './types';

/**
 * Every catalog. Import it on the server (or in tests) and pass the active one as `catalog` to
 * NacreProvider, so client bundles never carry the languages the user is not reading.
 */
export const uiCatalogs: Readonly<Record<UiLocale, UiMessages>> = { 'pt-BR': ptBR, en, es };
