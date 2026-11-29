/**
 * Nacre design tokens — the single typed source of every colour, radius, shadow, spacing and type value.
 *
 * The raw palette below is copied exactly from docs/brief/design.md. Components never read the raw palette:
 * they read the semantic CSS custom properties (`--af-*`) declared per theme in `styles/tokens.css`,
 * whose values are mirrored in `themes` here (a test keeps both files in sync).
 *
 * A few semantic values are AA-safe derivations of a palette colour (slightly darker on light surfaces,
 * slightly lighter on dark ones) so that small text keeps a WCAG 2.2 contrast of at least 4.5:1.
 * The palette colour itself stays exact and is still used for icons, bars, dots and large type.
 */

/** Light "clinic" palette (clinic work). */
export const clinicPalette = {
  porcelain: '#F4F0EB',
  porcelain2: '#EEE8E1',
  card: '#FFFFFF',
  line: '#E7E0D8',
  line2: '#F0EBE5',
  ink: '#16171C',
  ink2: '#3A3B44',
  muted: '#77737E',
  muted2: '#A7A3AE',
} as const;

/** Dark "theatre" palette (3D Studio, AR, scan, Copilot, Founder accents). */
export const theatrePalette = {
  d0: '#0A0B0F',
  d1: '#101117',
  d2: '#161821',
  d3: '#1E2130',
  line: '#262938',
  text: '#ECE9F3',
  muted: '#9C99AA',
  muted2: '#6C6979',
} as const;

/** Mother-of-pearl gradient stops (brand accents and highlight buttons). Angle: 118°. */
export const pearl = {
  angle: 118,
  soft: ['#F6C9D6', '#DCCDF7', '#BDE9DF'],
  strong: ['#F2B9CA', '#C9B8F5', '#A7E0D3'],
} as const;

export const pearlGradient = {
  soft: `linear-gradient(${pearl.angle}deg, ${pearl.soft.join(', ')})`,
  strong: `linear-gradient(${pearl.angle}deg, ${pearl.strong.join(', ')})`,
} as const;

/** Semantic colours (ok = jade, warning = amber, danger = signal) with their backgrounds. */
export const semanticPalette = {
  ok: { color: '#1F9B84', background: '#E2F3EE' },
  warn: { color: '#C98A22', background: '#FAF0DC' },
  danger: { color: '#D9444E', background: '#FBE7E8' },
} as const;

/** Clinical product colours. */
export const clinicalPalette = {
  toxin: { color: '#7F6BE6', background: '#EEEAFD' },
  filler: { color: '#2FAE98', background: '#E0F4F0' },
} as const;

/** Anatomy legend colours. */
export const anatomyPalette = {
  artery: '#E0414C',
  vein: '#3F6FF0',
  nerve: '#E8B730',
  muscle: '#C65A5C',
  fat: '#EFB25E',
  smas: '#C9C0EA',
  bone: '#E9DFCD',
} as const;

export type AnatomyLayer = keyof typeof anatomyPalette;

/**
 * AA-safe derivations (see the file header). Each is the closest colour to its source, moving only in
 * lightness along the same hue, that reaches the stated contrast on every surface it is used on.
 */
export const accessibleColors = {
  /** `muted` #77737E reaches only 4.08:1 on porcelain → small muted text on light uses this (≥4.5:1 on porcelain, porcelain-2 and card). */
  clinicTextMuted: '#6B6771',
  /** Pill / small text on the semantic light backgrounds (≥4.5:1 on the tint, on card and on porcelain). */
  okText: '#187A68',
  warnText: '#926419',
  dangerText: '#BE3C44',
  toxinText: '#6D5BC5',
  fillerText: '#217A6A',
  /** White label on a solid danger button: #D9444E gives 4.30:1, this gives ≥4.5:1. */
  dangerSolid: '#D2424C',
  /** Boundary of checkboxes, radios and switch tracks (≥3:1 non-text contrast, WCAG 1.4.11). */
  clinicControlBorder: '#898581',
  theatreControlBorder: '#696B76',
  /** Secondary text on theatre, halfway between `text` and `muted`. */
  theatreText2: '#C4C1CF',
  /** Semantic and clinical text/tints on theatre surfaces (≥4.5:1 text on tint). */
  theatreOkText: '#2CA18B',
  theatreOkBg: '#172D31',
  theatreWarnText: '#C98A22',
  theatreWarnBg: '#332A21',
  theatreDangerText: '#E0646D',
  theatreDangerBg: '#351F28',
  theatreToxinText: '#9180E9',
  theatreToxinBg: '#272541',
  theatreFillerText: '#2FAE98',
  theatreFillerBg: '#1A3034',
  /** Focus ring on theatre (lilac pearl stop, ≥8.8:1 on every dark surface). */
  theatreFocus: '#C9B8F5',
} as const;

