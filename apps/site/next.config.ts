import path from 'node:path';
import type { NextConfig } from 'next';

const API = process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4000';

// The Content-Security-Policy (with a per-request nonce) is set in src/proxy.ts.
const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), interest-cohort=(), browsing-topics=()' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
];

const config: NextConfig = {
  reactStrictMode: true,
  agentRules: false,
  poweredByHeader: false,
  output: 'standalone',
  outputFileTracingRoot: path.join(import.meta.dirname, '../../'),
  transpilePackages: ['@af/ui', '@af/config'],
  images: { formats: ['image/avif', 'image/webp'] },
  // The public API is reached on the same origin under /v1 (Caddy in production, this rewrite in development).
  rewrites() {
    return Promise.resolve([{ source: '/v1/:path*', destination: `${API}/v1/:path*` }]);
  },
  headers() {
    return Promise.resolve([
      { source: '/:path*', headers: securityHeaders },
      { source: '/(logo|logo-dark).svg', headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }] },
    ]);
  },
};

export default config;
