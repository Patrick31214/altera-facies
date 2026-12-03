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

/** Signs in through the real screens: e-mail + password, then the TOTP code; waits for the landing page. */
export async function signIn(page: Page, email: string, password = DEV.password, secret = DEV.totpSecret, landing: RegExp = /\/inicio/): Promise<void> {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await page.waitForURL(/\/entrar\/verificacao/);
  await page.getByLabel('Código').fill(await freshTotp(secret, email));
  await page.getByRole('button', { name: 'Verificar' }).click();
  await page.waitForURL(landing);
}

/**
 * Chooses the unit the app works in (the selector at the top keeps it in the af_org/af_clinic
 * cookies): needed for accounts that belong to more than one unit, such as the owner.
 */
export async function useUnit(page: Page, clinicName = 'Aurora Centro', organizationName = 'Clínica Aurora'): Promise<{ orgId: string; clinicId: string }> {
  const session = (await (await page.request.get('/v1/auth/session')).json()) as { memberships: { organizationId: string; organizationName: string; clinics: { id: string; name: string }[] }[] };
  const m = session.memberships.find((x) => x.organizationName === organizationName)!;
  const clinicId = m.clinics.find((c) => c.name === clinicName)!.id;
  const host = new URL(page.url()).hostname;
  await page.context().addCookies([
    { name: 'af_org', value: m.organizationId, domain: host, path: '/' },
    { name: 'af_clinic', value: clinicId, domain: host, path: '/' },
  ]);
  return { orgId: m.organizationId, clinicId };
}

/**
 * Accepts an invitation link as a brand-new account through the real screens: name and password on
 * /convite/<token>, then the mandatory authenticator setup on /entrar/configurar-2fa and the
 * recovery codes. Returns the password and the TOTP secret of the new account.
 */
export async function acceptInvitationAsNewAccount(page: Page, link: string, email: string): Promise<{ password: string; secret: string }> {
  await page.goto(new URL(link).pathname);
  const password = `uma frase longa ${unique()}`;
  await page.getByLabel('Crie uma senha').fill(password);
  await page.getByRole('button', { name: 'Criar conta' }).click();
  await page.waitForURL(/\/entrar\/configurar-2fa/);
  await page.getByRole('button', { name: 'Continuar' }).click();
  const secret = (await page.getByLabel('Chave do aplicativo autenticador').innerText()).replace(/\s+/g, '');
  await page.getByLabel('Código de 6 dígitos').fill(await freshTotp(secret, email));
  await page.getByRole('button', { name: 'Confirmar e ativar' }).click();
  await expect(page.getByRole('list', { name: 'Códigos de recuperação' }).getByRole('listitem')).toHaveCount(10);
  await page.getByRole('checkbox', { name: /Guardei meus códigos/ }).click();
  await page.getByRole('button', { name: 'Continuar para o sistema' }).click();
  await page.waitForURL(/\/inicio/);
  return { password, secret };
}

/** A unique suffix so tests can run repeatedly against the same database. */
export const unique = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;

export { base as test, expect };
