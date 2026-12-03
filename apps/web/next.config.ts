import path from 'node:path';
import type { NextConfig } from 'next';

const API = process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4000';

const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'X-Frame-Options', value: 'DENY' },
  // Build 2: the camera (standardized photos) and the microphone (Voice Clinic) are used by this app only.
  { key: 'Permissions-Policy', value: 'camera=(self), microphone=(self), geolocation=(), payment=()' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
];

const config: NextConfig = {
  reactStrictMode: true,
  agentRules: false,
  poweredByHeader: false,
  output: 'standalone',
  // Monorepo: trace dependencies from the repository root into the standalone output.
  outputFileTracingRoot: path.join(import.meta.dirname, '../../'),
  transpilePackages: ['@af/ui', '@af/sdk', '@af/config', /* Build 2 */ '@af/pwa'],
  // The API is served on the same origin under /v1 (Caddy in production, this rewrite in development).
  rewrites() {
    return Promise.resolve([{ source: '/v1/:path*', destination: `${API}/v1/:path*` }]);
  },
  headers() {
    return Promise.resolve([
      { source: '/:path*', headers: securityHeaders },
      // Build 3B: the camera (and the microphone for recorded explanations) on the 3D capture and AR mirror
      // screens only; frames never leave the device. Later entries override the global policy for these paths.
      ...['/estudio-3d/:path*', '/face-ai/:path*', '/espelho-ar', '/espelho-ar/:path*', '/dev/captura', '/dev/espelho-ar'].map((source) => ({
        source,
        headers: [{ key: 'Permissions-Policy', value: 'camera=(self), microphone=(self), geolocation=(), payment=()' }],
      })),
      // Build 3B: self-hosted MediaPipe (WASM and model), versioned URLs, cached for a year.
      { source: '/vendor/mediapipe/:file*', headers: [{ key: 'Cross-Origin-Resource-Policy', value: 'same-origin' }] },
      // Build 2: the service worker is never cached by HTTP (safe update flow) and controls the whole app.
      { source: '/sw.js', headers: [{ key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' }, { key: 'Service-Worker-Allowed', value: '/' }] },
    ]);
  },
};

export default config;
