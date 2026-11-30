import { closeSync, openSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test as base, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';

/** Development seed accounts (apps/api/scripts/seed.ts). */
export const DEV = {
  password: process.env.SEED_PASSWORD ?? 'altera-dev-password-2026',
  totpSecret: process.env.SEED_TOTP_SECRET ?? 'KVKFKRCPNZQUYMLXOVYDSQKJKZDTSRLD',
  founder: process.env.SEED_FOUNDER_EMAIL ?? 'founder@altera.local',
  owner: 'marina@aurora.local',
  unitManager: 'carla@aurora.local',
  professional: 'rafael@aurora.local',
  reception: 'bianca@aurora.local',
  finance: 'lucas@aurora.local',
  support: 'suporte@altera.local',
};

/**
 * A TOTP code for a time step not used before by anyone signing in as `account` (codes are
 * single-use per step on the server). An exclusive lock file per account and step makes this
 * safe across parallel Playwright processes.
 */
export async function freshTotp(secret: string = DEV.totpSecret, account = 'default'): Promise<string> {
  for (;;) {
    const step = Math.floor(Date.now() / 30_000);
    try {
      closeSync(openSync(join(tmpdir(), `af-totp-${account.replace(/[^a-z0-9]/gi, '_')}-${step}`), 'wx'));
      return new TOTP({ secret: Secret.fromBase32(secret) }).generate({ timestamp: step * 30_000 + 1_000 });
    } catch {
      await new Promise((r) => setTimeout(r, (step + 1) * 30_000 - Date.now() + 200));
    }
  }
}

export function totpNow(secret: string): string {
  return new TOTP({ secret: Secret.fromBase32(secret) }).generate();
}

/** Signs in through the real screens: e-mail + password, then the TOTP code. */
export async function signIn(page: Page, email: string, password = DEV.password, secret = DEV.totpSecret): Promise<void> {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await page.waitForURL(/\/entrar\/verificacao/);
  await page.getByLabel('Código').fill(await freshTotp(secret, email));
  await page.getByRole('button', { name: 'Verificar' }).click();
  await page.waitForURL(/\/inicio/);
}

/** A unique suffix so tests can run repeatedly against the same database. */
export const unique = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;

export { base as test, expect };
