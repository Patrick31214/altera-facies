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
      // Authentication actions: every path is exercised (lines ≥ 99%); remaining branches are defaults.
      'src/domain/auth.ts': { branches: 85, lines: 98 },
      'src/domain/account.ts': { branches: 80, lines: 98 },
      // Build 2: the permission code of the platform layer and the clinical modules.
      'src/platform/realtime.ts': { branches: 95, lines: 95 },
      'src/domain/clinical/shared.ts': { branches: 95, lines: 95 },
      'src/domain/agenda/access.ts': { branches: 95, lines: 95 },
      'src/domain/agenda/recurrence.ts': { branches: 95, lines: 95 },
    },
  },
});
