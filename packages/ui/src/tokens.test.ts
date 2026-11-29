// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { contrastRatio } from './lib/contrast';
import {
  accessibleColors,
  anatomyPalette,
  clinicPalette,
  clinicalPalette,
  contrastPairs,
  extraContrastPairs,
  pearl,
  pearlGradient,
  semanticPalette,
  shadow,
  theatrePalette,
  themes,
} from './tokens';

const css = readFileSync(fileURLToPath(new URL('./styles/tokens.css', import.meta.url)), 'utf8');

/** Formatting-insensitive comparison (Prettier lowercases hex, adds spaces and leading zeros). */
function norm(value: string | undefined): string {
  return (value ?? '')
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/(^|[^\d])0\./g, '$1.');
}

function block(selector: string): string {
  const start = Math.max(css.indexOf(selector), css.indexOf(selector.replace(/"/g, "'")));
  if (start === -1) throw new Error(`Missing block ${selector}`);
  const open = css.indexOf('{', start);
  const close = css.indexOf('}', open);
  return css.slice(open + 1, close);
}

function declarations(body: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const match of body.matchAll(/--af-([\w-]+):\s*([^;]+);/g)) {
    map.set(match[1]!, match[2]!.trim());
  }
  return map;
}

describe('WCAG contrast formula', () => {
  it('matches known reference values', () => {
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 5);
    expect(contrastRatio('#FFFFFF', '#FFFFFF')).toBeCloseTo(1, 5);
    expect(contrastRatio('#777777', '#FFFFFF')).toBeCloseTo(4.48, 2);
  });
});

describe('token contrast (WCAG 2.2 AA)', () => {
  it.each(contrastPairs.map((p) => [`${p.theme}: ${p.foreground} on ${p.background}`, p] as const))(
    '%s',
    (_, pair) => {
      const palette = themes[pair.theme] as Record<string, string>;
      const fg = palette[pair.foreground]!;
      const bg = palette[pair.background]!;
      expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(pair.minimum);
    },
  );

  it.each(extraContrastPairs.map((p) => [`${p.foreground} on ${p.background}`, p] as const))(
    '%s',
    (_, pair) => {
      expect(contrastRatio(pair.foreground, pair.background)).toBeGreaterThanOrEqual(pair.minimum);
    },
  );

  it('documents why the AA-safe muted text exists', () => {
    // The palette `muted` stays exact but is below 4.5:1 on porcelain, so small text uses the derived value.
    expect(contrastRatio(clinicPalette.muted, clinicPalette.porcelain)).toBeLessThan(4.5);
    expect(contrastRatio(accessibleColors.clinicTextMuted, clinicPalette.porcelain)).toBeGreaterThanOrEqual(
      4.5,
    );
    expect(contrastRatio(accessibleColors.clinicTextMuted, clinicPalette.porcelain2)).toBeGreaterThanOrEqual(
      4.5,
    );
  });
});

describe('design.md palette is kept exact', () => {
  it('has every documented value', () => {
    expect(clinicPalette).toEqual({
      porcelain: '#F4F0EB',
      porcelain2: '#EEE8E1',
      card: '#FFFFFF',
      line: '#E7E0D8',
      line2: '#F0EBE5',
      ink: '#16171C',
      ink2: '#3A3B44',
      muted: '#77737E',
      muted2: '#A7A3AE',
    });
    expect(theatrePalette).toEqual({
      d0: '#0A0B0F',
      d1: '#101117',
      d2: '#161821',
      d3: '#1E2130',
      line: '#262938',
      text: '#ECE9F3',
      muted: '#9C99AA',
      muted2: '#6C6979',
    });
    expect(pearl.soft).toEqual(['#F6C9D6', '#DCCDF7', '#BDE9DF']);
    expect(pearl.strong).toEqual(['#F2B9CA', '#C9B8F5', '#A7E0D3']);
    expect(pearl.angle).toBe(118);
    expect(semanticPalette.ok).toEqual({ color: '#1F9B84', background: '#E2F3EE' });
    expect(semanticPalette.warn).toEqual({ color: '#C98A22', background: '#FAF0DC' });
    expect(semanticPalette.danger).toEqual({ color: '#D9444E', background: '#FBE7E8' });
    expect(clinicalPalette.toxin).toEqual({ color: '#7F6BE6', background: '#EEEAFD' });
    expect(clinicalPalette.filler).toEqual({ color: '#2FAE98', background: '#E0F4F0' });
    expect(anatomyPalette).toEqual({
      artery: '#E0414C',
      vein: '#3F6FF0',
      nerve: '#E8B730',
      muscle: '#C65A5C',
      fat: '#EFB25E',
      smas: '#C9C0EA',
      bone: '#E9DFCD',
    });
  });
});

describe('tokens.css mirrors tokens.ts', () => {
  it.each(['clinic', 'theatre'] as const)(
    'declares every %s semantic variable with the same value',
    (theme) => {
      const selector = theme === 'clinic' ? '[data-theme="clinic"]' : '[data-theme="theatre"]';
      const declared = declarations(block(selector));
      for (const [name, value] of Object.entries(themes[theme])) {
        expect(norm(declared.get(name)), `--af-${name}`).toBe(norm(value));
      }
    },
  );

  it('declares the raw palette, pearl gradients, radii and the warm shadow', () => {
    const root = declarations(block(':root {'));
    expect(norm(root.get('porcelain'))).toBe(norm(clinicPalette.porcelain));
    expect(norm(root.get('d0'))).toBe(norm(theatrePalette.d0));
    expect(norm(root.get('pearl-soft'))).toBe(norm(pearlGradient.soft));
    expect(norm(root.get('pearl-strong'))).toBe(norm(pearlGradient.strong));
    expect(root.get('radius-window')).toBe('18px');
    expect(root.get('radius-card')).toBe('14px');
    expect(root.get('radius-control')).toBe('12px');
    expect(root.get('radius-pill')).toBe('9999px');
    const clinic = declarations(block('[data-theme="clinic"]'));
    expect(norm(clinic.get('shadow'))).toBe(norm(shadow.warm));
    expect(shadow.warm).toBe('0 1px 2px rgba(30,20,10,.06), 0 18px 50px rgba(40,28,18,.14)');
  });
});
