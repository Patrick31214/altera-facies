import { defineConfig, type ViteUserConfig } from 'vitest/config';

/**
 * Shared Vitest settings. Integration suites add `globalSetup` from @af/testing,
 * which starts (or connects to) a real PostgreSQL 17 and Valkey.
 */
export function vitestConfig(overrides: ViteUserConfig['test'] = {}): ViteUserConfig {
  return defineConfig({
    test: {
      include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
      environment: 'node',
      testTimeout: 30_000,
      hookTimeout: 120_000,
      pool: 'forks',
      ...overrides,
    },
  });
}
