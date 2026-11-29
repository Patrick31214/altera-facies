import type { Translations } from '../types';

// Texts of the founder screens. pt-BR is the source; en and es define the same keys.
export const ptBR = {
  'founder.title': 'founder',
} as const;

export const en: Translations<typeof ptBR> = {
  'founder.title': 'founder',
};

export const es: Translations<typeof ptBR> = {
  'founder.title': 'founder',
};
