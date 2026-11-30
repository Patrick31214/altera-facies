import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { DEV, expect, signIn, test } from './fixtures';

const run = promisify(execFile);
const repoRoot = resolve(import.meta.dirname, '../../..');

test('the Founder is created once: a second bootstrap is refused', async () => {
  const result = await run('pnpm', ['--silent', 'founder:bootstrap'], {
    cwd: repoRoot,
    env: { ...process.env, FOUNDER_EMAIL: 'second-founder@example.com', FOUNDER_NAME: 'Impostor', FOUNDER_PASSWORD: 'a long and strong password 99' },
  }).then(
    (r) => ({ code: 0, out: r.stdout + r.stderr }),
    (e: { code: number; stdout: string; stderr: string }) => ({ code: e.code, out: e.stdout + e.stderr }),
  );
  expect(result.code).not.toBe(0);
  expect(result.out).toContain('The Founder already exists');
});

test('the Founder signs in with TOTP and reaches the Founder console', async ({ page }) => {
  await signIn(page, DEV.founder);
  await page.goto('/founder');
  await expect(page).toHaveURL(/\/founder$/);
  await expect(page.getByRole('navigation').getByText('Planos e preços')).toBeVisible();
});

test('people without platform access cannot open the Founder console', async ({ page }) => {
  await signIn(page, DEV.finance);
  const response = await page.goto('/founder');
  expect(response?.status()).toBe(404);
});
