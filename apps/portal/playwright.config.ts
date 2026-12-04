import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests of the patient portal. They run against a running stack (the portal on
 * PLAYWRIGHT_BASE_URL with its /v1 rewrite to the API, the web app on PLAYWRIGHT_WEB_URL for the
 * clinic side, the worker writing e-mails to MAIL_OUTBOX_DIR) with the development seed loaded.
 * The portal is mobile-first: the phone project is the main one.
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3002',
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
    trace: 'off',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'phone', use: { ...devices['Pixel 7'] } },
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 860 } } },
  ],
});
