import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: { '@': path.join(import.meta.dirname, 'src'), 'server-only': path.join(import.meta.dirname, 'src/test/empty.ts') } },
  test: { include: ['src/**/*.test.ts'], environment: 'node' },
});
