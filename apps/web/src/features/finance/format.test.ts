import { describe, expect, it } from 'vitest';
import { translator } from '@/i18n';
import { bucketLabel, costOfMinutes, currencyOptions, day, marginTone, money, moneyCompact, percentBp, periodLabel, priceChangeBp, signedPercentBp, toMajor } from './format';
import { insightText } from './insight';
import type { Insight } from './types';

/** Whether a space precedes "%" varies with the runtime's locale data; compare without it. */
const pct = (s: string) => plain(s).replace(/ %/g, '%');
/** Intl separates currency symbols with a no-break space; compare on plain spaces. */
const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, ' ');

describe('money', () => {
  it('formats minor units in their own currency and precision', () => {
    expect(plain(money(123456, 'BRL', 'pt-BR'))).toBe('R$ 1.234,56');
    expect(plain(money(-5000, 'BRL', 'pt-BR'))).toBe('-R$ 50,00');
    expect(money(123456, 'USD', 'en')).toBe('$1,234.56');
    expect(plain(money(1500, 'JPY', 'pt-BR'))).toBe('JP¥ 1.500');
    expect(plain(money(1234, 'KWD', 'en'))).toBe('KWD 1.234');
  });

  it('rounds fractional cents before formatting', () => {
    expect(money(100.5, 'USD', 'en')).toBe('$1.01');
  });

  it('shows large amounts compactly and small ones in full', () => {
    expect(plain(moneyCompact(999_999, 'BRL', 'pt-BR'))).toBe('R$ 9.999,99');
    expect(plain(moneyCompact(21_460_000, 'BRL', 'pt-BR'))).toBe('R$ 214,6 mil');
    expect(moneyCompact(150_000_000, 'USD', 'en')).toBe('$1.5M');
    expect(plain(moneyCompact(20_000, 'JPY', 'pt-BR'))).toBe('JP¥ 20 mil');
  });

  it('converts to major units for editable fields', () => {
    expect(toMajor(12345, 'BRL')).toBe(123.45);
    expect(toMajor(12345, 'JPY')).toBe(12345);
    expect(toMajor(12345, 'KWD')).toBe(12.345);
  });

  it('lists currencies with the preferred ones first and no duplicates', () => {
    const opts = currencyOptions('pt-BR', ['BRL', '', 'USD', 'BRL']);
    expect(opts[0]?.value).toBe('BRL');
    expect(opts[1]?.value).toBe('USD');
    expect(opts.filter((o) => o.value === 'BRL')).toHaveLength(1);
    expect(opts[0]?.label).toContain('BRL ·');
    expect(opts.some((o) => o.value === 'EUR')).toBe(true);
  });
});

describe('percent and margins', () => {
  it('formats basis points', () => {
    expect(pct(percentBp(4250, 'pt-BR'))).toBe('42,5%');
    expect(percentBp(4250, 'en')).toBe('42.5%');
    expect(percentBp(-1000, 'en')).toBe('-10%');
    expect(percentBp(null, 'en')).toBe('—');
    expect(percentBp(3333, 'en', 0)).toBe('33%');
  });

  it('signs changes', () => {
    expect(signedPercentBp(1250, 'en')).toBe('+12.5%');
    expect(signedPercentBp(-300, 'en')).toBe('-3%');
    expect(signedPercentBp(0, 'en')).toBe('0%');
    expect(signedPercentBp(null, 'en')).toBe('—');
  });

  it('tones margins against the target', () => {
    expect(marginTone(null, 4000)).toBe('muted');
    expect(marginTone(-1, null)).toBe('danger');
    expect(marginTone(3000, 4000)).toBe('warn');
    expect(marginTone(4000, 4000)).toBe('ok');
    expect(marginTone(1000, null)).toBe('ok');
  });

  it('computes the price change of a suggestion', () => {
    expect(priceChangeBp({ currentPriceCents: 50000, suggestedPriceCents: 55000 })).toBe(1000);
    expect(priceChangeBp({ currentPriceCents: 30000, suggestedPriceCents: 20000 })).toBe(-3333);
    expect(priceChangeBp({ currentPriceCents: null, suggestedPriceCents: 20000 })).toBeNull();
    expect(priceChangeBp({ currentPriceCents: 0, suggestedPriceCents: 20000 })).toBeNull();
  });

  it('costs a session length at an hourly cost, rounding half away from zero', () => {
    expect(costOfMinutes(45, 12000)).toBe(9000);
    expect(costOfMinutes(1, 30)).toBe(1);
    expect(costOfMinutes(1, 90)).toBe(2);
    expect(costOfMinutes(1, -90)).toBe(-2);
    expect(costOfMinutes(0, 12000)).toBe(0);
  });
});

