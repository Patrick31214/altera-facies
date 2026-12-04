import path from 'node:path';
import type { NextConfig } from 'next';

const API = process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4000';

const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'X-Frame-Options', value: 'DENY' },
  // The camera only sends a photo to the clinic (Care AI); nothing else is used.
  { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=(), payment=()' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
];

/** The patient portal: a PWA on its own origin; the API is served under /v1, as in the web app. */
const config: NextConfig = {
  reactStrictMode: true,
  agentRules: false,
  poweredByHeader: false,
  output: 'standalone',
  // Monorepo: trace dependencies from the repository root into the standalone output.
  outputFileTracingRoot: path.join(import.meta.dirname, '../../'),
  transpilePackages: ['@af/ui', '@af/sdk', '@af/config', '@af/pwa'],
  // The API on the same origin under /v1 (Caddy in production, this rewrite in development).
  rewrites() {
    return Promise.resolve([{ source: '/v1/:path*', destination: `${API}/v1/:path*` }]);
  },
  headers() {
    return Promise.resolve([
      { source: '/:path*', headers: securityHeaders },
      // The service worker is never cached by HTTP (safe update flow) and controls the whole portal.
      { source: '/sw.js', headers: [{ key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' }, { key: 'Service-Worker-Allowed', value: '/' }] },
    ]);
  },
};

export default config;
