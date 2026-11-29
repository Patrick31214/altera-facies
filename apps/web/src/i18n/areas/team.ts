import type { Translations } from '../types';

// Texts of the team screens. pt-BR is the source; en and es define the same keys.
export const ptBR = {
  'team.title': 'team',
} as const;

export const en: Translations<typeof ptBR> = {
  'team.title': 'team',
};

export const es: Translations<typeof ptBR> = {
  'team.title': 'team',
};
