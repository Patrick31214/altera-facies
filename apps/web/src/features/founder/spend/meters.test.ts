import { describe, expect, it } from 'vitest';
import { catalogs, translator } from '@/i18n';
// The core meter registry itself (what the API meters and prices), read only by this test.
import { METERS } from '../../../../../../packages/core/src/spend/meters';
import { METER_KEYS, METER_LABEL, METER_UNIT, meterLabel, meterUnit, pricePer } from './meters';

describe('Spend screen meters', () => {
  it('lists every meter of the core registry, in its order, and nothing else', () => {
    expect([...METER_KEYS]).toEqual(METERS.map((m) => m.key));
    expect(METER_KEYS).toContain('face_ai.analysis');
  });

  it('labels every meter and its unit in pt-BR, en and es', () => {
    for (const locale of ['pt-BR', 'en', 'es'] as const) {
      const messages = catalogs[locale];
      for (const key of METER_KEYS) {
        expect(messages[METER_LABEL[key]], `${locale} ${key}`).toBeTruthy();
        for (const unit of METER_UNIT[key]) expect(messages[unit], `${locale} ${key} ${unit}`).toBeTruthy();
      }
    }
  });

  it('uses the same label as the core registry', () => {
    for (const [locale, field] of [
      ['pt-BR', 'pt-BR'],
      ['en', 'en'],
      ['es', 'es'],
    ] as const) {
      const t = translator(locale);
      for (const m of METERS) expect(meterLabel(t, m.key), `${locale} ${m.key}`).toBe(m.label[field]);
    }
  });

  it('formats units and prices, singular and plural', () => {
    const t = translator('pt-BR');
    expect(meterLabel(t, '*')).toBe('Todos os medidores');
    expect(meterLabel(t, 'face_ai.analysis')).toBe('Face AI · análise');
    expect(meterUnit(t, 'face_ai.analysis')).toBe('análise');
    expect(meterUnit(t, 'face_ai.analysis', 2)).toBe('análises');
    expect(pricePer(t, 'ai.tokens.output', 'R$ 4,00', 1000, '1.000')).toContain('tokens');
    // A key the screen does not know (an old ledger row) is shown as is, never hidden.
    expect(meterLabel(t, 'legacy.meter')).toBe('legacy.meter');
    expect(meterUnit(t, 'legacy.meter')).toBe('');
    expect(meterLabel(t, 'toString')).toBe('toString');
  });
});
