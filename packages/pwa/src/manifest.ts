import { BRAND_NAME } from '@af/config/brand';

/**
 * The web app manifest (law 20: installable on every phone). The name comes from the brand
 * config; theme colours are porcelain (clinic work) and theatre (dark surfaces).
 */
export const PORCELAIN = '#F4F0EB';
export const THEATRE = '#0A0B0F';

export interface ManifestOptions {
  readonly app: 'web' | 'portal';
  readonly lang: string;
  readonly startUrl: string;
  readonly description: string;
  /** Web app only: receive photos shared from the phone (Compartilhar → app). */
  readonly shareTarget?: boolean;
  readonly shortcuts?: readonly { name: string; url: string }[];
}

export interface WebManifest {
  name: string;
  short_name: string;
  description: string;
  id: string;
  start_url: string;
  scope: string;
  display: 'standalone';
  display_override: string[];
  orientation: 'any';
  background_color: string;
  theme_color: string;
  lang: string;
  dir: 'ltr';
  categories: string[];
  prefer_related_applications: false;
  icons: { src: string; sizes: string; type: string; purpose: 'any' | 'maskable' | 'monochrome' }[];
  shortcuts?: { name: string; url: string; icons: { src: string; sizes: string; type: string }[] }[];
  share_target?: { action: string; method: 'POST'; enctype: 'multipart/form-data'; params: { title: string; text: string; files: { name: string; accept: string[] }[] } };
}

export function buildManifest(o: ManifestOptions): WebManifest {
  const short = BRAND_NAME.split(' ')[0] ?? BRAND_NAME;
  return {
    name: o.app === 'portal' ? `${BRAND_NAME} · Paciente` : BRAND_NAME,
    short_name: short,
    description: o.description,
    id: o.app === 'portal' ? '/portal' : '/',
    start_url: o.startUrl,
    scope: '/',
    display: 'standalone',
    display_override: ['window-controls-overlay', 'standalone'],
    orientation: 'any',
    background_color: PORCELAIN,
    theme_color: PORCELAIN,
    lang: o.lang,
    dir: 'ltr',
    categories: ['medical', 'health', 'business'],
    prefer_related_applications: false,
    icons: [
      { src: '/pwa/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/pwa/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/pwa/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      { src: '/pwa/badge-96.png', sizes: '96x96', type: 'image/png', purpose: 'monochrome' },
    ],
    ...(o.shortcuts?.length ? { shortcuts: o.shortcuts.map((s) => ({ ...s, icons: [{ src: '/pwa/icon-192.png', sizes: '192x192', type: 'image/png' }] })) } : {}),
    ...(o.shareTarget
      ? { share_target: { action: '/compartilhar', method: 'POST' as const, enctype: 'multipart/form-data' as const, params: { title: 'title', text: 'text', files: [{ name: 'files', accept: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] }] } } }
      : {}),
  };
}
