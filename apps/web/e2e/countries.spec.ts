import type { Browser, Page } from '@playwright/test';
import { DEV, expect, signIn, test } from './fixtures';

/**
 * Build 4 — the Founder's Países section: every country configured and off until launch; the
 * Founder prices a plan in a country, switches its sales on (with a reason) and off again. The
 * test leaves the country as it found it, so it can run repeatedly against the same database.
 */
test.describe.configure({ mode: 'serial' });

let page: Page;

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  const context = await browser.newContext({ locale: 'pt-BR', timezoneId: 'America/Sao_Paulo', viewport: { width: 1440, height: 900 } });
  page = await context.newPage();
  await signIn(page, DEV.founder);
});

test.afterAll(async () => {
  await page.context().close();
});

test('lists every country with Brazil on sale, and filters live in the URL', async () => {
  await page.goto('/founder/paises');
  await expect(page.getByRole('heading', { name: 'Países', level: 1 })).toBeVisible();
  const brazil = page.getByRole('row').filter({ has: page.getByRole('link', { name: 'Abrir Brasil' }) });
  await expect(brazil.getByText('ligadas')).toBeVisible();
  await page.getByRole('radio', { name: 'Desligadas' }).click();
  await expect(page).toHaveURL(/vendas=desligadas/);
  await page.getByRole('searchbox', { name: 'Buscar país, código ou moeda' }).fill('JPY');
  await page.getByRole('searchbox', { name: 'Buscar país, código ou moeda' }).press('Enter');
  await expect(page).toHaveURL(/q=JPY/);
  await expect(page.getByRole('link', { name: 'Abrir Japão' })).toBeVisible();
});

test('prices a plan in Japan, switches sales on and off, and closing returns to the filtered list', async () => {
  await page.getByRole('link', { name: 'Abrir Japão' }).click();
  await expect(page).toHaveURL(/\/founder\/paises\/jp/);
  let sheet = page.getByRole('dialog').filter({ hasText: 'Japão' });
  await expect(sheet.getByText('JPY')).toBeVisible();

  // Prices: the first plan gets a Japanese price (JPY has no minor units; Stripe bills there).
  await sheet.getByRole('tab', { name: 'Preços dos planos' }).click();
  await expect(page).toHaveURL(/aba=precos/);
  const monthly = sheet.getByRole('textbox', { name: /· Mensal$/ }).first();
  const annual = sheet.getByRole('textbox', { name: /· Anual$/ }).first();
  await monthly.fill('');
  await monthly.fill('290000');
  await annual.fill('');
  await annual.fill('2900000');
  const save = sheet.getByRole('button', { name: 'Salvar preços' });
  if (await save.isEnabled()) {
    await save.click();
    await expect(page.getByText('Alterações salvas', { exact: true }).first()).toBeVisible();
    await expect(page).toHaveURL(/\/founder\/paises\?vendas=desligadas&q=JPY$|\/founder\/paises\?q=JPY&vendas=desligadas$/);
    await page.getByRole('link', { name: 'Abrir Japão' }).click();
    sheet = page.getByRole('dialog').filter({ hasText: 'Japão' });
  }

  // Sales: ready, switch on with a reason (audited), then off again.
  await sheet.getByRole('tab', { name: 'Vendas' }).click();
  await expect(sheet.getByText('Pronto para vender.')).toBeVisible();
  await sheet.getByRole('button', { name: 'Ligar vendas' }).click();
  const confirm = page.getByRole('dialog', { name: 'Ligar vendas' });
  await confirm.getByRole('textbox').fill('Teste de lançamento no Japão');
  await confirm.getByRole('button', { name: 'Ligar vendas' }).click();
  await expect(page.getByText('Alterações salvas', { exact: true }).first()).toBeVisible();

  // The save closes the sheet and returns to the list (law 12); open it again only after that navigation.
  await expect(page).toHaveURL(/\/founder\/paises(\?|$)/);
  await page.goto('/founder/paises/jp?aba=vendas');
  sheet = page.getByRole('dialog').filter({ hasText: 'Japão' });
  await sheet.getByRole('button', { name: 'Desligar vendas' }).click();
  const off = page.getByRole('alertdialog', { name: 'Desligar vendas' });
  await off.getByRole('textbox').fill('Fim do teste no Japão');
  await off.getByRole('button', { name: 'Desligar vendas' }).click();
  await expect(page.getByText('Alterações salvas', { exact: true }).first()).toBeVisible();
  await expect(page).toHaveURL(/\/founder\/paises$/);
});

test('shows a country’s formats: tax IDs, phone, address and time zones', async () => {
  await page.goto('/founder/paises/pt?aba=formatos');
  const sheet = page.getByRole('dialog').filter({ hasText: 'Portugal' });
  await expect(sheet.getByText('NIF', { exact: true })).toBeVisible();
  await expect(sheet.getByText('+351', { exact: true })).toBeVisible();
  await expect(sheet.getByText('Europe/Lisbon', { exact: false })).toBeVisible();
});