describe('days and buckets', () => {
  it('formats calendar days without shifting time zones', () => {
    expect(day('2026-12-03', 'pt-BR')).toBe('3 de dez');
    expect(day('2026-12-03', 'pt-BR', true)).toBe('3 de dez de 2026');
    expect(day('2026-01-01', 'en', true)).toBe('Jan 1, 2026');
  });

  it('labels series buckets by granularity', () => {
    expect(bucketLabel('2026-11-30', 'week', 'en')).toBe('Nov 30');
    expect(bucketLabel('2026-12-01', 'day', 'en')).toBe('Dec 1');
    expect(bucketLabel('2026-12', 'month', 'en')).toBe('Dec 26');
    expect(bucketLabel('2026-12', 'month', 'pt-BR')).toBe('dez de 26');
  });

  it('labels a period, with the start year only when it differs', () => {
    expect(periodLabel('2026-12-01', '2026-12-31', 'en')).toBe('Dec 1 – Dec 31, 2026');
    expect(periodLabel('2025-12-01', '2026-01-31', 'en')).toBe('Dec 1, 2025 – Jan 31, 2026');
  });
});

describe('insight sentences', () => {
  const base = { id: 'x', severity: 'warn' as const, href: '/financeiro', money: null };
  const t = translator('pt-BR');

  it('fills every finding from its parameters', () => {
    const overdue: Insight = { ...base, code: 'overdue_receivables', params: { count: 3, days: 15 }, money: { amountCents: 123400, currency: 'BRL' } };
    expect(plain(insightText(t, overdue, 'pt-BR'))).toBe('3 cobranças vencidas há mais de 15 dias somam R$ 1.234,00. Ver recebíveis.');
    const drop: Insight = { ...base, code: 'margin_drop', params: { procedure: 'Toxina', fromBp: 5000, toBp: 3500 } };
    expect(pct(insightText(t, drop, 'pt-BR'))).toBe('A margem de Toxina caiu de 50% para 35%. Ver custos.');
    const negative: Insight = { ...base, code: 'negative_margin', params: { procedure: 'Preenchimento', marginBp: -1250 } };
    expect(insightText(translator('en'), negative, 'en')).toBe('Preenchimento has a negative margin (-12.5%). See costs.');
  });

  it('names an unnamed procedure and tolerates missing parameters', () => {
    const noName: Insight = { ...base, code: 'procedure_without_price', params: {} };
    expect(insightText(t, noName, 'pt-BR')).toBe('Procedimento sem nome não tem preço. Ver a sugestão.');
    const wrongTypes: Insight = { ...base, code: 'open_suggestions', params: { count: 'três' } };
    expect(insightText(t, wrongTypes, 'pt-BR')).toBe('0 sugestões de preço esperam uma decisão.');
  });

  it('has a sentence for every finding code in every locale', () => {
    const codes: Insight['code'][] = ['overdue_receivables', 'overdue_expenses', 'negative_margin', 'margin_drop', 'price_below_cost', 'procedure_without_price', 'missing_rates', 'missing_lot_costs', 'open_suggestions'];
    for (const locale of ['pt-BR', 'en', 'es'] as const) {
      const tr = translator(locale);
      for (const code of codes) expect(insightText(tr, { ...base, code, params: { procedure: 'P' } }, locale)).not.toContain('finance.insight');
    }
  });
});
