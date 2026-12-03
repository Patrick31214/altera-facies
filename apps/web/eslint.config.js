import { next } from '@af/config/eslint';

export default [...next, { ignores: ['.next/**', 'playwright-report/**', 'test-results/**', 'next-env.d.ts', /* Build 2: generated */ 'public/sw.js'] }];
