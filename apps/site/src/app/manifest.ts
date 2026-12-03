import { BRAND_NAME } from '@af/config/brand';
import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: BRAND_NAME,
    short_name: BRAND_NAME.split(' ')[0] ?? BRAND_NAME,
    start_url: '/',
    display: 'standalone',
    background_color: '#0A0B0F',
    theme_color: '#0A0B0F',
    icons: [{ src: '/logo.svg', sizes: 'any', type: 'image/svg+xml' }],
  };
}
