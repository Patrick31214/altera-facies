import type { Browser, Page } from '@playwright/test';
import { DEV, expect, signIn, test, unique } from './fixtures';

/**
 * Build 4 — growth: the Founder edits the pre-launch page of Brazil (draft, publish, preview) and
 * sees the waitlist; then creates a lead in the pipeline and moves it to a booked demo. Runs
 * repeatedly against the same database (unique names).
 */
test.describe.configure({ mode: 'serial' });

let page: Page;

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  const context = await browser.newContext({
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
    viewport: { width: 1440, height: 900 },
  });
  page = await context.newPage();
  await signIn(page, DEV.founder);
});

test.afterAll(async () => {
  await page.context().close();
});

test('the Founder edits and publishes the pre-launch page, then sees the waitlist', async () => {
  await page.goto('/founder');
  await page.getByRole('link', { name: 'Pré-lançamento' }).click();
  await expect(page).toHaveURL(/\/founder\/pre-lancamento$/);
  await expect(page.getByRole('heading', { name: 'Pré-lançamento', level: 1 })).toBeVisible();

  const title = `O rosto, em todas as camadas ${unique()}`;
  const field = page.getByRole('textbox', { name: /^Título( \(obrigatório\))?$/ }).first();
  await field.fill(title);
  // The preview follows the form.
  await expect(page.getByRole('heading', { name: title, level: 3 })).toBeVisible();

  await page.getByRole('button', { name: 'Salvar rascunho' }).click();
  await expect(page.getByText('Alterações salvas', { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/^rascunho v\d+$/)).toBeVisible();

  await page.getByRole('button', { name: 'Publicar', exact: true }).click();
  await expect(page.getByText('Página publicada', { exact: true })).toBeVisible();
  await expect(page.getByText(/^publicado v\d+$/).first()).toBeVisible();
  await expect(page.getByRole('textbox', { name: /^Título( \(obrigatório\))?$/ }).first()).toHaveValue(title);

  // The waitlist: confirmed entries from the seed, with the tab in the URL.
  await page.getByRole('tab', { name: 'Lista de espera' }).click();
  await expect(page).toHaveURL(/aba=lista/);
  const ana = page.getByRole('row').filter({ hasText: 'Ana Lima' });
  await expect(ana).toBeVisible();
  await expect(ana.getByText('confirmado')).toBeVisible();

  await page.getByRole('tab', { name: 'Métricas' }).click();
  await expect(page).toHaveURL(/aba=metricas/);
  await expect(page.getByText('Sem cookies e sem rastreadores de terceiros', { exact: false })).toBeVisible();
});

test('the Founder creates a lead and moves it to a booked demo', async () => {
  await page.goto('/founder/agentes');
  await expect(page.getByRole('heading', { name: 'Agentes e equipe', level: 1 })).toBeVisible();
  await expect(page.getByText('Equipe Altera · hierarquia', { exact: true }).first()).toBeVisible();
  await page.getByRole('link', { name: 'Leads' }).first().click();
  await expect(page).toHaveURL(/\/founder\/agentes\/leads$/);

  const clinic = `Clínica Teste ${unique()}`;
  await page.getByRole('link', { name: 'Novo lead' }).click();
  await expect(page).toHaveURL(/\/founder\/agentes\/leads\/novo/);
  const sheet = page.getByRole('dialog').filter({ hasText: 'Novo lead' });
  await sheet.getByRole('textbox', { name: 'Nome' }).fill('Dra. Teste Playwright');
  await sheet.getByRole('textbox', { name: 'Clínica' }).fill(clinic);
  await sheet.getByRole('textbox', { name: 'País (sigla)' }).fill('BR');
  await sheet.getByRole('button', { name: 'Criar lead' }).click();
  await expect(page.getByText('Alterações salvas', { exact: true }).first()).toBeVisible();
  await expect(page).toHaveURL(/\/founder\/agentes\/leads$/);

  const newColumn = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: /^Novo/ }) });
  await newColumn.getByRole('link', { name: `Abrir ${clinic}` }).click();
  await expect(page).toHaveURL(/\/founder\/agentes\/leads\/[0-9a-f-]{36}/);
  const lead = page.getByRole('dialog').filter({ hasText: clinic });
  await lead.getByRole('combobox', { name: 'Mover para' }).click();
  await page.getByRole('option', { name: 'Demo marcada' }).click();
  await lead.getByLabel('Data e hora da demo').fill('2027-01-15T10:00');
  await lead.getByRole('button', { name: 'Salvar' }).first().click();
  await expect(page.getByText('Alterações salvas', { exact: true }).first()).toBeVisible();
  await expect(page).toHaveURL(/\/founder\/agentes\/leads$/);

  const demoColumn = page
    .getByRole('listitem')
    .filter({ has: page.getByRole('heading', { name: /^Demo marcada/ }) });
  await expect(demoColumn.getByRole('link', { name: `Abrir ${clinic}` })).toBeVisible();
});
