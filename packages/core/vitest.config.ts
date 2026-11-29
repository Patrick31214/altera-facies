import { vitestConfig } from '@af/config/vitest';

export default vitestConfig({
  globalSetup: ['./test/global-setup.ts'],
  coverage: {
    provider: 'v8',
    include: ['src/**/*.ts'],
    exclude: ['src/**/*.test.ts', 'src/index.ts'],
    reporter: ['text-summary', 'json-summary'],
    thresholds: {
      // Quality bar: at least 95% branch coverage for authentication and permissions.
      'src/permissions/**': { branches: 95, lines: 95 },
      'src/auth/**': { branches: 95, lines: 95 },
    },
  },
});