export const radius = {
  window: 18,
  card: 14,
  control: 12,
  small: 8,
  pill: 9999,
} as const;

export const shadow = {
  /** The warm Nacre shadow, as specified. */
  warm: '0 1px 2px rgba(30,20,10,.06), 0 18px 50px rgba(40,28,18,.14)',
  /** A quieter step for resting cards. */
  card: '0 1px 2px rgba(30,20,10,.05), 0 6px 18px rgba(40,28,18,.06)',
  theatre: '0 1px 2px rgba(0,0,0,.4), 0 18px 50px rgba(0,0,0,.45)',
} as const;

/** 4 px spacing scale. */
export const space = {
  0: 0,
  1: 4,
  2: 8,
  3: 12,
  4: 16,
  5: 20,
  6: 24,
  7: 28,
  8: 32,
  10: 40,
  12: 48,
  16: 64,
} as const;

export const fontFamily = {
  title: "'Cardo', 'Iowan Old Style', 'Palatino Linotype', Georgia, serif",
  ui: "'Inter Variable', 'Inter', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  /** "Inter Display" = Inter with the optical-size axis at 32. */
  display: "'Inter Variable', 'Inter', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  mono: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
} as const;

export const fontFeatures = {
  ui: "'cv11', 'ss01'",
  figures: "'cv11', 'ss01', 'tnum'",
  displayVariation: "'opsz' 32",
} as const;

/** Type scale in px. */
export const fontSize = {
  '2xs': 11,
  xs: 12,
  sm: 13,
  md: 14,
  lg: 16,
  xl: 20,
  '2xl': 24,
  '3xl': 30,
  '4xl': 40,
  '5xl': 56,
} as const;

export const lineHeight = {
  tight: 1.15,
  snug: 1.3,
  normal: 1.5,
} as const;

export const motion = {
  fast: '120ms',
  base: '180ms',
  slow: '280ms',
  easing: 'cubic-bezier(.2,.7,.2,1)',
} as const;

export const zIndex = {
  sticky: 10,
  drawer: 40,
  overlay: 50,
  popover: 60,
  toast: 70,
  tooltip: 80,
} as const;

export type ThemeName = 'clinic' | 'theatre';

/**
 * Semantic custom properties per theme (name without the `--af-` prefix → value).
 * Mirrored exactly in styles/tokens.css.
 */
export const themes = {
  clinic: {
    bg: clinicPalette.porcelain,
    'bg-2': clinicPalette.porcelain2,
    surface: clinicPalette.card,
    'surface-2': clinicPalette.line2,
    'surface-3': clinicPalette.porcelain2,
    border: clinicPalette.line,
    'border-2': clinicPalette.line2,
    'border-control': accessibleColors.clinicControlBorder,
    text: clinicPalette.ink,
    'text-2': clinicPalette.ink2,
    'text-muted': accessibleColors.clinicTextMuted,
    'text-disabled': clinicPalette.muted2,
    icon: clinicPalette.ink2,
    'icon-muted': clinicPalette.muted,
    accent: clinicPalette.ink,
    'on-accent': clinicPalette.card,
    'nav-active': clinicPalette.ink,
    'on-nav-active': clinicPalette.card,
    focus: clinicPalette.ink,
    'ok-text': accessibleColors.okText,
    'ok-bg': semanticPalette.ok.background,
    'ok-solid': semanticPalette.ok.color,
    'warn-text': accessibleColors.warnText,
    'warn-bg': semanticPalette.warn.background,
    'warn-solid': semanticPalette.warn.color,
    'danger-text': accessibleColors.dangerText,
    'danger-bg': semanticPalette.danger.background,
    'danger-solid': accessibleColors.dangerSolid,
    'toxin-text': accessibleColors.toxinText,
    'toxin-bg': clinicalPalette.toxin.background,
    'toxin-solid': clinicalPalette.toxin.color,
    'filler-text': accessibleColors.fillerText,
    'filler-bg': clinicalPalette.filler.background,
    'filler-solid': clinicalPalette.filler.color,
    'ink-pill-bg': clinicPalette.ink,
    'ink-pill-text': clinicPalette.card,
    'bubble-out': clinicPalette.ink,
    'on-bubble-out': clinicPalette.card,
    'chart-line': pearl.strong[1],
    track: clinicPalette.porcelain2,
  },
  theatre: {
    bg: theatrePalette.d1,
    'bg-2': theatrePalette.d0,
    surface: theatrePalette.d2,
    'surface-2': theatrePalette.d3,
    'surface-3': theatrePalette.d3,
    border: theatrePalette.line,
    'border-2': theatrePalette.d3,
    'border-control': accessibleColors.theatreControlBorder,
    text: theatrePalette.text,
    'text-2': accessibleColors.theatreText2,
    'text-muted': theatrePalette.muted,
    'text-disabled': theatrePalette.muted2,
    icon: accessibleColors.theatreText2,
    'icon-muted': theatrePalette.muted,
    accent: theatrePalette.text,
    'on-accent': theatrePalette.d0,
    'nav-active': theatrePalette.d3,
    'on-nav-active': theatrePalette.text,
    focus: accessibleColors.theatreFocus,
    'ok-text': accessibleColors.theatreOkText,
    'ok-bg': accessibleColors.theatreOkBg,
    'ok-solid': semanticPalette.ok.color,
    'warn-text': accessibleColors.theatreWarnText,
    'warn-bg': accessibleColors.theatreWarnBg,
    'warn-solid': semanticPalette.warn.color,
    'danger-text': accessibleColors.theatreDangerText,
    'danger-bg': accessibleColors.theatreDangerBg,
    'danger-solid': accessibleColors.dangerSolid,
    'toxin-text': accessibleColors.theatreToxinText,
    'toxin-bg': accessibleColors.theatreToxinBg,
    'toxin-solid': clinicalPalette.toxin.color,
    'filler-text': accessibleColors.theatreFillerText,
    'filler-bg': accessibleColors.theatreFillerBg,
    'filler-solid': clinicalPalette.filler.color,
    'ink-pill-bg': theatrePalette.text,
    'ink-pill-text': theatrePalette.d0,
    'bubble-out': theatrePalette.text,
    'on-bubble-out': theatrePalette.d0,
    'chart-line': pearl.strong[1],
    track: theatrePalette.d3,
  },
} as const satisfies Record<ThemeName, Record<string, string>>;

