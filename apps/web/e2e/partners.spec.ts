import type { Browser, Page } from '@playwright/test';
import { DEV, expect, signIn, test, unique } from './fixtures';

/**
 * Build 4 — screen 16: the Founder registers an affiliate with a referral link, finds it in the
 * list, opens it over the list (its own URL) and sees the commission rules. Every run creates its
 * own affiliate, so the file can run repeatedly against the same seeded database.
 */
test.describe.configure({ mode: 'serial' });

let page: Page;
const field = (scope: Pick<Page, 'getByLabel'>, label: string) =>
  scope.getByLabel(new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( ?opcional)?( \\((obrigatório|opcional)\\))?$`));

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  const context = await browser.newContext({ locale: 'pt-BR', timezoneId: 'America/Sao_Paulo', viewport: { width: 1440, height: 900 } });
  page = await context.newPage();
  await signIn(page, DEV.founder);
});

test.afterAll(async () => {
  await page.context().close();
});

test('the Founder registers an affiliate with a referral code and sees it in the list', async () => {
  const id = unique();
  const name = `E2E Afiliada ${id}`;
  const code = `E2E${id}`.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 30);
  await page.goto('/founder/afiliados');
  await expect(page.getByRole('heading', { name: 'Afiliados e parceiros', level: 1 })).toBeVisible();
  await expect(page.getByText('Regra de comissão')).toBeVisible();
  await page.getByRole('link', { name: 'Novo afiliado' }).click();
  await expect(page).toHaveURL(/\/founder\/afiliados\/novo$/);
  const sheet = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Novo afiliado' }) });
  await field(sheet, 'Nome').fill(name);
  await field(sheet, 'E-mail').fill(`e2e-${id}@afiliados.test`);
  await field(sheet, 'Origem').fill('curso de HOF');
  await field(sheet, 'Código de indicação').fill(code);
  await sheet.getByRole('button', { name: 'Cadastrar' }).click();
  await expect(page.getByText('Cadastrado. O convite foi enviado.', { exact: true }).first()).toBeVisible();
  await expect(page).toHaveURL(/\/founder\/afiliados$/);

  const row = page.getByRole('row').filter({ hasText: name });
  await expect(row).toBeVisible();
  await row.getByRole('link').first().click();
  await expect(page).toHaveURL(/\/founder\/afiliados\/[0-9a-f-]{36}$/);
  const detail = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name }) });
  await expect(detail.getByText('convite pendente')).toBeVisible();
  await expect(detail.getByRole('textbox', { name: new RegExp(`^${code}`) })).toHaveValue(new RegExp(`/r/${code.toLowerCase()}$`));
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/founder\/afiliados$/);
});

test('the commission rules open over the list with their own URL', async () => {
  await page.goto('/founder/afiliados');
  await page.getByRole('link', { name: 'você define' }).click();
  await expect(page).toHaveURL(/\/founder\/afiliados\/regras$/);
  const sheet = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Regras de comissão' }) });
  await expect(sheet.getByText('Afiliados · padrão')).toBeVisible();
  await expect(sheet.getByRole('heading', { name: 'Programa' })).toBeVisible();
});

test('the partners tab lists the Smart Purchase partners', async () => {
  await page.goto('/founder/parceiros');
  await expect(page.getByText('Parceiros no Smart Purchase')).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'Distribuidora Vértice' })).toBeVisible();
});
