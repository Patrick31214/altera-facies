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

let lastStep = 0;

/** A TOTP code for a step never used before in this run (codes are single-use per step). */
export async function freshTotp(secret: string = DEV.totpSecret): Promise<string> {
  let step = Math.floor(Date.now() / 30_000);
  if (step <= lastStep) {
    await new Promise((r) => setTimeout(r, (lastStep + 1) * 30_000 - Date.now() + 100));
    step = Math.floor(Date.now() / 30_000);
  }
  lastStep = step;
  return new TOTP({ secret: Secret.fromBase32(secret) }).generate();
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
  await page.getByLabel('Código').fill(await freshTotp(secret));
  await page.getByRole('button', { name: 'Verificar' }).click();
  await page.waitForURL(/\/inicio/);
}

/** A unique suffix so tests can run repeatedly against the same database. */
export const unique = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;

export { base as test, expect };
