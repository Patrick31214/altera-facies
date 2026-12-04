import type { Browser, Page } from '@playwright/test';
import { DEV, expect, signIn, test } from './fixtures';

/**
 * Build 4 — the Founder's Cobrança · Regras de cobrança: the default rule and the countries' own
 * rules are listed; the Founder creates a rule for a country (its own URL, over the page), edits
 * it, and sends the country back to the default rules with a reason (soft-deleted and audited).
 * Saving closes the sheet with "Alterações salvas" and returns to the rules tab. The spec leaves
 * the country without a rule of its own, so it runs repeatedly against the same database.
 */
test.describe.configure({ mode: 'serial' });

/** A country the development seed never gives its own dunning rule. */
const COUNTRY = 'CL';
let page: Page;

async function csrf(p: Page): Promise<string> {
  const cookies = await p.context().cookies();
  return decodeURIComponent(cookies.find((c) => c.name === '__Host-af_csrf' || c.name === 'af_csrf')?.value ?? '');
}

const rulesRow = (p: Page) => p.getByRole('row').filter({ has: p.getByRole('link', { name: COUNTRY, exact: true }) });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  const context = await browser.newContext({ locale: 'pt-BR', timezoneId: 'America/Sao_Paulo', viewport: { width: 1440, height: 900 } });
  page = await context.newPage();
  await signIn(page, DEV.founder);
  // A previous run that stopped half-way leaves the rule behind: start from the default.
  const list = (await (await page.request.get('/v1/founder/billing/dunning')).json()) as { countries: { countryCode: string }[] };
  if (list.countries.some((c) => c.countryCode === COUNTRY)) {
    const res = await page.request.post(`/v1/founder/billing/dunning/${COUNTRY}/remove`, { headers: { 'x-csrf-token': await csrf(page) }, data: { reason: 'e2e: estado inicial' } });
    expect(res.ok()).toBeTruthy();
  }
});

test.afterAll(async () => {
  await page.context().close();
});

test('lists the default rule; a country without its own rule is not listed', async () => {
  await page.goto('/founder/cobranca?aba=regras');
  await expect(page).toHaveURL(/aba=regras/);
  const table = page.getByRole('table', { name: 'Regras de cobrança' });
  await expect(table.getByRole('link', { name: 'Padrão (todos os países)' })).toBeVisible();
  await expect(rulesRow(page)).toHaveCount(0);
});

test('creates a country rule in a sheet with its own URL; saving closes it and confirms', async () => {
  await page.getByRole('link', { name: 'Regra de um país' }).click();
  await expect(page).toHaveURL(/\/founder\/cobranca\/regras\/novo/);
  const sheet = page.getByRole('dialog', { name: 'Regra de um país' });
  await sheet.getByRole('textbox', { name: 'País' }).fill(COUNTRY);
  await sheet.getByRole('textbox', { name: 'Tentativas (dias após o vencimento)' }).fill('1, 4');
  await sheet.getByRole('textbox', { name: 'Lembretes (dias antes do vencimento)' }).fill('2');
  await sheet.getByRole('textbox', { name: 'Carência' }).fill('5');
  await sheet.getByRole('textbox', { name: 'Cancelar após suspensão' }).fill('40');
  await sheet.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByText('Alterações salvas', { exact: true }).first()).toBeVisible();
  await expect(page).toHaveURL(/\/founder\/cobranca\?aba=regras$/);
  const row = rulesRow(page);
  await expect(row).toHaveCount(1);
  await expect(row.getByText('+1d · +4d')).toBeVisible();
  await expect(row.getByText('5 dias')).toBeVisible();
  await expect(row.getByText('40 dias')).toBeVisible();
});

test('edits the country rule', async () => {
  await page.getByRole('link', { name: COUNTRY, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/founder/cobranca/regras/${COUNTRY}`));
  const sheet = page.getByRole('dialog', { name: COUNTRY });
  await expect(sheet.getByRole('textbox', { name: 'Carência' })).toHaveValue('5');
  await sheet.getByRole('textbox', { name: 'Carência' }).fill('8');
  await sheet.getByRole('switch', { name: 'Reativar ao pagar' }).click();
  await sheet.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByText('Alterações salvas', { exact: true }).first()).toBeVisible();
  await expect(page).toHaveURL(/\/founder\/cobranca\?aba=regras$/);
  await expect(rulesRow(page).getByText('8 dias')).toBeVisible();
});

test('sends the country back to the default rules, only with a reason', async () => {
  await page.getByRole('link', { name: COUNTRY, exact: true }).click();
  const sheet = page.getByRole('dialog', { name: COUNTRY });
  await sheet.getByRole('button', { name: 'Voltar ao padrão' }).click();
  const confirm = page.getByRole('alertdialog', { name: `Voltar ${COUNTRY} às regras padrão?` });
  await expect(confirm).toBeVisible();
  const go = confirm.getByRole('button', { name: 'Voltar ao padrão' });
  await expect(go).toBeDisabled();
  await confirm.getByRole('textbox', { name: 'Motivo' }).fill('o país segue a régua padrão');
  await go.click();
  await expect(page.getByText('Alterações salvas', { exact: true }).first()).toBeVisible();
  await expect(page).toHaveURL(/\/founder\/cobranca\?aba=regras$/);
  await expect(rulesRow(page)).toHaveCount(0);
  // Reachable by its URL again only as "no rule": the list no longer has it.
  const list = (await (await page.request.get('/v1/founder/billing/dunning')).json()) as { countries: { countryCode: string }[] };
  expect(list.countries.map((c) => c.countryCode)).not.toContain(COUNTRY);
});
