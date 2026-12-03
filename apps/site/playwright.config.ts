import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests of the public site against a running stack: the site on PLAYWRIGHT_SITE_URL
 * (port 3001) with the API behind its /v1 rewrite, and the worker writing e-mails to MAIL_OUTBOX_DIR.
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: process.env.PLAYWRIGHT_SITE_URL ?? 'http://localhost:3001',
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
    trace: 'off',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
  ],
});
