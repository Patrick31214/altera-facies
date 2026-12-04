import localFont from 'next/font/local';

/**
 * Self-hosted fonts (Fontsource, SIL OFL 1.1), latin subset only on the critical path: next/font
 * preloads them, uses font-display: swap and size-adjusted fallbacks (no layout shift).
 */
export const cardo = localFont({
  src: [
    { path: '../../node_modules/@fontsource/cardo/files/cardo-latin-400-normal.woff2', weight: '400', style: 'normal' },
    { path: '../../node_modules/@fontsource/cardo/files/cardo-latin-400-italic.woff2', weight: '400', style: 'italic' },
  ],
  display: 'swap',
  variable: '--font-cardo',
  fallback: ['Iowan Old Style', 'Palatino Linotype', 'Georgia', 'serif'],
});

export const inter = localFont({
  src: [{ path: '../../node_modules/@fontsource-variable/inter/files/inter-latin-opsz-normal.woff2', weight: '100 900', style: 'normal' }],
  display: 'swap',
  variable: '--font-inter',
  fallback: ['system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif'],
});