export type SemanticToken = keyof (typeof themes)['clinic'];

/**
 * Every text/background (and non-text UI) pair the components actually render, with the WCAG 2.2 minimum
 * it must reach. The contrast test checks each one with the WCAG relative-luminance formula.
 */
export interface ContrastPair {
  readonly theme: ThemeName;
  readonly foreground: SemanticToken;
  readonly background: SemanticToken;
  /** 4.5 for body/small text, 3 for large text and UI component boundaries/states. */
  readonly minimum: 4.5 | 3;
}

const textOn = (theme: ThemeName, fgs: SemanticToken[], bgs: SemanticToken[]): ContrastPair[] =>
  fgs.flatMap((foreground) =>
    bgs.map((background) => ({ theme, foreground, background, minimum: 4.5 as const })),
  );

const uiOn = (theme: ThemeName, fgs: SemanticToken[], bgs: SemanticToken[]): ContrastPair[] =>
  fgs.flatMap((foreground) =>
    bgs.map((background) => ({ theme, foreground, background, minimum: 3 as const })),
  );

export const contrastPairs: readonly ContrastPair[] = (['clinic', 'theatre'] as const).flatMap((theme) => [
  ...textOn(theme, ['text', 'text-2', 'text-muted'], ['bg', 'bg-2', 'surface', 'surface-2', 'surface-3']),
  ...textOn(theme, ['on-accent'], ['accent']),
  ...textOn(theme, ['on-nav-active'], ['nav-active']),
  ...textOn(theme, ['ink-pill-text'], ['ink-pill-bg']),
  ...textOn(theme, ['on-bubble-out'], ['bubble-out']),
  ...textOn(theme, ['ok-text'], ['ok-bg']),
  ...textOn(theme, ['warn-text'], ['warn-bg']),
  ...textOn(theme, ['danger-text'], ['danger-bg', 'surface']),
  ...textOn(theme, ['toxin-text'], ['toxin-bg']),
  ...textOn(theme, ['filler-text'], ['filler-bg']),
  ...uiOn(theme, ['focus'], ['bg', 'bg-2', 'surface', 'surface-2']),
  ...uiOn(theme, ['border-control'], ['bg', 'surface', 'surface-2']),
  ...uiOn(theme, ['icon', 'icon-muted'], ['bg', 'surface', 'surface-2']),
  ...uiOn(theme, ['accent'], ['bg', 'surface']),
]);

/** White text on the solid danger button (light and theatre share it). */
export const extraContrastPairs = [
  { foreground: '#FFFFFF', background: accessibleColors.dangerSolid, minimum: 4.5 },
  { foreground: clinicPalette.ink, background: pearl.soft[0], minimum: 4.5 },
  { foreground: clinicPalette.ink, background: pearl.soft[1], minimum: 4.5 },
  { foreground: clinicPalette.ink, background: pearl.soft[2], minimum: 4.5 },
  { foreground: clinicPalette.ink, background: pearl.strong[1], minimum: 4.5 },
] as const;
