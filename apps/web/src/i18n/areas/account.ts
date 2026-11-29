import type { Translations } from '../types';

// Texts of the account screens. pt-BR is the source; en and es define the same keys.
export const ptBR = {
  'account.title': 'account',
} as const;

export const en: Translations<typeof ptBR> = {
  'account.title': 'account',
};

export const es: Translations<typeof ptBR> = {
  'account.title': 'account',
};
