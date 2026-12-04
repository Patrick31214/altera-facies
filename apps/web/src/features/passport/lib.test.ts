import { describe, expect, it } from 'vitest';
import { catalogs, translator } from '@/i18n';
import { DEFAULT_SECTIONS, SECTIONS, accessCodeValid, calendarDay, entryLine, kindKey, linkTone, quantity, settingsProblem, validityLabel, validityOptions, type PassportEntry } from './lib';

const t = translator('pt-BR');

describe('validityOptions', () => {
  it('offers the standard steps under the maximum, plus the maximum itself', () => {
    expect(validityOptions(2160, 168)).toEqual([1, 24, 72, 168, 720, 2160]);
    expect(validityOptions(100, 24)).toEqual([1, 24, 72, 100]);
  });
  it('always includes a non-standard default inside the range', () => {
    expect(validityOptions(720, 48)).toEqual([1, 24, 48, 72, 168, 720]);
  });
  it('ignores a default above the maximum and never returns an empty list', () => {
    expect(validityOptions(24, 72)).toEqual([1, 24]);
    expect(validityOptions(0, 0)).toEqual([1]);
  });
});

describe('validityLabel', () => {
  it('says hours or days, singular and plural', () => {
    expect(validityLabel(t, 1)).toBe(t('passport.validity.hour'));
    expect(validityLabel(t, 5)).toBe(t('passport.validity.hours', { n: 5 }));
    expect(validityLabel(t, 24)).toBe(t('passport.validity.day'));
    expect(validityLabel(t, 168)).toBe(t('passport.validity.days', { n: 7 }));
  });
  it('marks the organization default', () => {
    expect(validityLabel(t, 168, 168)).toBe(t('passport.validity.default', { label: t('passport.validity.days', { n: 7 }) }));
    expect(validityLabel(t, 24, 168)).toBe(t('passport.validity.day'));
  });
});

describe('accessCodeValid', () => {
  it('accepts 4 to 12 letters or digits, ignoring spaces, dashes and case', () => {
    expect(accessCodeValid('ab12')).toBe(true);
    expect(accessCodeValid('AB-12 CD')).toBe(true);
    expect(accessCodeValid('ABCDEFGHIJKL')).toBe(true);
  });
  it('rejects short, long or symbol codes', () => {
    expect(accessCodeValid('ab1')).toBe(false);
    expect(accessCodeValid('ABCDEFGHIJKLM')).toBe(false);
    expect(accessCodeValid('AB@12')).toBe(false);
    expect(accessCodeValid('')).toBe(false);
  });
});

describe('linkTone and sections', () => {
  it('maps the status to a tone', () => {
    expect(linkTone('active')).toBe('ok');
    expect(linkTone('expired')).toBe('line');
    expect(linkTone('revoked')).toBe('err');
  });
  it('shares photos only when chosen', () => {
    expect(SECTIONS).toContain('photos');
    expect(DEFAULT_SECTIONS).not.toContain('photos');
  });
});

describe('entryLine', () => {
  const entry = (over: Partial<PassportEntry>): PassportEntry =>
    ({ applications: [], areas: [], procedure: null, ...over }) as unknown as PassportEntry;
  it('lists distinct products then distinct areas', () => {
    const e = entry({
      applications: [
        { productName: 'Botox', productKind: 'toxin' },
        { productName: 'Botox', productKind: 'toxin' },
        { productName: 'Hyalozima', productKind: 'hyaluronidase' },
      ] as unknown as PassportEntry['applications'],
      areas: [{ label: 'Glabela' }, { label: 'Testa' }, { label: 'Glabela' }] as unknown as PassportEntry['areas'],
    });
    expect(entryLine(e, t)).toBe('Botox, Hyalozima · Glabela, Testa');
  });
  it('falls back to the product kind, then to the procedure', () => {
    const kindOnly = entry({ applications: [{ productName: null, productKind: 'hyaluronidase' }] as unknown as PassportEntry['applications'] });
    expect(entryLine(kindOnly, t)).toBe(t(kindKey('hyaluronidase')));
    expect(entryLine(entry({ procedure: 'Limpeza de pele' }), t)).toBe('Limpeza de pele');
    expect(entryLine(entry({}), t)).toBe('');
  });
  it('has a message for every product kind it may name', () => {
    expect(catalogs['pt-BR'][kindKey('hyaluronidase')]).toBeTruthy();
  });
});

describe('formatting', () => {
  it('formats a calendar day without shifting it across time zones', () => {
    expect(calendarDay('2027-05-01', 'pt-BR')).toBe('01/05/2027');
    expect(calendarDay('2027-05-01', 'en')).toBe('05/01/2027');
  });
  it('formats quantities with up to two decimals', () => {
    expect(quantity(1.5, 'pt-BR')).toBe('1,5');
    expect(quantity(0.125, 'en')).toBe('0.13');
  });
});

describe('settingsProblem', () => {
  it('accepts valid rules', () => {
    expect(settingsProblem(90, 7)).toBeNull();
    expect(settingsProblem(7, 7)).toBeNull();
  });
  it('rejects a maximum outside 1–90 days', () => {
    expect(settingsProblem(0, 1)).toBe('max_range');
    expect(settingsProblem(91, 1)).toBe('max_range');
    expect(settingsProblem(1.5, 1)).toBe('max_range');
  });
  it('rejects an invalid or excessive default', () => {
    expect(settingsProblem(30, 0)).toBe('default_range');
    expect(settingsProblem(30, 2.5)).toBe('default_range');
    expect(settingsProblem(30, 31)).toBe('above_max');
  });
});
