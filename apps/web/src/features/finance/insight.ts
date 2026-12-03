import type { MessageKey, TFunction } from '@/i18n';
import { money, percentBp } from './format';
import type { Insight } from './types';

/** The sentence of a Finance AI finding, from its code and parameters (money in its own currency). */
export function insightText(t: TFunction, i: Insight, locale: string): string {
  const p = i.params;
  const num = (k: string) => (typeof p[k] === 'number' ? p[k] : 0);
  const str = (k: string) => (typeof p[k] === 'string' ? p[k] : '');
  const amount = i.money ? money(i.money.amountCents, i.money.currency, locale) : '';
  return t(`finance.insight.${i.code}` as MessageKey, {
    count: num('count'),
    days: num('days'),
    procedure: str('procedure') || t('finance.procedure.unnamed'),
    margin: percentBp(num('marginBp'), locale),
    from: percentBp(num('fromBp'), locale),
    to: percentBp(num('toBp'), locale),
    amount,
  });
}
