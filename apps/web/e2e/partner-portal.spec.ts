import type { Browser, Page } from '@playwright/test';
import { DEV, expect, signIn, test } from './fixtures';

/**
 * Build 4 — the partner portal (/parceiro), signed in as the development seed's affiliate with a
 * portal account (Bia Santos, afiliada@altera.local — apps/api/scripts/seed-partners.ts): balances,
 * referral links with their numbers and the commission rule, a new link, and the commission
 * statement, payouts and tax-data sheets, each with its own URL and closing back to the portal.
 * Assertions never depend on how many links or entries other runs created.
 */
test.describe.configure({ mode: 'serial' });

const PARTNER = 'afiliada@altera.local';
let page: Page;

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  const context = await browser.newContext({ locale: 'pt-BR', timezoneId: 'America/Sao_Paulo', viewport: { width: 1440, height: 900 } });
  page = await context.newPage();
  // A partner-only account lands on its portal (older builds sent it to the clinic home).
  await signIn(page, PARTNER, DEV.password, DEV.totpSecret, /\/(parceiro|inicio)(\?|$)/);
});

test.afterAll(async () => {
  await page.context().close();
});

/** The referral links on the portal (the copy fields of "Seus links"). */
const linkFields = () => page.locator('#links').getByRole('textbox');

test('the portal shows the partner’s balances, referral links with their numbers and the commission rule', async () => {
  await page.goto('/parceiro');
  await expect(page).toHaveTitle(/Portal do parceiro/);
  await expect(page.getByRole('heading', { name: 'Olá, Bia Santos', level: 1 })).toBeVisible();
  for (const label of ['Disponível', 'Em carência', 'Ganho total', 'Repassado']) {
    await expect(page.getByText(label, { exact: true })).toBeVisible();
  }
  await expect(page.locator('.af-kpi, .founder-kpis').first()).toContainText(/R\$\s?\d/);

  const links = page.locator('#links');
  await expect(links.getByText('Seus links', { exact: true })).toBeVisible();
  await expect(links.getByRole('textbox', { name: 'BIASANTOS', exact: true })).toHaveValue(/\/r\/biasantos$/);
  await expect(links.getByText(/^\d+ cliques · \d+ cadastros · \d+ vendas$/).first()).toBeVisible();
  await expect(links.getByText(/^Sua regra: 20% recorrente por 12 meses/)).toBeVisible();

  await expect(page.locator('#indicacoes').getByText('Indicações', { exact: true }).first()).toBeVisible();
  const tax = page.locator('#dados-fiscais');
  await expect(tax.getByText('Dados fiscais e recebimento')).toBeVisible();
  await expect(tax.getByText('Chave Pix')).toBeVisible();
});

test('the partner creates another referral link and it appears with its own URL', async () => {
  await page.goto('/parceiro');
  await expect(linkFields().first()).toBeVisible();
  const before = new Set(await linkFields().evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value)));
  await page.locator('#links').getByRole('button', { name: 'Criar outro link' }).click();
  await expect.poll(async () => (await linkFields().evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).filter((v) => !before.has(v)).length).toBe(1);
  const created = (await linkFields().evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).find((v) => !before.has(v))!;
  expect(created).toMatch(/\/r\/[a-z0-9-]+$/);
  // A new link starts with no traffic.
  const code = /\/r\/([a-z0-9-]+)$/.exec(created)![1]!.toUpperCase();
  const row = page.locator('.pt-link').filter({ has: page.getByRole('textbox', { name: code, exact: true }) });
  await expect(row.getByText('0 cliques · 0 cadastros · 0 vendas')).toBeVisible();
});

test('the commission statement opens over the portal with its URL and closes back', async () => {
  await page.goto('/parceiro');
  await page.getByRole('link', { name: 'Ver extrato' }).click();
  await expect(page).toHaveURL(/\/parceiro\/ganhos$/);
  const sheet = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Ganhos' }) });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('table').or(sheet.getByText('Ninguém aqui ainda.')).first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(page).toHaveURL(/\/parceiro$/);
  await expect(page.getByRole('heading', { name: 'Olá, Bia Santos', level: 1 })).toBeVisible();
});

test('payouts and tax data open in their own sheets; saving tax data needs the fields first', async () => {
  await page.goto('/parceiro');
  await page.getByRole('link', { name: 'Ver repasses' }).click();
  await expect(page).toHaveURL(/\/parceiro\/repasses$/);
  const payouts = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Repasses' }) });
  await expect(payouts).toBeVisible();
  await expect(payouts.getByRole('table').or(payouts.getByText('Nenhum repasse ainda.')).first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/parceiro$/);

  await page.getByRole('link', { name: 'Editar dados' }).click();
  await expect(page).toHaveURL(/\/parceiro\/dados-fiscais$/);
  const tax = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Dados fiscais e recebimento' }) });
  await expect(tax).toBeVisible();
  const name = tax.getByLabel(/^Nome ou razão social/);
  await name.fill('');
  await expect(tax.getByRole('button', { name: 'Salvar' })).toBeDisabled();
  await tax.getByRole('button', { name: 'Cancelar' }).click();
  await expect(tax).toHaveCount(0);
  await expect(page).toHaveURL(/\/parceiro$/);
});

test('a partner account does not reach the Founder’s partner list', async () => {
  const response = await page.goto('/founder/afiliados');
  expect(response?.status()).toBe(404);
  await expect(page.getByText('Página não encontrada')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Afiliados e parceiros', level: 1 })).toHaveCount(0);
  await expect(page.getByRole('row').filter({ hasText: 'Ana Lopes' })).toHaveCount(0);
});
