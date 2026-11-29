import type { MessageKey, TFunction, TParams } from '@/i18n';

/** Picks the singular or plural message for a count (pt-BR, en and es: singular only for 1). */
export function plural(
  t: TFunction,
  count: number,
  one: MessageKey,
  other: MessageKey,
  params: TParams = {},
): string {
  return t(count === 1 ? one : other, { ...params, count });
}
