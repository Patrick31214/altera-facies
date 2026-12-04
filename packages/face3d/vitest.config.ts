import { vitestConfig } from '@af/config/vitest';

export default vitestConfig({
  coverage: {
    provider: 'v8',
    include: ['src/**/*.ts'],
    exclude: ['src/**/*.test.ts', 'src/index.ts', 'src/types.ts', 'src/test/**'],
    reporter: ['text', 'json-summary'],
    // The whole package is geometry that clinical screens rely on: at least 95% of branches are exercised.
    thresholds: { branches: 95, lines: 95, functions: 95, statements: 95 },
  },
});
